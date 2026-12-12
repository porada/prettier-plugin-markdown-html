import type { ParserOptions } from 'prettier';
import type { NativeHTMLNode } from '../format-html/index.ts';
import type { Regions } from '../types/index.d.ts';
import * as pluginHTML from 'prettier/plugins/html';
import { findEndFragment } from '../find-document-regions/index.ts';
import {
	findForeignTagPosition,
	isPreformattedOrRawTextTag,
} from '../html-tags/index.ts';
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
 * Lists every region in source order, each before the regions nested in it.
 */
export function listRegions(
	documentRegions: Regions.DocumentRegions
): Regions.Region[] {
	const regions: Regions.Region[] = [];
	const pending = documentRegions.regions.toReversed();

	for (let region = pending.pop(); region; region = pending.pop()) {
		regions.push(region);

		for (const nested of region.regions.toReversed()) {
			pending.push(nested);
		}
	}

	return regions;
}

/**
 * A region’s HTML includes accepted child blocks. Walking the source list
 * backwards decides every child before its parent without recursive calls.
 */
export default async function checkRegionAcceptance(
	documentRegions: Regions.DocumentRegions
): Promise<{
	problems: Map<Regions.Region, Regions.Problem | Regions.Suppression>;
	regions: Regions.Region[];
}> {
	const regions = listRegions(documentRegions);
	const problems = new Map<
		Regions.Region,
		Regions.Problem | Regions.Suppression
	>();

	for (let index = regions.length - 1; index >= 0; index--) {
		const region = regions[index]!;
		const problem = await findProblem(region, documentRegions, problems);

		if (problem) {
			problems.set(region, problem);
		}
	}
	return { problems, regions };
}

/**
 * Finds the first input problem after applying ignore and limit rules.
 */
async function findProblem(
	region: Regions.Region,
	documentRegions: Regions.DocumentRegions,
	problems: ReadonlyMap<Regions.Region, unknown>
): Promise<Regions.Problem | Regions.Suppression | undefined> {
	if (findEmbeddedIgnore(region)) {
		return { kind: 'embedded-ignore' };
	}

	if (region.kind === 'block' && region.overflow) {
		return {
			kind: 'open-elements',
			position: region.overflow.opening.position,
		};
	}

	const position = findForeignTagPosition(region);

	if (position) {
		return { kind: 'input', position };
	}

	const parsed = await parseRegion(region, documentRegions, problems);
	const problemsInHTML =
		'problem' in parsed
			? [parsed.problem]
			: findRangeCommentProblems(
					region,
					parsed,
					documentRegions.document
				);
	return [...findTagProblems(region), ...problemsInHTML].toSorted(
		(a, b) => a.position.offset! - b.position.offset!
	)[0];
}

/**
 * Finds mismatched tags, split or unsupported constructs, and elements that
 * cross a protected source boundary.
 */
function findTagProblems(region: Regions.Region): Regions.Problem[] {
	const problems: Regions.Problem[] = [];
	// Skip unclosed ancestors when an unfinished construct or an open raw text
	// or preformatted element could hide their closing tags.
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
			isPreformattedOrRawTextTag(element.name)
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
		const endFragment = findEndFragment(element);
		// Inline tags must pair by name. An enclosing element’s closing tag can
		// end an inner element only in the block where it opened.
		const unmatched =
			(end === 'unclosed' && !aroundOpenContent.has(element)) ||
			(end === 'enclosing' &&
				(region.kind === 'inline' ||
					endTag!.fragment !== opening.fragment));

		if (
			unmatched ||
			(opening.isSelfClosing && end !== 'opening-tag') ||
			(isPreformattedOrRawTextTag(element.name) &&
				endFragment !== opening.fragment) ||
			opening.fragment.protection !== endFragment?.protection
		) {
			problems.push({ kind: 'input', position: opening.position });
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
				const { fragment } = segment!;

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
							start.offset - segment!.start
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
 * Parses the region’s HTML inside its open ancestors and describes any error
 * from Prettier’s HTML parser.
 */
async function parseRegion(
	region: Regions.Region,
	{ document }: Regions.DocumentRegions,
	problems: ReadonlyMap<Regions.Region, unknown>
): Promise<
	| { problem: Regions.Problem }
	| { regionHTML: RegionHTML; root: NativeHTMLNode }
> {
	const regionHTML = renderRegionHTML(
		region,
		(nested) => !problems.has(nested)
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

		// Read the stack trace before retaining the error for the notice so V8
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
