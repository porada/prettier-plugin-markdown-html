import type { AST, Regions } from '../types/index.d.ts';
import findDocumentRegions, {
	findElementEnd,
	findEndFragment,
	matchRawTags,
} from '../find-document-regions/index.ts';
import { isVoidTag } from '../html-tags/index.ts';
import { endsAtEndCondition } from '../markdown-html-blocks/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';

// Where each region has foreign content, computed once per region
const foreignContents = new WeakMap<Regions.Region, ForeignContent>();

// A comment that Prettier’s HTML formatter reads as an ignore directive
const HTML_IGNORE_COMMENT_PATTERN = /^<!--\s*prettier-ignore\s*-->$/;

// An HTML ignore comment and the tag it might protect
type DirectiveTarget = {
	comment: Regions.OpaqueSource;
	target: Regions.ClosingTag | Regions.OpeningTag;
};

type ForeignContent = {
	hasForeignAncestor: boolean;
	// Source ranges where foreign elements are open, in order and disjoint
	intervals: Array<[number, number]>;
};

type HTMLIgnoreTarget = {
	comment: Regions.OpaqueSource;
	element: Regions.Element;
};

type HTMLIgnoreRange = HTMLIgnoreTarget & { range: [number, number] };

type IgnoreStructure = {
	attachments: Map<Regions.OpeningTag, 'nested' | 'top-level' | false>;
	contained: Set<Regions.ClosingTag>;
};

/**
 * Decides which void closing tags formatting rewrites or drops in place.
 */
export default async function decideCorrections(
	document: Regions.Document
): Promise<Regions.Corrections> {
	// Documents without source offsets receive no corrections
	if (
		!hasSourceOffsets(document.root) ||
		!document.fragments.every(({ node }) => hasOffsets(node))
	) {
		return {};
	}

	const directiveTargets = findIgnoreDirectiveTargets(document);
	const blockAncestors = new Map<
		Regions.Fragment,
		ReadonlyArray<Regions.Element>
	>();

	for (const { target } of directiveTargets) {
		if (target.kind === 'opening-tag' && target.fragment.isBlock) {
			blockAncestors.set(target.fragment, []);
		}
	}

	const initial = await findDocumentRegions(document, {}, blockAncestors);
	const regions = listRegions(initial.regions);
	const ignoredClosingTags = new Set(
		directiveTargets
			.map(({ target }) => target)
			.filter(({ kind }) => kind === 'closing-tag')
	);
	const closingTags = decideVoidClosingTags(
		regions,
		(tag) =>
			!tag.isInForeignContent &&
			startsWithName(tag) &&
			!tag.fragment.protection &&
			!ignoredClosingTags.has(tag)
	);
	const apparentRanges = matchTargetElements(directiveTargets, regions).map(
		({ comment, element }): HTMLIgnoreRange => ({
			comment,
			element,
			range: [
				comment.position.offset!,
				findElementEnd(element, document),
			],
		})
	);
	const { attachments, contained } = await readIgnoreStructure(
		apparentRanges,
		closingTags,
		blockAncestors
	);
	const ranges = apparentRanges.filter(({ comment, element }) => {
		const attachment = attachments.get(element.opening);
		return attachment === undefined
			? element.precedingComment === undefined ||
					element.precedingComment === comment
			: attachment !== false;
	});
	const confirmedIgnoreTargets = new Set(
		ranges
			.filter(({ comment, element }) => {
				const attachment = attachments.get(element.opening);
				return (
					attachment === 'nested' ||
					(attachment === undefined &&
						element.precedingComment === comment &&
						canHaveHTMLIgnoreDirective(element))
				);
			})
			.map(({ element }) => element.opening)
	);
	const ignoredRanges = mergeRanges(ranges.map(({ range }) => range));
	const explicitRanges = mergeRanges(
		ranges
			.filter(({ element }) => hasExplicitEnd(element))
			.map(({ range }) => range)
	);
	const uncertainTargets = Map.groupBy(
		ranges.filter(
			({ element }) =>
				!hasExplicitEnd(element) &&
				confirmedIgnoreTargets.has(element.opening)
		),
		({ element }) => element.opening.fragment
	);
	const ambiguousIgnoreTargets = new Set<Regions.OpeningTag>();

	for (const tag of closingTags.keys()) {
		const offset = tag.position.offset!;

		if (!isInRanges(ignoredRanges, offset)) {
			continue;
		}

		closingTags.delete(tag);

		// A void closing tag can hide an implicit end from the HTML parser. The
		// provisional range may then include later siblings
		const target = uncertainTargets
			.get(tag.fragment)
			?.find(
				({ range: [start, end] }) => start <= offset && offset < end
			);

		if (
			target &&
			!isInRanges(explicitRanges, offset) &&
			!contained.has(tag)
		) {
			ambiguousIgnoreTargets.add(target.element.opening);
		}
	}

	return { ambiguousIgnoreTargets, closingTags, confirmedIgnoreTargets };
}

/**
 * Finds which elements the ignore directives protect and which candidate
 * closing tags lie inside them. Parses only as far as the relevant tags.
 */
async function readIgnoreStructure(
	targets: ReadonlyArray<HTMLIgnoreRange>,
	closingTags: ReadonlyMap<Regions.ClosingTag, string>,
	blockAncestors: ReadonlyMap<
		Regions.Fragment,
		ReadonlyArray<Regions.Element>
	>
): Promise<IgnoreStructure> {
	const structure: IgnoreStructure = {
		attachments: new Map(),
		contained: new Set(),
	};

	if (targets.length === 0) {
		return structure;
	}

	const candidates = Map.groupBy(
		closingTags.keys(),
		({ fragment }) => fragment
	);

	for (const [fragment, blockTargets] of Map.groupBy(
		targets,
		({ element }) => element.opening.fragment
	)) {
		if (
			!fragment.isBlock ||
			endsAtEndCondition(readHTMLBlockText(fragment.node))
		) {
			continue;
		}

		let end = 0;
		const blockCandidates = candidates.get(fragment) ?? [];

		for (const {
			element,
			range: [start, stop],
		} of blockTargets) {
			const candidate = blockCandidates.findLast(
				({ position }) =>
					start <= position.offset! && position.offset! < stop
			);
			const needsCrossingCheck =
				element.precedingComment === undefined &&
				findEndFragment(element) !== fragment;

			if (candidate !== undefined || needsCrossingCheck) {
				end = Math.max(end, element.opening.end);
			}

			if (candidate && !hasExplicitEnd(element)) {
				end = Math.max(end, candidate.end);
			}
		}

		if (end > 0) {
			const candidateParents = new Map<
				Regions.ClosingTag,
				Regions.Element | undefined
			>();
			const { elements } = await matchRawTags(
				[fragment],
				{ closingTags },
				blockAncestors.get(fragment),
				{
					candidateParents,
					end,
				}
			);
			const comments = new Map(
				blockTargets.map(({ comment, element }) => [
					element.opening,
					comment,
				])
			);
			const protectedElements = new Set<Regions.Element>();

			for (const element of elements) {
				const { opening, parent, precedingComment } = element;
				const comment = comments.get(opening);
				const isTarget =
					comment !== undefined && precedingComment === comment;

				if (comment && precedingComment !== undefined) {
					structure.attachments.set(
						opening,
						isTarget &&
							(parent?.opening.fragment === fragment
								? 'nested'
								: 'top-level')
					);
				}

				if (isTarget || (parent && protectedElements.has(parent))) {
					protectedElements.add(element);
				}
			}

			for (const [tag, parent] of candidateParents) {
				if (parent && protectedElements.has(parent)) {
					structure.contained.add(tag);
				}
			}
		}
	}

	return structure;
}

/**
 * Checks whether the element ends at its own opening or closing tag.
 */
function hasExplicitEnd({ end }: Regions.Element): boolean {
	return end === 'closing-tag' || end === 'opening-tag';
}

/**
 * Checks whether an HTML ignore directive can protect this element. Both the
 * element and its parent must open in the same block that ends at a blank line.
 */
function canHaveHTMLIgnoreDirective(element: Regions.Element): boolean {
	const { fragment } = element.opening;

	return (
		fragment.isBlock &&
		element.parent?.opening.fragment === fragment &&
		!endsAtEndCondition(readHTMLBlockText(fragment.node))
	);
}

/**
 * Checks whether a closing tag’s name directly follows `</`. A browser reads
 * `</` followed by whitespace as a comment, not as a tag.
 */
function startsWithName(tag: Regions.ClosingTag): boolean {
	return tag.fragment.node.value.startsWith(`</${tag.sourceName}`, tag.start);
}

/**
 * Decides the void closing tags that formatting rewrites as `<br />` or drops,
 * mapped to their replacement text.
 */
function decideVoidClosingTags(
	regions: ReadonlyArray<Regions.Region>,
	isCorrectable: (tag: Regions.ClosingTag) => boolean
): Map<Regions.ClosingTag, string> {
	const closingTags = new Map<Regions.ClosingTag, string>();

	for (const region of regions) {
		for (const tag of region.unpairedClosingTags) {
			if (
				!isVoidTag(tag.name) ||
				!isCorrectable(tag) ||
				isInForeignContent(tag, region)
			) {
				continue;
			}

			if (tag.name === 'br') {
				closingTags.set(tag, '<br />');
			} else if (followsOwnOpeningTag(tag, region)) {
				closingTags.set(tag, '');
			}
		}
	}

	return closingTags;
}

/**
 * Checks whether a closing tag directly follows an opening tag of the same
 * name, in its own fragment or at the end of the inline fragment before it.
 */
function followsOwnOpeningTag(
	tag: Regions.ClosingTag,
	region: Regions.Region
): boolean {
	const { fragment } = tag;
	const index = fragment.tokens.indexOf(tag);

	if (index > 0) {
		const previous = fragment.tokens[index - 1]!;

		return (
			previous.kind === 'opening-tag' &&
			previous.name === tag.name &&
			previous.end === tag.start
		);
	}

	const { fragments } = region;
	const previousFragment = fragments[fragments.indexOf(fragment) - 1];
	const opening = previousFragment?.tokens.at(-1);

	return (
		tag.start === 0 &&
		!fragment.isBlock &&
		previousFragment !== undefined &&
		!previousFragment.isBlock &&
		opening?.kind === 'opening-tag' &&
		opening.name === tag.name &&
		opening.end === previousFragment.node.value.length &&
		previousFragment.node.position?.end.offset ===
			fragment.node.position?.start.offset
	);
}

/**
 * Checks whether a closing tag lies inside an open SVG or MathML element.
 */
function isInForeignContent(
	tag: Regions.ClosingTag,
	region: Regions.Region
): boolean {
	const { hasForeignAncestor, intervals } = getForeignContent(region);
	const offset = tag.position.offset!;
	let low = 0;
	let high = intervals.length - 1;
	let found: [number, number] | undefined;

	// Finds the last interval that starts before the tag
	while (low <= high) {
		const middle = Math.floor((low + high) / 2);

		if (intervals[middle]![0] < offset) {
			found = intervals[middle];
			low = middle + 1;
		} else {
			high = middle - 1;
		}
	}

	return hasForeignAncestor || (found !== undefined && found[1] > offset);
}

/**
 * Lists open foreign element ranges and checks for a foreign ancestor.
 */
function getForeignContent(region: Regions.Region): ForeignContent {
	let content = foreignContents.get(region);

	if (!content) {
		const intervals: Array<[number, number]> = [];

		for (const element of region.elements) {
			const { end, isForeign, opening } = element;

			if (!isForeign || end === 'opening-tag') {
				continue;
			}

			const start = opening.position.offset!;
			const stop = findOpenEnd(element);
			const last = intervals.at(-1);

			// Elements are in source order, so each starts after the last start
			if (last && start <= last[1]) {
				last[1] = Math.max(last[1], stop);
			} else {
				intervals.push([start, stop]);
			}
		}

		content = {
			hasForeignAncestor: region.ancestors.some(
				({ isForeign }) => isForeign
			),
			intervals,
		};
		foreignContents.set(region, content);
	}

	return content;
}

/**
 * Returns a foreign element’s closing tag offset, or `Infinity` if still open.
 * Prettier never closes foreign elements implicitly.
 */
function findOpenEnd({ endTag }: Regions.Element): number {
	return endTag ? endTag.position.offset! : Number.POSITIVE_INFINITY;
}

/**
 * Pairs elements with the HTML ignore comments that protect them.
 */
export function findHTMLIgnoreTargets(
	document: Regions.Document,
	regions: ReadonlyArray<Regions.Region>,
	{ confirmedIgnoreTargets }: Regions.Corrections
): HTMLIgnoreTarget[] {
	return matchTargetElements(
		findIgnoreDirectiveTargets(document),
		regions
	).filter(({ comment, element }) =>
		element.precedingComment === undefined
			? confirmedIgnoreTargets?.has(element.opening)
			: element.precedingComment === comment &&
				canHaveHTMLIgnoreDirective(element)
	);
}

/**
 * Pairs elements with their apparent `prettier-ignore` directives.
 */
function matchTargetElements(
	targets: ReadonlyArray<DirectiveTarget>,
	regions: ReadonlyArray<Regions.Region>
): HTMLIgnoreTarget[] {
	const elements = new Map(
		regions.flatMap(({ elements: regionElements }) =>
			regionElements.map((element) => [element.opening, element] as const)
		)
	);

	return targets.flatMap(({ comment, target }) => {
		const element =
			target.kind === 'opening-tag' ? elements.get(target) : undefined;

		return element ? [{ comment, element }] : [];
	});
}

/**
 * Finds HTML ignore comments followed by a tag in the same fragment, with only
 * whitespace between them.
 */
function findIgnoreDirectiveTargets(
	document: Regions.Document
): DirectiveTarget[] {
	const targets: DirectiveTarget[] = [];

	for (const fragment of document.fragments) {
		const { tokens } = fragment;
		const { value } = fragment.node;

		for (const [index, token] of tokens.entries()) {
			if (!isHTMLIgnoreComment(token, value)) {
				continue;
			}

			const target = tokens[index + 1];

			if (
				target &&
				target.kind !== 'opaque' &&
				value.slice(token.end, target.start).trim() === ''
			) {
				targets.push({ comment: token, target });
			}
		}
	}

	return targets;
}

/**
 * Checks whether a token is a Prettier HTML ignore comment.
 */
function isHTMLIgnoreComment(
	token: Regions.Token,
	value: string
): token is Regions.OpaqueSource {
	return (
		token.kind === 'opaque' &&
		token.construct === 'comment' &&
		HTML_IGNORE_COMMENT_PATTERN.test(value.slice(token.start, token.end))
	);
}

/**
 * Merges source ranges into disjoint ranges in order.
 */
function mergeRanges(
	ranges: ReadonlyArray<[number, number]>
): Array<[number, number]> {
	const merged: Array<[number, number]> = [];

	for (const [start, end] of ranges.toSorted(([a], [b]) => a - b)) {
		const last = merged.at(-1);

		if (last && start <= last[1]) {
			last[1] = Math.max(last[1], end);
		} else {
			merged.push([start, end]);
		}
	}

	return merged;
}

/**
 * Checks whether an offset falls in one of a list of disjoint source ranges in
 * order. A range’s end is the offset after its element, so it isn’t included.
 */
function isInRanges(
	ranges: ReadonlyArray<[number, number]>,
	offset: number
): boolean {
	let low = 0;
	let high = ranges.length - 1;

	while (low <= high) {
		const middle = Math.floor((low + high) / 2);
		const [start, end] = ranges[middle]!;

		if (offset < start) {
			high = middle - 1;
		} else if (offset >= end) {
			low = middle + 1;
		} else {
			return true;
		}
	}

	return false;
}

/**
 * Lists every region in source order, each before the regions nested in it.
 */
function listRegions(regions: ReadonlyArray<Regions.Region>): Regions.Region[] {
	return regions.flatMap((region) => [
		region,
		...listRegions(region.regions),
	]);
}

/**
 * Checks whether a Markdown container, its blocks, and the containers nested in
 * it record where they start and end in the source.
 */
function hasSourceOffsets(container: Regions.Container): boolean {
	return (
		hasOffsets(container.node) &&
		container.node.children.every((child) => hasOffsets(child)) &&
		container.containers.every((nested) => hasSourceOffsets(nested))
	);
}

/**
 * Checks whether a node records where it starts and ends in the source.
 */
function hasOffsets(node: AST.Node): boolean {
	return (
		node.position?.start.offset !== undefined &&
		node.position.end.offset !== undefined
	);
}
