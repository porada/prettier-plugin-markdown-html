import type { ParserOptions } from 'prettier';
import type { NativeHTMLNode } from '../format-html/index.ts';
import type { Regions } from '../types/index.d.ts';
import * as pluginHTML from 'prettier/plugins/html';
import { isRawTextTag, isVoidTag } from '../html-tags/index.ts';
import { getIgnoreCommentKind } from '../markdown-ignore/index.ts';

// Append a custom element to reveal which ancestors Prettier leaves open at the
// end of the HTML block. Identify it by position so source content cannot be
// mistaken for the marker.
const BLOCK_END_MARKER = '<prettier-plugin-markdown-html-block-end>';

// An HTML block may leave up to this many raw elements open, including those
// inherited from enclosing Markdown containers.
export const MAX_OPEN_ELEMENTS = 100;

// Use the start of the document when a node has no position.
const UNKNOWN_POINT: Regions.Location['position'] = {
	column: 1,
	line: 1,
	offset: 0,
};

/**
 * Selects nested Markdown containers and their subtrees. An enclosed container
 * lies within an HTML region of an outer container.
 */
export type ContainerFilter = (
	container: Regions.Container,
	isEnclosed: boolean
) => boolean;

// Follow enclosing elements from the innermost source tag outward.
type ElementPath = { element: Regions.Element; outer: ElementPath } | undefined;

type Matching = {
	elements: Regions.Element[];
	// Each entry gives the index of a block among its container’s children and
	// the elements still open after it, outermost first.
	openElementsAfter: Array<{ elements: Regions.Element[]; index: number }>;
	// Matching records the first excess element and skips the remaining blocks.
	overflow: Regions.Element | undefined;
	unpairedClosingTags: Regions.ClosingTag[];
};

// Reuse the complete region tree if the first pass finds no closing tags to
// correct. Filtered reads need their own traversal.
const uncorrectedRegions = new WeakMap<Regions.Document, Regions.Region[]>();

/**
 * Pairs the raw tags of a document in source order, applying any corrections,
 * and divides the document into the regions that the plugin formats or rejects.
 * The optional filter skips nested containers and their regions.
 */
export default async function findDocumentRegions(
	document: Regions.Document,
	corrections: Regions.Corrections = {},
	isRead?: ContainerFilter
): Promise<Regions.DocumentRegions> {
	const isReused = !corrections.closingTags?.size && !isRead;
	let regions = isReused ? uncorrectedRegions.get(document) : undefined;

	if (!regions) {
		regions = await findContainerRegions(
			document.root,
			undefined,
			[],
			document,
			corrections,
			isRead
		);

		if (isReused) {
			uncorrectedRegions.set(document, regions);
		}
	}

	return { corrections, document, regions };
}

/**
 * Returns the fragment where an element ends, or `undefined` if the element
 * extends to the end of its container.
 */
export function findEndFragment(
	element: Regions.Element
): Regions.Fragment | undefined {
	const { end, endTag, opening } = element;

	return end === 'implicit' || end === 'opening-tag'
		? opening.fragment
		: endTag?.fragment;
}

/**
 * Pairs raw tags across a container’s HTML blocks or within one sequence of
 * inline fragments. Enclosing raw elements provide context but cannot pair with
 * those tags. Corrections can change which closing tags participate.
 */
export async function matchRawTags(
	fragments: ReadonlyArray<Regions.Fragment>,
	corrections: Regions.Corrections = {},
	ancestors: ReadonlyArray<Regions.Element> = []
): Promise<Matching> {
	const elements: Regions.Element[] = [];
	const openElementsAfter: Matching['openElementsAfter'] = [];
	const unpairedClosingTags: Regions.ClosingTag[] = [];
	// Track elements that can still pair with a later closing tag.
	const unpairedElements: Regions.Element[] = [];
	// Once an ancestor’s closing tag ends an element in the same HTML block, no
	// later closing tag can pair with that element.
	const closedInBlock = new Set<Regions.Element>();
	// Keep the elements around the current position in outermost-first order.
	let openElements: Regions.Element[] = [];
	let overflow: Regions.Element | undefined;

	for (const fragment of fragments) {
		const context = [...ancestors, ...openElements];
		let hasUnfinishedToken = false;

		for (const token of fragment.tokens) {
			if (token.kind === 'opening-tag') {
				const parent = openElements.at(-1) ?? ancestors.at(-1);
				const element: Regions.Element = {
					closing: undefined,
					end: 'unclosed',
					endTag: undefined,
					name: token.name,
					opening: token,
					parent,
				};
				elements.push(element);

				if (isVoidTag(token.name)) {
					element.end = 'opening-tag';
				} else {
					unpairedElements.push(element);
					openElements.push(element);
				}
			} else if (
				token.kind === 'closing-tag' &&
				!corrections.closingTags?.has(token)
			) {
				const index = unpairedElements.findLastIndex(
					(candidate) =>
						candidate.name === token.name &&
						!closedInBlock.has(candidate)
				);

				if (index === -1) {
					unpairedClosingTags.push(token);
					continue;
				}

				const [element] = unpairedElements.splice(index, 1);
				element!.closing = token;
				element!.end = 'closing-tag';
				element!.endTag = token;

				const openIndex = openElements.indexOf(element!);

				// The inner elements end here. Those of the same HTML block
				// close with the element, as in Prettier’s parse, so a later
				// closing tag pairs with an element around them. Other inner
				// elements can still pair later.
				if (openIndex !== -1) {
					for (const innerElement of openElements.splice(openIndex)) {
						innerElement.endTag ??= token;

						if (
							fragment.isBlock &&
							innerElement.opening.fragment === fragment
						) {
							closedInBlock.add(innerElement);
						}
					}
				}
			} else if (token.kind === 'opaque' && token.end === undefined) {
				hasUnfinishedToken = true;
			}
		}

		// A block that ends inside an opaque construct has no complete reading.
		if (
			fragment.isBlock &&
			unpairedElements.some(
				({ opening }) => opening.fragment === fragment
			) &&
			!hasUnfinishedToken
		) {
			openElements = await readBlockStructure(fragment, {
				context,
				corrections,
				elements,
				openElements,
				unpairedElements,
			});
		}

		if (fragment.isBlock) {
			// Stop before later blocks copy the growing stack again.
			if (ancestors.length + openElements.length > MAX_OPEN_ELEMENTS) {
				overflow = [...ancestors, ...openElements][MAX_OPEN_ELEMENTS];
				break;
			}

			openElementsAfter.push({
				elements: [...openElements],
				index: fragment.index,
			});
		}
	}

	for (const element of unpairedElements) {
		if (element.endTag) {
			element.end = 'enclosing';
		}
	}

	return { elements, openElementsAfter, overflow, unpairedClosingTags };
}

/**
 * Returns the elements still open after parsing an HTML block in context.
 * Elements opened in earlier blocks and self-closing HTML elements need
 * explicit closing tags. If parsing fails, earlier matches stay intact.
 */
async function readBlockStructure(
	fragment: Regions.Fragment,
	{
		context,
		corrections,
		elements,
		openElements,
		unpairedElements,
	}: {
		// The elements already open before the block appear outermost first.
		context: ReadonlyArray<Regions.Element>;
		corrections: Regions.Corrections;
		elements: ReadonlyArray<Regions.Element>;
		openElements: ReadonlyArray<Regions.Element>;
		unpairedElements: Regions.Element[];
	}
): Promise<Regions.Element[]> {
	const { value } = fragment.node;
	const elementsByOffset = new Map<number, Regions.Element>();
	const blockElements = new Map(
		elements
			.filter(({ opening }) => opening.fragment === fragment)
			.map((element) => [element.opening, element])
	);
	let html = '';

	for (const element of context) {
		elementsByOffset.set(html.length, element);
		html += `<${element.opening.sourceName}>`;
	}

	let offset = 0;
	// Record where each closing tag paired with a self-closing element occurs
	// in the HTML passed to the parser.
	const selfClosedTagOffsets = new Set<number>();

	for (const token of fragment.tokens) {
		const replacement =
			token.kind === 'closing-tag'
				? corrections.closingTags?.get(token)
				: undefined;

		if (
			token.kind === 'closing-tag' &&
			replacement === undefined &&
			elements.some(
				({ closing, opening }) =>
					closing === token && opening.isSelfClosing
			)
		) {
			selfClosedTagOffsets.add(html.length + token.start - offset);
		}

		if (token.kind === 'opening-tag') {
			elementsByOffset.set(
				html.length + token.start - offset,
				blockElements.get(token)!
			);
		} else if (token.kind === 'closing-tag' && replacement !== undefined) {
			html += value.slice(offset, token.start);
			html += replacement;
			offset = token.end;
		}
	}

	html += value.slice(offset);

	const markerOffset = html.length;
	let root: NativeHTMLNode;

	try {
		root = (await pluginHTML.parsers.html.parse(
			`${html}${BLOCK_END_MARKER}`,
			{ parser: 'html' } as ParserOptions
		)) as NativeHTMLNode;
	} catch {
		return [...openElements];
	}

	let markerPath: Set<Regions.Element> | undefined;
	// Track enclosing elements Prettier closes at a descendant’s closing tag
	// after reading that descendant as self-closing.
	const closedByTag = new Set<Regions.Element>();
	// Carry the enclosing source tags with each node so deeply nested HTML can
	// be visited without recursion.
	const pending: Array<{ node: NativeHTMLNode; path: ElementPath }> = [
		{ node: root, path: undefined },
	];

	// Use the nearest enclosing element with a source tag as the parent.
	while (pending.length > 0) {
		const { node, path } = pending.pop()!;

		// The root and elements always have children.
		for (const child of node.children!) {
			const start = child.sourceSpan.start.offset;

			if (child.kind !== 'element') {
				continue;
			}

			if (start === markerOffset) {
				markerPath = new Set();

				for (let link = path; link; link = link.outer) {
					markerPath.add(link.element);
				}

				continue;
			}

			const element = elementsByOffset.get(start);

			// Each parsed element starts at a source tag or a context tag,
			// since the scan reads tags as Prettier does.
			/* v8 ignore next 4 -- @preserve */
			if (!element) {
				pending.push({ node: child, path });
				continue;
			}

			if (element.opening.fragment === fragment) {
				element.parent = path?.element;

				if (
					child.endSourceSpan &&
					selfClosedTagOffsets.has(child.endSourceSpan.start.offset)
				) {
					closedByTag.add(element);
				}
			}

			pending.push({ node: child, path: { element, outer: path } });
		}
	}

	// Blocks that end inside a tag or another opaque construct go unread, so
	// the marker follows complete content.
	/* v8 ignore next 3 -- @preserve */
	if (!markerPath) {
		return [...openElements];
	}

	// Prettier closes self-closing syntax that a browser leaves open, so the
	// closing tag that Prettier pairs with an enclosing element closes the
	// self-closing element instead.
	const isOpen = (element: Regions.Element): boolean =>
		element.opening.fragment !== fragment ||
		element.opening.isSelfClosing ||
		closedByTag.has(element) ||
		markerPath.has(element);

	for (const element of unpairedElements.filter(
		(candidate) => !isOpen(candidate)
	)) {
		element.end = 'implicit';
		element.endTag = undefined;
		unpairedElements.splice(unpairedElements.indexOf(element), 1);
	}

	return openElements.filter((element) => isOpen(element));
}

/**
 * Finds regions in this container and its nested containers. The supplied
 * ancestors are raw elements open around the container. Returns the regions
 * that belong to no region within this container.
 */
async function findContainerRegions(
	container: Regions.Container,
	enclosing: Regions.Region | undefined,
	ancestors: ReadonlyArray<Regions.Element>,
	document: Regions.Document,
	corrections: Regions.Corrections,
	isRead: ContainerFilter | undefined
): Promise<Regions.Region[]> {
	const children = container.node.children ?? [];
	const matching = await matchRawTags(
		container.blocks,
		corrections,
		ancestors
	);

	if (matching.overflow) {
		return [
			createOverflowRegion(container, {
				ancestors,
				enclosing,
				overflow: matching.overflow,
			}),
		];
	}

	const spans = findSpans(container, matching, children.length);
	const regionsByKey = new Map<string, Regions.BlockRegion>();
	const regionsByIndex = new Map<number, Regions.BlockRegion>();

	const findAncestors = (index: number): Regions.Element[] => [
		...ancestors,
		...(matching.openElementsAfter.findLast(
			(snapshot) => snapshot.index < index
		)?.elements ?? []),
	];

	const inlineMatchings = new Map<Regions.InlineBlock, Matching>();
	const leftOpenElements = new Map<number, Regions.Element[]>();
	// Keep the first inline region per block to leave raw text or `pre` open.
	const firstLeftOpenInlines = new Map<number, Regions.InlineBlock>();

	for (const inline of container.inlines) {
		const inlineMatching = await matchRawTags(
			inline.fragments,
			corrections,
			findAncestors(inline.index)
		);
		const leftOpen = inlineMatching.elements.filter(leavesInlineTextOpen);

		inlineMatchings.set(inline, inlineMatching);

		// Raw or preformatted text may extend beyond the Markdown block where
		// it starts. Keep the rest of the container in the rejected region.
		if (leftOpen.length > 0) {
			spans.push([inline.index, children.length]);

			if (!firstLeftOpenInlines.has(inline.index)) {
				firstLeftOpenInlines.set(inline.index, inline);
			}

			leftOpenElements.set(inline.index, [
				...(leftOpenElements.get(inline.index) ?? []),
				...leftOpen,
			]);
		}
	}

	/**
	 * Returns the region for the smallest run of blocks around a block that no
	 * span crosses. These runs either nest or don’t overlap. A run that reaches
	 * past the last child ends with the container.
	 */
	const getRunRegion = (index: number): Regions.BlockRegion => {
		const [firstIndex, end] = findRun(index, spans);
		const key = `${firstIndex}:${end}`;
		let region = regionsByKey.get(key);

		if (!region) {
			const lastIndex = Math.min(end, children.length - 1);
			const nodes = children.slice(firstIndex, lastIndex + 1);

			region = {
				ancestors: findAncestors(firstIndex),
				container,
				elements: [],
				firstIndex,
				fragments: [],
				isProtected: nodes.every((node) =>
					document.protections.has(node)
				),
				kind: 'block',
				lastIndex,
				nodes,
				parent: undefined,
				regions: [],
				position: nodes[0]!.position?.start ?? UNKNOWN_POINT,
				unpairedClosingTags: [],
			};
			regionsByKey.set(key, region);
		}

		return region;
	};

	// Each HTML block belongs to the smallest run around it.
	for (const fragment of container.blocks) {
		const region = getRunRegion(fragment.index);

		region.fragments.push(fragment);
		regionsByIndex.set(fragment.index, region);
	}

	for (const [index, elements] of leftOpenElements) {
		const region = getRunRegion(index);

		// A Markdown block can leave more elements open than JavaScript can
		// pass to `push` in one call.
		for (const element of elements) {
			region.elements.push(element);
		}
	}

	for (const element of matching.elements) {
		regionsByIndex
			.get(element.opening.fragment.index)!
			.elements.push(element);
	}

	for (const tag of matching.unpairedClosingTags) {
		regionsByIndex.get(tag.fragment.index)!.unpairedClosingTags.push(tag);
	}

	// Each run is the smallest around its first block, so sorting by first
	// index puts each run after the runs around it.
	const blockRegions = [...regionsByKey.values()].toSorted(
		(a, b) => a.firstIndex - b.firstIndex
	);
	const findInnermostRegion = (
		index: number
	): Regions.BlockRegion | undefined =>
		blockRegions.findLast(
			({ firstIndex, lastIndex }) =>
				firstIndex <= index && index <= lastIndex
		);
	const outerRegions: Regions.Region[] = [];

	const attach = (
		region: Regions.Region,
		parent: Regions.BlockRegion | undefined
	): void => {
		region.parent = parent ?? enclosing;
		(parent?.regions ?? outerRegions).push(region);
	};

	for (const [index, region] of blockRegions.entries()) {
		attach(
			region,
			blockRegions
				.slice(0, index)
				.findLast(
					({ firstIndex, lastIndex }) =>
						firstIndex <= region.firstIndex &&
						region.lastIndex <= lastIndex
				)
		);
	}

	for (const inline of container.inlines) {
		if (inline.isSetext) {
			continue;
		}

		const inlineMatching = inlineMatchings.get(inline)!;
		const firstLeftOpen = firstLeftOpenInlines.get(inline.index);
		let parent = findInnermostRegion(inline.index);

		// The region that runs from a paragraph, heading, or table cell to the
		// end of the container starts there, after the table cells before it.
		// When the run starts earlier, an enclosing element’s region takes in
		// the run, so the cells before share its decision.
		if (
			firstLeftOpen &&
			parent === getRunRegion(inline.index) &&
			parent.firstIndex === inline.index &&
			container.inlines.indexOf(inline) <
				container.inlines.indexOf(firstLeftOpen)
		) {
			parent = blockRegions.find((region) => region === parent!.parent);
		}

		attach(
			{
				ancestors: findAncestors(inline.index),
				container,
				elements: inlineMatching.elements,
				fragments: inline.fragments,
				index: inline.index,
				isProtected: document.protections.has(inline.node),
				kind: 'inline',
				node: inline.node,
				parent: undefined,
				regions: [],
				position: inline.node.position?.start ?? UNKNOWN_POINT,
				unpairedClosingTags: inlineMatching.unpairedClosingTags,
			},
			parent
		);
	}

	for (const nested of container.containers) {
		const parent = findInnermostRegion(nested.index!);

		if (isRead && !isRead(nested, (parent ?? enclosing) !== undefined)) {
			continue;
		}

		for (const region of await findContainerRegions(
			nested,
			parent ?? enclosing,
			findAncestors(nested.index!),
			document,
			corrections,
			isRead
		)) {
			(parent?.regions ?? outerRegions).push(region);
		}
	}

	for (const region of blockRegions) {
		region.regions = sortRegions(region.regions);
	}

	return sortRegions(outerRegions);
}

/**
 * Creates one fallback region covering the container and its descendants once
 * too many elements remain open after an HTML block.
 */
function createOverflowRegion(
	container: Regions.Container,
	{
		ancestors,
		enclosing,
		overflow,
	}: {
		ancestors: ReadonlyArray<Regions.Element>;
		enclosing: Regions.Region | undefined;
		overflow: Regions.Element;
	}
): Regions.BlockRegion {
	const nodes = [...container.node.children];
	const fragments: Regions.Fragment[] = [];
	const pending = [container];

	for (const current of pending) {
		for (const fragment of current.blocks) {
			fragments.push(fragment);
		}

		// Source setext headings have no HTML regions.
		for (const inline of current.inlines) {
			if (!inline.isSetext) {
				for (const fragment of inline.fragments) {
					fragments.push(fragment);
				}
			}
		}

		for (const nested of current.containers) {
			pending.push(nested);
		}
	}

	return {
		ancestors: [...ancestors],
		container,
		elements: [],
		firstIndex: 0,
		fragments,
		isProtected: fragments.every(
			({ node, protection }) =>
				protection !== undefined ||
				getIgnoreCommentKind(node) !== undefined
		),
		kind: 'block',
		lastIndex: nodes.length - 1,
		nodes,
		overflow,
		parent: enclosing,
		// Matching stops after an HTML block, so the container has children.
		position: nodes[0]!.position?.start ?? UNKNOWN_POINT,
		regions: [],
		unpairedClosingTags: [],
	};
}

/**
 * Checks whether an inline tag leaves raw or preformatted text open.
 */
function leavesInlineTextOpen(element: Regions.Element): boolean {
	return (
		element.end !== 'closing-tag' &&
		element.end !== 'opening-tag' &&
		(element.name === 'pre' || isRawTextTag(element.name))
	);
}

/**
 * Finds the spans of container children covered by raw elements or unclosed
 * opaque constructs. Open-ended spans extend past the last child so a final
 * HTML block can still form its own region.
 */
function findSpans(
	container: Regions.Container,
	matching: Matching,
	containerEnd: number
): Array<[number, number]> {
	const spans: Array<[number, number]> = [];

	for (const element of matching.elements) {
		const { end, opening } = element;

		if (end !== 'implicit' && end !== 'opening-tag') {
			spans.push([
				opening.fragment.index,
				findEndFragment(element)?.index ?? containerEnd,
			]);
		}
	}

	// Raw text that continues past its fragment belongs to its element.
	for (const fragment of container.blocks) {
		for (const token of fragment.tokens) {
			if (
				token.kind === 'opaque' &&
				token.end === undefined &&
				token.construct !== 'raw-text'
			) {
				spans.push([fragment.index, containerEnd]);
			}
		}
	}

	return spans;
}

/**
 * Finds the smallest run of blocks around a block that no span crosses. A span
 * crosses a run when one of its ends is inside and the other outside.
 */
function findRun(
	index: number,
	spans: ReadonlyArray<[number, number]>
): [number, number] {
	let first = index;
	let last = index;
	let isExtended = true;

	while (isExtended) {
		isExtended = false;

		for (const [start, end] of spans) {
			const isStartInside = first <= start && start <= last;
			const isEndInside = first <= end && end <= last;

			if (isStartInside !== isEndInside) {
				first = Math.min(first, start);
				last = Math.max(last, end);
				isExtended = true;
			}
		}
	}

	return [first, last];
}

/**
 * Sorts regions in source order.
 */
function sortRegions(regions: ReadonlyArray<Regions.Region>): Regions.Region[] {
	return regions.toSorted((a, b) => a.position.offset! - b.position.offset!);
}
