import type { NativeHTMLNode } from '../format-html/index.ts';
import type { AST, Regions } from '../types/index.ts';
import {
	findEndFragment,
	walkRegions,
} from '../find-document-regions/index.ts';
import {
	isVerbatimComment,
	parseNativeHTML,
	visitHTML,
} from '../format-html/index.ts';
import { isPreformattedOrRawTextTag } from '../html-tags/index.ts';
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
 * Records each region’s own rejection and returns regions in document order.
 * Checks children first because a parent’s HTML includes only accepted child
 * blocks. Layout can still reject an accepted region.
 */
export default async function checkRegionAcceptance(
	documentRegions: Regions.DocumentRegions
): Promise<Regions.Region[]> {
	const regions = [...walkRegions(documentRegions.regions)];

	for (const region of regions.toReversed()) {
		region.problem = await findProblem(region, documentRegions.document);
	}
	return regions;
}

/**
 * Finds the first reason to skip a region. An embedded `prettier-ignore`
 * comment and the open element limit take precedence over HTML errors.
 */
async function findProblem(
	region: Regions.Region,
	document: Regions.Document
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

	const issues: Regions.Problem[] = [];
	const position = findTagProblems(region, issues);

	if (position) {
		return { kind: 'input', position };
	}

	const regionHTML = renderRegionHTML(region);

	let root: NativeHTMLNode | undefined;

	try {
		root = await parseNativeHTML(regionHTML.html);
	} catch (error: unknown) {
		const parseError = error as ParseError;

		// Read the stack trace before retaining the error for the notice so V8
		// can release the parser’s partial tree.
		/* oxlint-disable-next-line no-unused-expressions */
		parseError.stack;

		const start = parseError.loc?.start;

		issues.push({
			cause: error,
			kind: 'unformattable',
			position:
				(start && locateHTMLOffset(regionHTML, start, document)) ??
				region.position,
		});
	}

	if (root) {
		findRangeCommentProblems(region, regionHTML, root, document, issues);
	}
	return issues.toSorted(
		(a, b) => a.position.offset! - b.position.offset!
	)[0];
}

/**
 * Records tag mismatches, split or unsupported constructs, and elements that
 * cross a protected source boundary. Returns the position of the first `math`
 * or `svg` tag, which takes precedence over other tag and parser errors.
 */
function findTagProblems(
	region: Regions.Region,
	problems: Regions.Problem[]
): AST.Point | undefined {
	// Skip unclosed ancestors when an unfinished construct or an open raw text
	// or preformatted element could hide their closing tags.
	const aroundOpenContent = new Set<Regions.Element>();
	let lastUnfinishedOffset = -1;

	for (const fragment of region.fragments) {
		// Prettier trims the last root block. Losing whitespace that HTML
		// treats as text can change the next pass’s layout.
		const { container, node } = fragment;

		if (
			(fragment.isBlock &&
				container.kind === 'root' &&
				container.node.children.at(-1) === node &&
				/[^\t\n\f\r ]/u.test(
					node.value.slice(node.value.trimEnd().length)
				) &&
				!isVerbatimComment(node.value.trimEnd())) ||
			(fragment.block?.type === 'tableCell' &&
				node.value.includes(String.raw`\|`))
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
				if (token.name === 'math' || token.name === 'svg') {
					return token.position;
				}
				continue;
			}

			if (token.construct === 'raw-text') {
				continue;
			}

			if (token.end === undefined && fragment.isBlock) {
				lastUnfinishedOffset = Math.max(
					lastUnfinishedOffset,
					token.position.offset!
				);
			}

			if (token.end === undefined || token.construct !== 'comment') {
				problems.push({ kind: 'input', position: token.position });
			}
		}
	}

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
	}

	for (const element of region.elements) {
		const { end, opening } = element;
		const endFragment = findEndFragment(element);
		// Inline tags must pair by name. An enclosing element’s closing tag can
		// end an inner element only in the block where it opened.
		const unmatched =
			(end === 'unclosed' &&
				opening.position.offset! >= lastUnfinishedOffset &&
				!aroundOpenContent.has(element)) ||
			(end === 'enclosing' &&
				(region.kind === 'inline' || endFragment !== opening.fragment));

		if (
			unmatched ||
			(opening.isSelfClosing && end !== 'opening-tag') ||
			(isPreformattedOrRawTextTag(element.name) &&
				endFragment !== opening.fragment) ||
			opening.fragment.protection !== endFragment?.protection
		) {
			const problem: Regions.Problem = {
				kind: 'input',
				position: opening.position,
			};

			if (
				unmatched &&
				opening.fragment.checkedImplicitClosures &&
				!opening.isSelfClosing
			) {
				problem.unmatchedTag = opening.sourceName;
			}

			problems.push(problem);
		}
	}

	for (const tag of region.unpairedClosingTags) {
		problems.push({ kind: 'input', position: tag.position });
	}

	return undefined;
}

/**
 * Finds range comments outside the positions supported in Markdown and HTML.
 * Formatting could otherwise change what they protect on the next pass.
 */
function findRangeCommentProblems(
	region: Regions.Region,
	regionHTML: RegionHTML,
	root: NativeHTMLNode,
	document: Regions.Document,
	problems: Regions.Problem[]
): void {
	if (
		!region.fragments.some(({ node }) =>
			node.value.includes('prettier-ignore')
		)
	) {
		return;
	}

	// Only the immediate parent needs checking. If it starts in an earlier
	// fragment, so do all its ancestors.
	visitHTML(root, -1, (child, parentStart) => {
		const { end, start } = child.sourceSpan;

		if (
			child.kind === 'comment' &&
			IGNORE_COMMENT_PATTERN.exec(
				regionHTML.html.slice(start.offset, end.offset)
			)?.[1] !== undefined
		) {
			const segment = regionHTML.segments.findLast(
				(candidate) => candidate.start <= start.offset
			)!;
			const { fragment } = segment;

			// Accepted child regions check their own comments.
			if (
				fragment.region === region &&
				!IGNORE_COMMENT_PATTERN.test(fragment.node.value) &&
				(parentStart < segment.start ||
					endsAtEndCondition(readHTMLBlockText(fragment.node)))
			) {
				problems.push({
					kind: 'input',
					position: locateFragmentOffset(
						document,
						fragment,
						start.offset - segment.start
					),
				});
			}
		}
		return start.offset;
	});
}
