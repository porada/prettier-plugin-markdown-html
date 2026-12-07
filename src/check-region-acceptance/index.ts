import type { ParserOptions } from 'prettier';
import type { NativeHTMLNode } from '../format-html/index.ts';
import type { Regions } from '../types/index.d.ts';
import * as pluginHTML from 'prettier/plugins/html';
import { findEndFragment } from '../find-document-regions/index.ts';
import { findForeignTag, isRawTextTag } from '../html-tags/index.ts';
import { endsAtEndCondition } from '../markdown-html-blocks/index.ts';
import {
	findEmbeddedIgnore,
	IGNORE_COMMENT_PATTERN,
} from '../markdown-ignore/index.ts';
import { locateFragmentOffset } from '../read-raw-html/index.ts';
import renderRegionHTML, {
	locateHTMLOffset,
} from '../render-region-html/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';

type ParseError = Error & {
	loc?: { start?: { column: number; line: number } };
};

type RegionHTML = ReturnType<typeof renderRegionHTML>;

/**
 * Checks each region for unsupported markup and verifies that its corrected
 * HTML parses. Accepted regions can still fail during formatting.
 */
export default async function checkRegionAcceptance(
	documentRegions: Regions.DocumentRegions
): Promise<Map<Regions.Region, Regions.Verdict>> {
	const verdicts = new Map<Regions.Region, Regions.Verdict>();
	// Regions can nest thousands deep. Use an explicit stack to decide nested
	// regions before their parents.
	const pending = documentRegions.regions
		.toReversed()
		.map((region) => ({ isExpanded: false, region }));

	for (let entry = pending.pop(); entry; entry = pending.pop()) {
		const { isExpanded, region } = entry;

		if (isExpanded) {
			await decideRegion(region, documentRegions, verdicts);
			continue;
		}

		pending.push({ isExpanded: true, region });

		for (const nested of region.regions.toReversed()) {
			pending.push({ isExpanded: false, region: nested });
		}
	}

	return verdicts;
}

/**
 * Evaluates a region using the verdicts already recorded for its children.
 */
async function decideRegion(
	region: Regions.Region,
	documentRegions: Regions.DocumentRegions,
	verdicts: Map<Regions.Region, Regions.Verdict>
): Promise<void> {
	if (findEmbeddedIgnore(region)) {
		verdicts.set(region, {
			isAccepted: false,
			problem: { kind: 'embedded-ignore' },
		});
		return;
	}

	if (region.kind === 'block' && region.overflow) {
		verdicts.set(region, {
			isAccepted: false,
			problem: {
				kind: 'open-elements',
				position: region.overflow.opening.position,
			},
		});
		return;
	}

	const foreign = findForeignTag(region);

	if (foreign) {
		verdicts.set(region, {
			isAccepted: false,
			problem: {
				kind: 'input',
				position: foreign.position,
			},
		});
		return;
	}

	const parsed = await parseRegion(region, documentRegions, verdicts);
	const [problem] = [
		...findTagProblems(region),
		...('problem' in parsed
			? [parsed.problem]
			: findRangeCommentProblems(
					region,
					parsed,
					documentRegions.document
				)),
	].toSorted((a, b) => a.position.offset! - b.position.offset!);

	verdicts.set(
		region,
		problem ? { isAccepted: false, problem } : { isAccepted: true }
	);
}

/**
 * Finds mismatched tags, split or unsupported constructs, and elements that
 * cross a protected source boundary.
 */
function findTagProblems(region: Regions.Region): Regions.Problem[] {
	const problems: Regions.Problem[] = [];
	// An unfinished construct or open raw text or `pre` element can consume
	// later closing tags. Skip its unclosed ancestors to report the cause.
	const aroundOpenContent = new Set<Regions.Element>();
	const unfinishedOffsets = region.fragments
		.filter(({ isBlock }) => isBlock)
		.flatMap(({ tokens }) => tokens)
		.filter(
			(token) =>
				token.kind === 'opaque' &&
				token.end === undefined &&
				token.construct !== 'raw-text'
		)
		.map(({ position }) => position.offset!);

	for (const element of region.elements) {
		if (
			element.end === 'unclosed' &&
			(element.name === 'pre' || isRawTextTag(element.name))
		) {
			for (
				let current = element.parent;
				current;
				current = current.parent
			) {
				aroundOpenContent.add(current);
			}
		}

		if (
			element.end === 'unclosed' &&
			unfinishedOffsets.some(
				(offset) => element.opening.position.offset! < offset
			)
		) {
			aroundOpenContent.add(element);
		}
	}

	for (const element of region.elements) {
		const { end, endTag, opening } = element;
		const { position } = opening;

		// Self-closing syntax leaves an HTML element open where Prettier closes
		// it, so the two can pair a later closing tag differently.
		if (opening.isSelfClosing && end !== 'opening-tag') {
			problems.push({ kind: 'input', position });
		}

		// An element left open at the end of its HTML block needs its own
		// closing tag in a later block, so an enclosing element’s closing tag
		// can end it only within its block. Inline tags pair by name alone.
		if (
			(end === 'unclosed' && !aroundOpenContent.has(element)) ||
			(end === 'enclosing' &&
				(region.kind === 'inline' ||
					endTag!.fragment !== opening.fragment))
		) {
			problems.push({ kind: 'input', position });
		}

		const endFragment = findEndFragment(element);

		if (
			(element.name === 'pre' || isRawTextTag(element.name)) &&
			endFragment !== opening.fragment
		) {
			problems.push({ kind: 'input', position });
		}

		if (opening.fragment.protection !== endFragment?.protection) {
			problems.push({ kind: 'input', position });
		}
	}

	for (const tag of region.unpairedClosingTags) {
		problems.push({ kind: 'input', position: tag.position });
	}

	for (const fragment of region.fragments) {
		if (
			fragment.block?.type === 'tableCell' &&
			fragment.node.value.includes(String.raw`\|`)
		) {
			problems.push({
				kind: 'input',
				position:
					fragment.tokens[0]?.position ??
					fragment.node.position?.start ??
					region.position,
			});
		}

		for (const token of fragment.tokens) {
			if (token.kind !== 'opaque') {
				continue;
			}

			if (
				token.construct === 'cdata' ||
				token.construct === 'declaration' ||
				token.construct === 'processing-instruction' ||
				(token.end === undefined &&
					(token.construct === 'comment' ||
						token.construct === 'incomplete-tag'))
			) {
				problems.push({ kind: 'input', position: token.position });
			}
		}
	}

	return problems;
}

/**
 * Finds range comments outside the positions supported in Markdown and HTML.
 * Formatting could otherwise change what they protect on the next pass.
 */
function findRangeCommentProblems(
	region: Regions.Region,
	{ regionHTML, root }: { regionHTML: RegionHTML; root: NativeHTMLNode },
	document: Regions.Document
): Regions.Problem[] {
	const problems: Regions.Problem[] = [];

	if (
		!region.fragments.some(({ node }) =>
			node.value.includes('prettier-ignore')
		)
	) {
		return problems;
	}

	const visit = (
		node: NativeHTMLNode,
		// Each entry identifies the fragment where an enclosing element opened.
		// An undefined entry marks an element already open around the region.
		openedIn: ReadonlyArray<Regions.Fragment | undefined>
	): void => {
		for (const child of node.children!) {
			const { end, start } = child.sourceSpan;
			const segment = regionHTML.segments.find(
				(candidate) =>
					candidate.start <= start.offset &&
					start.offset < candidate.start + candidate.length
			);

			if (child.kind === 'comment') {
				const { fragment, fragmentOffset } = segment!;

				// Accepted child regions check their own comments.
				if (
					region.fragments.includes(fragment) &&
					!IGNORE_COMMENT_PATTERN.test(fragment.node.value) &&
					IGNORE_COMMENT_PATTERN.exec(
						regionHTML.html.slice(start.offset, end.offset)
					)?.[1] !== undefined &&
					(!openedIn.includes(fragment) ||
						endsAtEndCondition(readHTMLBlockText(fragment.node)))
				) {
					problems.push({
						kind: 'input',
						position: locateFragmentOffset(
							document,
							fragment,
							fragmentOffset + start.offset - segment!.start
						),
					});
				}
			}

			if (child.children) {
				visit(child, [...openedIn, segment?.fragment]);
			}
		}
	};

	visit(root, []);

	return problems;
}

/**
 * Parses the region’s corrected HTML inside its open ancestors and describes
 * any error from Prettier’s HTML parser.
 */
async function parseRegion(
	region: Regions.Region,
	{ corrections, document }: Regions.DocumentRegions,
	verdicts: ReadonlyMap<Regions.Region, Regions.Verdict>
): Promise<
	| { problem: Regions.Problem }
	| { regionHTML: RegionHTML; root: NativeHTMLNode }
> {
	const regionHTML = renderRegionHTML(
		region,
		corrections,
		(nested) => verdicts.get(nested)!.isAccepted
	);

	try {
		return {
			regionHTML,
			root: (await pluginHTML.parsers.html.parse(regionHTML.html, {
				parser: 'html',
			} as ParserOptions)) as NativeHTMLNode,
		};
	} catch (error: unknown) {
		const parseError = error as ParseError;

		// Read the stack trace before retaining the error in the verdict so V8
		// can release the parser’s partial tree.
		/* oxlint-disable-next-line no-unused-expressions */
		parseError.stack;

		const start = parseError.loc?.start;

		return {
			problem: {
				cause: error,
				kind: 'unformattable',
				position:
					(start && locateHTMLOffset(regionHTML, start, document)) ??
					region.position,
			},
		};
	}
}
