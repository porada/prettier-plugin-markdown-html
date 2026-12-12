import type { ParserOptions } from 'prettier';
import type { NativeHTMLNode } from '../format-html/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import * as pluginHTML from 'prettier/plugins/html';
import { isPreformattedOrRawTextTag, isVoidTag } from '../html-tags/index.ts';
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

// Follow enclosing elements from the innermost source tag outward.
type ElementPath = { element: Regions.Element; outer: ElementPath } | undefined;

type Span = [start: number, end: number];

type Matching = {
	elements: Regions.Element[];
	// Each entry gives the index of a block among its container’s children and
	// the elements still open after it, outermost first.
	openElementsAfter: Array<{ elements: Regions.Element[]; index: number }>;
	// Matching records the first excess element and skips the remaining blocks.
	overflow: Regions.Element | undefined;
	unpairedClosingTags: Regions.ClosingTag[];
};

/**
 * Pairs raw tags in source order and groups the document’s HTML into regions
 * for formatting or rejection.
 */
export default async function findDocumentRegions(
	document: Regions.Document
): Promise<Regions.DocumentRegions> {
	return {
		document,
		regions: await findContainerRegions(
			document.root,
			undefined,
			[],
			document
		),
	};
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
 * Pairs raw tags across a container’s HTML blocks or within a run of inline
 * fragments. The caller’s enclosing elements supply context only.
 */
export async function matchRawTags(
	fragments: ReadonlyArray<Regions.Fragment>,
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
		const context = fragment.isBlock
			? [...ancestors, ...openElements]
			: ancestors;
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
			} else if (token.kind === 'closing-tag') {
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

		if (!fragment.isBlock) {
			continue;
		}

		// A block that ends inside an opaque construct has no complete reading.
		if (
			!hasUnfinishedToken &&
			unpairedElements.at(-1)?.opening.fragment === fragment
		) {
			openElements = await readBlockStructure(fragment, {
				context,
				elements,
				openElements,
				unpairedElements,
			});
		}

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
		elements,
		openElements,
		unpairedElements,
	}: {
		// The elements already open before the block appear outermost first.
		context: ReadonlyArray<Regions.Element>;
		elements: ReadonlyArray<Regions.Element>;
		openElements: ReadonlyArray<Regions.Element>;
		unpairedElements: Regions.Element[];
	}
): Promise<Regions.Element[]> {
	const { source: value } = fragment;
	const elementsByOffset = new Map<number, Regions.Element>();
	let html = '';

	for (const element of context) {
		elementsByOffset.set(html.length, element);
		html += `<${element.opening.sourceName}>`;
	}

	// The block’s HTML follows the context tags.
	const blockOffset = html.length;
	// Record where each closing tag paired with a self-closing element occurs
	// in the HTML passed to the parser.
	const selfClosedTagOffsets = new Set<number>();

	for (const element of elements) {
		const { closing, opening } = element;

		if (opening.fragment === fragment) {
			elementsByOffset.set(blockOffset + opening.start, element);
		}

		if (opening.isSelfClosing && closing?.fragment === fragment) {
			selfClosedTagOffsets.add(blockOffset + closing.start);
		}
	}

	html += value;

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

	for (let index = unpairedElements.length - 1; index >= 0; index--) {
		const element = unpairedElements[index]!;

		if (element.opening.fragment !== fragment) {
			break;
		}

		if (!isOpen(element)) {
			element.end = 'implicit';
			element.endTag = undefined;
			unpairedElements.splice(index, 1);
		}
	}

	return openElements.filter(isOpen);
}

/**
 * Finds regions in this container and its nested containers. The supplied
 * ancestors are raw elements open around the container. Returns the regions
 * that belong to no region within this container.
 */
async function findContainerRegions(
	container: Regions.Container,
	enclosing: Regions.BlockRegion | undefined,
	ancestors: ReadonlyArray<Regions.Element>,
	document: Regions.Document
): Promise<Regions.Region[]> {
	const {
		blocks,
		node: { children },
	} = container;

	if (!children) {
		return [];
	}

	const { protections } = document;
	const matching = await matchRawTags(blocks, ancestors);
	const outer: Regions.Region[] = [];
	const stack: Regions.BlockRegion[] = [];

	function createBlock(
		run: Regions.JoinedRegion,
		context: Regions.Element[]
	): Regions.BlockRegion {
		const nodes = children.slice(run.firstIndex, run.lastIndex + 1);
		return {
			...run,
			ancestors: context,
			container,
			elements: [],
			kind: 'block',
			nodes,
			parent: stack.at(-1) ?? enclosing,
			position: nodes[0]!.position?.start ?? UNKNOWN_POINT,
			regions: [],
			unpairedClosingTags: [],
		};
	}

	if (matching.overflow) {
		const fragments = collectFragments(container);
		const isProtected = fragments.every(
			({ node, protection }) =>
				protection !== undefined ||
				getIgnoreCommentKind(node) !== undefined
		);
		const region = createBlock(
			{
				firstIndex: 0,
				fragments,
				isProtected,
				lastIndex: children.length - 1,
			},
			[...ancestors]
		);
		region.overflow = matching.overflow;
		return [region];
	}

	const spans = findSpans(container, matching, children.length);
	const contextAt = (index: number) => [
		...ancestors,
		...(matching.openElementsAfter.findLast(
			(snapshot) => snapshot.index < index
		)?.elements ?? []),
	];
	const inlines: Regions.InlineRegion[] = [];
	const openText: Regions.Element[] = [];

	for (const { fragments, index, isSetext, node } of container.inlines) {
		const context = contextAt(index);
		const { elements, unpairedClosingTags } = await matchRawTags(
			fragments,
			context
		);

		// Even in a setext heading, an unclosed raw text or preformatted
		// element extends rejection to the end of the container.
		for (const element of elements) {
			if (leavesInlineTextOpen(element)) {
				openText.push(element);
				spans.push([index, children.length]);
			}
		}

		if (!isSetext) {
			inlines.push({
				ancestors: context,
				container,
				elements,
				fragments,
				index,
				isProtected: protections.has(node),
				kind: 'inline',
				node,
				parent: undefined,
				position: node.position?.start ?? UNKNOWN_POINT,
				regions: [],
				unpairedClosingTags,
			});
		}
	}

	const runs = groupBlocks(blocks, spans, container, protections);
	const inlineAt = Map.groupBy(inlines, (inline) => inline.index);
	const nestedAt = Map.groupBy(
		container.containers,
		(nested) => nested.index
	);
	const owners = new Map<number, Regions.BlockRegion>();
	const joined = new Set<number>();

	// A block belongs to the innermost run open at its index. Runs can nest
	// thousands deep, so only Markdown containers use recursion.
	for (const index of children.keys()) {
		while (stack.length > 0 && stack.at(-1)!.lastIndex < index) {
			stack.pop();
		}

		const previous = stack.at(-1);
		const run = runs.get(index);

		function attach(
			region: Regions.Region,
			parent: Regions.BlockRegion | undefined
		): void {
			region.parent = parent ?? enclosing;
			(parent?.regions ?? outer).push(region);

			if (parent?.laterRegions && !joined.has(index)) {
				parent.laterRegions.push(region);
			}
		}

		if (run) {
			const region = createBlock(run, contextAt(index));
			attach(region, previous);
			stack.push(region);

			for (const fragment of run.fragments) {
				owners.set(fragment.index, region);
			}

			if (run.lastIndex === children.length) {
				// All open-ended spans share one endpoint. Recover the runs
				// they joined so directives silence only the HTML they cover.
				region.lastIndex--;
				region.elements = openText;
				region.joinedRegions = [];
				region.laterRegions = [];
				const closed = spans.filter(
					([start, end]) => start >= index && end < children.length
				);

				for (const part of groupBlocks(
					run.fragments,
					closed,
					container,
					protections
				).values()) {
					if (joined.has(part.firstIndex)) {
						continue;
					}

					region.joinedRegions.push(part);

					for (let i = part.firstIndex; i <= part.lastIndex; i++) {
						joined.add(i);
					}
				}
			}
		}

		// If a table cell opens the run, earlier cells stay outside it.
		const firstOpen = openText[0]?.opening.fragment;
		let before = run && firstOpen?.index === index;

		for (const inline of inlineAt.get(index) ?? []) {
			if (inline.node === firstOpen?.block) {
				before = false;
			}

			attach(inline, before ? previous : stack.at(-1));
		}

		for (const nested of nestedAt.get(index) ?? []) {
			const nestedRegions = await findContainerRegions(
				nested,
				stack.at(-1) ?? enclosing,
				contextAt(index),
				document
			);

			for (const region of nestedRegions) {
				attach(region, stack.at(-1));
			}
		}
	}

	for (const element of matching.elements) {
		owners.get(element.opening.fragment.index)!.elements.push(element);
	}

	for (const tag of matching.unpairedClosingTags) {
		owners.get(tag.fragment.index)!.unpairedClosingTags.push(tag);
	}
	return outer;
}

/**
 * Collects all eligible fragments below a container that exceeds the limit.
 */
function collectFragments(container: Regions.Container): Regions.Fragment[] {
	const pending = [container];
	const fragments: Regions.Fragment[] = [];

	for (const current of pending) {
		for (const fragment of current.blocks) {
			fragments.push(fragment);
		}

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
	return fragments;
}

/**
 * Groups each run’s own fragments under its first block. The extra endpoint
 * past the last child distinguishes an open run from a closed one.
 */
function groupBlocks(
	blocks: Regions.Fragment[],
	spans: Span[],
	container: Regions.Container,
	protections: ReadonlyMap<AST.Node, Regions.Protection>
): Map<number, Regions.JoinedRegion> {
	const { children } = container.node;
	const runs = findRuns(spans);
	const fragmentsByStart = Map.groupBy(
		blocks,
		({ index }) => runs.get(index)?.[0] ?? index
	);
	const extended = runs.get(children.length);

	if (extended && !fragmentsByStart.has(extended[0])) {
		fragmentsByStart.set(extended[0], []);
	}

	const groups = new Map<number, Regions.JoinedRegion>();

	for (const [firstIndex, fragments] of fragmentsByStart) {
		const lastIndex = runs.get(firstIndex)?.[1] ?? firstIndex;
		const isProtected = children
			.slice(firstIndex, lastIndex + 1)
			.every((node) => protections.has(node));
		groups.set(firstIndex, {
			firstIndex,
			fragments,
			isProtected,
			lastIndex,
		});
	}
	return groups;
}

/**
 * Groups spans that cross or share an endpoint into runs. Each endpoint belongs
 * to the innermost run that contains it.
 */
export function findRuns(spans: ReadonlyArray<Span>): Map<number, Span> {
	const earliestStart = new Map<number, number>();
	const latestEnd = new Map<number, number>();
	let lastIndex = -1;

	// At a shared endpoint only the outermost bounds matter.
	for (const [start, end] of spans) {
		earliestStart.set(
			end,
			Math.min(earliestStart.get(end) ?? start, start)
		);
		latestEnd.set(start, Math.max(latestEnd.get(start) ?? end, end));
		lastIndex = Math.max(lastIndex, end);
	}

	const open: Span[] = [];
	const pending: number[] = [];
	const runs = new Map<number, Span>();

	for (let index = 0; index <= lastIndex; index++) {
		if (!earliestStart.has(index) && !latestEnd.has(index)) {
			continue;
		}

		// A span ending here crosses every still-open run that began later.
		const earliest = earliestStart.get(index) ?? index;
		let first = index;
		let last = latestEnd.get(index) ?? index;

		while (first > earliest) {
			const [start, end] = open.pop()!;
			first = start;
			last = Math.max(last, end);
		}

		pending.push(index);
		const run: Span = [first, last];

		if (last > index) {
			open.push(run);
		} else {
			while (pending.length > 0 && pending.at(-1)! >= first) {
				runs.set(pending.pop()!, run);
			}
		}
	}
	return runs;
}

/**
 * Checks whether an inline tag leaves raw or preformatted text open.
 */
function leavesInlineTextOpen(element: Regions.Element): boolean {
	return (
		element.end !== 'closing-tag' &&
		element.end !== 'opening-tag' &&
		isPreformattedOrRawTextTag(element.name)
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
): Span[] {
	const spans: Span[] = [];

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
