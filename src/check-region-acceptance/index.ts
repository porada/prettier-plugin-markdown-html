import type { ParserOptions } from 'prettier';
import type { Regions } from '../types/index.d.ts';
import * as pluginHTML from 'prettier/plugins/html';
import {
	findEndFragment,
	isSplitForeignElement,
} from '../find-document-regions/index.ts';
import { isRawTextTag } from '../html-tags/index.ts';
import { endsAtEndCondition } from '../markdown-html-blocks/index.ts';
import { IGNORE_COMMENT_PATTERN } from '../markdown-ignore/index.ts';
import { locateFragmentOffset } from '../read-raw-html/index.ts';
import renderRegionHTML, {
	locateHTMLOffset,
} from '../render-region-html/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';

// A node of Prettier’s HTML syntax tree
type HTMLNode = {
	children?: HTMLNode[];
	kind: string;
	sourceSpan: { end: { offset: number }; start: { offset: number } };
};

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

	for (const region of documentRegions.regions) {
		await decideRegion(region, documentRegions, verdicts);
	}

	return verdicts;
}

/**
 * Decides whether a region and the regions nested in it qualify for formatting.
 * The verdict reports the region’s first problem in source order.
 */
async function decideRegion(
	region: Regions.Region,
	documentRegions: Regions.DocumentRegions,
	verdicts: Map<Regions.Region, Regions.Verdict>
): Promise<void> {
	for (const nested of region.regions) {
		await decideRegion(nested, documentRegions, verdicts);
	}

	const parsed = await parseRegion(region, documentRegions, verdicts);
	const [problem] = [
		...findTagProblems(
			region,
			documentRegions.corrections.ambiguousIgnoreTargets
		),
		...('problem' in parsed
			? [parsed.problem]
			: findIgnoreCommentProblems(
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
function findTagProblems(
	region: Regions.Region,
	ambiguousIgnoreTargets: ReadonlySet<Regions.OpeningTag> | undefined
): Regions.Problem[] {
	const problems: Regions.Problem[] = [];
	// An open raw text or `pre` element, or a construct that its HTML block
	// leaves unfinished, takes in the closing tags of the elements open around
	// it, so its own problem names the cause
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
			(isRawTextTag(element.name) ||
				(element.name === 'pre' && !element.isForeign))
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
		// it, so the two can pair a later closing tag differently
		if (opening.isSelfClosing && end !== 'opening-tag') {
			problems.push({ element, kind: 'self-closing', position });
		}

		// An element left open at the end of its HTML block needs its own
		// closing tag in a later block, so an enclosing element’s closing tag
		// can end it only within its block. Inline tags pair by name alone
		if (
			(end === 'unclosed' && !aroundOpenContent.has(element)) ||
			(end === 'enclosing' &&
				(region.kind === 'inline' ||
					endTag!.fragment !== opening.fragment))
		) {
			problems.push({ element, kind: 'unclosed-element', position });
		}

		const isPreformatted = element.name === 'pre' && !element.isForeign;
		const endFragment = findEndFragment(element);

		if (
			(isPreformatted || isRawTextTag(element.name)) &&
			endFragment !== opening.fragment
		) {
			problems.push({ element, kind: 'split-element', position });
		}

		// SVG and MathML must close in the block or inline region where they
		// open, before any enclosing element closes
		if (isSplitForeignElement(element)) {
			problems.push({
				construct: element.name as 'math' | 'svg',
				kind: 'split-construct',
				position,
			});
		}

		if (
			region.kind === 'inline' &&
			element.isForeign &&
			!element.parent?.isForeign
		) {
			problems.push({ element, kind: 'inline-foreign', position });
		}

		if (opening.fragment.protection !== endFragment?.protection) {
			problems.push({ element, kind: 'crossed-protection', position });
		}

		if (ambiguousIgnoreTargets?.has(opening)) {
			problems.push({
				element,
				kind: 'ambiguous-ignore-target',
				position,
			});
		}
	}

	for (const tag of region.unpairedClosingTags) {
		problems.push({
			kind: 'unpaired-closing-tag',
			position: tag.position,
			tag,
		});
	}

	for (const fragment of region.fragments) {
		if (
			fragment.block?.type === 'tableCell' &&
			fragment.node.value.includes(String.raw`\|`)
		) {
			problems.push({
				kind: 'escaped-pipe',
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
				token.construct === 'processing-instruction'
			) {
				problems.push({
					construct: token.construct,
					kind: 'unsupported-construct',
					position: token.position,
				});
			} else if (
				token.end === undefined &&
				(token.construct === 'comment' ||
					token.construct === 'incomplete-tag')
			) {
				problems.push({
					construct: token.construct,
					kind: 'split-construct',
					position: token.position,
				});
			}
		}
	}

	return problems;
}

/**
 * Finds ignore comments outside the positions supported in Markdown and HTML.
 * Formatting could otherwise change what they protect on the next pass.
 */
function findIgnoreCommentProblems(
	region: Regions.Region,
	{ regionHTML, root }: { regionHTML: RegionHTML; root: HTMLNode },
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
		node: HTMLNode,
		// The fragment of each enclosing element’s opening tag, or `undefined`
		// for an element open around the region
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

				// Accepted child regions check their own comments
				if (
					region.fragments.includes(fragment) &&
					!IGNORE_COMMENT_PATTERN.test(fragment.node.value) &&
					IGNORE_COMMENT_PATTERN.test(
						regionHTML.html.slice(start.offset, end.offset)
					) &&
					(!openedIn.includes(fragment) ||
						endsAtEndCondition(readHTMLBlockText(fragment.node)))
				) {
					problems.push({
						kind: 'misplaced-ignore-comment',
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
 * Parses a region’s raw HTML, after corrections, inside the raw elements open
 * around the region, and describes the error if Prettier’s HTML parser throws.
 */
async function parseRegion(
	region: Regions.Region,
	{ corrections, document }: Regions.DocumentRegions,
	verdicts: ReadonlyMap<Regions.Region, Regions.Verdict>
): Promise<
	{ problem: Regions.Problem } | { regionHTML: RegionHTML; root: HTMLNode }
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
			} as ParserOptions)) as HTMLNode,
		};
	} catch (error: unknown) {
		const start = (error as ParseError).loc?.start;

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
