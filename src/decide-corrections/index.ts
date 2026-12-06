import type { ContainerFilter } from '../find-document-regions/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import findDocumentRegions from '../find-document-regions/index.ts';
import { findForeignTag, isVoidTag } from '../html-tags/index.ts';
import { findEmbeddedIgnore } from '../markdown-ignore/index.ts';

/**
 * Decides which void closing tags formatting rewrites or drops in place. The
 * optional filter limits the decisions to the containers it reads.
 */
export default async function decideCorrections(
	document: Regions.Document,
	isRead?: ContainerFilter
): Promise<Regions.Corrections> {
	// Documents without source offsets receive no corrections
	if (
		!hasSourceOffsets(document.root) ||
		!document.fragments.every(({ node }) => hasOffsets(node))
	) {
		return {};
	}

	const { regions } = await findDocumentRegions(document, {}, isRead);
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
				!startsWithName(tag) ||
				tag.fragment.protection !== undefined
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
 * Skips whole regions rejected by an embedded ignore comment or foreign tag.
 */
function listCorrectableRegions(
	regions: ReadonlyArray<Regions.Region>
): Regions.Region[] {
	const correctable: Regions.Region[] = [];
	// Visit nested regions in source order without recursion.
	const pending = regions.toReversed();

	while (pending.length > 0) {
		const region = pending.pop()!;

		if (findEmbeddedIgnore(region) ?? findForeignTag(region)) {
			continue;
		}

		correctable.push(region);

		for (let index = region.regions.length - 1; index >= 0; index--) {
			pending.push(region.regions[index]!);
		}
	}

	return correctable;
}

/**
 * Checks for start and end offsets on every container and its block children.
 */
function hasSourceOffsets(root: Regions.Container): boolean {
	const pending = [root];

	for (const container of pending) {
		if (
			!hasOffsets(container.node) ||
			!container.node.children.every((child) => hasOffsets(child))
		) {
			return false;
		}

		for (const nested of container.containers) {
			pending.push(nested);
		}
	}

	return true;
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
