import type { AST, Regions } from '../types/index.d.ts';
import findDocumentRegions from '../find-document-regions/index.ts';
import { isVoidTag } from '../html-tags/index.ts';
import { findEmbeddedIgnore } from '../markdown-ignore/index.ts';

// Where each region has foreign content, computed once per region
const foreignContents = new WeakMap<Regions.Region, ForeignContent>();

type ForeignContent = {
	hasForeignAncestor: boolean;
	// Source ranges where foreign elements are open, in order and disjoint
	intervals: Array<[number, number]>;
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

	const { regions } = await findDocumentRegions(document);
	const closingTags = decideVoidClosingTags(listCorrectableRegions(regions));

	return { closingTags };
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
	regions: ReadonlyArray<Regions.Region>
): Map<Regions.ClosingTag, string> {
	const closingTags = new Map<Regions.ClosingTag, string>();

	for (const region of regions) {
		for (const tag of region.unpairedClosingTags) {
			if (
				!isVoidTag(tag.name) ||
				tag.isInForeignContent === true ||
				!startsWithName(tag) ||
				tag.fragment.protection !== undefined ||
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
 * Lists regions outside the raw HTML regions that an embedded comment skips.
 */
function listCorrectableRegions(
	regions: ReadonlyArray<Regions.Region>
): Regions.Region[] {
	return regions.flatMap((region) =>
		findEmbeddedIgnore(region)
			? []
			: [region, ...listCorrectableRegions(region.regions)]
	);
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
