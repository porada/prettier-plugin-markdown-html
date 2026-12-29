import type { NativeHTMLNode } from '../format-html/index.ts';
import type { Regions } from '../types/index.ts';
import { parseNativeHTML, visitHTML } from '../format-html/index.ts';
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

type Span = [start: number, end: number];

type Matching = {
	elements: Regions.Element[];
	// Each entry gives the index of a block among its container’s children and
	// all elements still open after it, including inherited ancestors.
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
	const result: Regions.DocumentRegions = {
		containerAncestors: new Map(),
		document,
		regions: [],
	};
	result.regions = await findContainerRegions(document.root, [], result);
	return result;
}

/**
 * Yields regions in document order. For notices, `skipRejected` omits
 * descendants of rejected regions.
 */
export function* walkRegions(
	roots: ReadonlyArray<Regions.Region>,
	skipRejected = false
): Generator<Regions.Region> {
	const pending = roots.toReversed();

	while (pending.length > 0) {
		const region = pending.pop()!;
		yield region;

		if (skipRejected && region.problem) {
			continue;
		}

		for (let index = region.regions.length - 1; index >= 0; index--) {
			pending.push(region.regions[index]!);
		}
	}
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
	ancestors: ReadonlyArray<Regions.Element>
): Promise<Matching> {
	const elements: Regions.Element[] = [];
	const openElementsAfter: Matching['openElementsAfter'] = [];
	const unpairedClosingTags: Regions.ClosingTag[] = [];
	// Track elements that can still pair with a later closing tag.
	const unpairedElements: Regions.Element[] = [];
	// Keep the elements around the current position in outermost-first order.
	let openElements: Regions.Element[] = [];
	// A closing tag for a self-closing element can close a different element in
	// Prettier’s parse. Record its position in the current block.
	const selfClosedTagOffsets = new Set<number>();
	let overflow: Regions.Element | undefined;

	for (const fragment of fragments) {
		const firstElement = elements.length;
		selfClosedTagOffsets.clear();

		for (const token of fragment.tokens) {
			if (token.kind === 'opening-tag') {
				const element: Regions.Element = {
					end: isVoidTag(token.name) ? 'opening-tag' : 'unclosed',
					endTag: undefined,
					name: token.name,
					opening: token,
					parent: openElements.at(-1) ?? ancestors.at(-1),
				};
				elements.push(element);

				if (element.end === 'unclosed') {
					unpairedElements.push(element);
					openElements.push(element);
				}
			} else if (token.kind === 'closing-tag') {
				// Skip elements closed in their own block by an outer tag.
				const index = unpairedElements.findLastIndex(
					(candidate) =>
						candidate.name === token.name &&
						!(
							candidate.opening.fragment.isBlock &&
							candidate.endTag?.fragment ===
								candidate.opening.fragment
						)
				);

				if (index === -1) {
					unpairedClosingTags.push(token);
					continue;
				}

				const element = unpairedElements.splice(index, 1)[0]!;

				if (element.opening.isSelfClosing) {
					selfClosedTagOffsets.add(token.start);
				}

				const openIndex = openElements.indexOf(element);

				// The inner elements end here. Those of the same HTML block
				// close with the element, as in Prettier’s parse, so a later
				// closing tag pairs with an element around them. Other inner
				// elements can still pair later.
				if (openIndex !== -1) {
					for (const inner of openElements.splice(openIndex)) {
						inner.end = 'enclosing';
						inner.endTag = token;
					}
				}

				element.end = 'closing-tag';
				element.endTag = token;
			}
		}

		if (!fragment.isBlock) {
			continue;
		}

		// A block that ends inside an opaque construct has no complete reading.
		if (
			fragment.tokens.at(-1)?.end !== undefined &&
			unpairedElements.at(-1)?.opening.fragment === fragment
		) {
			await closeImplicitElements(
				fragment,
				openElementsAfter.at(-1)?.elements ?? ancestors,
				elements.slice(firstElement),
				selfClosedTagOffsets,
				unpairedElements
			);
			openElements = openElements.filter(({ end }) => end !== 'implicit');
		}

		// Stop before later blocks copy the growing stack again.
		const after = [...ancestors, ...openElements];
		overflow = after[MAX_OPEN_ELEMENTS];

		if (overflow) {
			break;
		}

		openElementsAfter.push({ elements: after, index: fragment.index });
	}

	return { elements, openElementsAfter, overflow, unpairedClosingTags };
}

/**
 * Marks elements that the HTML parser closes implicitly in the block where they
 * open. If parsing fails, only explicit tag matches count.
 */
async function closeImplicitElements(
	fragment: Regions.Fragment,
	context: ReadonlyArray<Regions.Element>,
	elements: ReadonlyArray<Regions.Element>,
	selfClosedTagOffsets: ReadonlySet<number>,
	unpaired: Regions.Element[]
): Promise<void> {
	const elementsByOffset = new Map<number, Regions.Element>();
	let html = '';

	for (const element of context) {
		elementsByOffset.set(html.length, element);
		html += `<${element.opening.sourceName}>`;
	}

	// The block’s HTML follows the context tags.
	const blockOffset = html.length;

	for (const element of elements) {
		elementsByOffset.set(blockOffset + element.opening.start, element);
	}

	html += fragment.source;

	const markerOffset = html.length;
	let root: NativeHTMLNode;

	try {
		root = await parseNativeHTML(`${html}${BLOCK_END_MARKER}`);
	} catch {
		return;
	}

	// Keep the marker’s ancestors open, along with any element the parser
	// closed with a self-closing descendant’s end tag.
	const stillOpen = new Set<Regions.Element>();
	let foundMarker = false;
	// Use the nearest enclosing element with a source tag as the parent.
	visitHTML<{ parent?: Regions.Element }>(root, {}, (child, context) => {
		if (child.kind !== 'element') {
			return;
		}

		const start = child.sourceSpan.start.offset;

		if (start === markerOffset) {
			foundMarker = true;

			for (
				let current = context.parent;
				current?.opening.fragment === fragment;
				current = current.parent
			) {
				stillOpen.add(current);
			}
			return;
		}

		const element = elementsByOffset.get(start);

		// Keep the nearest known parent if a parser node has no source tag.
		/* v8 ignore next 3 -- @preserve */
		if (!element) {
			return context;
		}

		if (element.opening.fragment === fragment) {
			element.parent = context.parent;

			if (
				child.endSourceSpan &&
				selfClosedTagOffsets.has(
					child.endSourceSpan.start.offset - blockOffset
				)
			) {
				// The written closing tag belongs to a self-closing descendant.
				stillOpen.add(element);
			}
		}
		return { parent: element };
	});

	// Blocks that end inside a tag or another opaque construct go unread, so
	// the marker follows complete content.
	/* v8 ignore next 3 -- @preserve */
	if (!foundMarker) {
		return;
	}

	fragment.checkedImplicitClosures = true;

	// Only the last entries can belong to this block. Elements from earlier
	// blocks still need closing tags. A self-closing slash on a non-void
	// element causes rejection but doesn’t prevent a later match.
	for (let index = unpaired.length - 1; index >= 0; index--) {
		const element = unpaired[index]!;

		if (element.opening.fragment !== fragment) {
			break;
		}

		if (!element.opening.isSelfClosing && !stillOpen.has(element)) {
			element.end = 'implicit';
			element.endTag = undefined;
			unpaired.splice(index, 1);
		}
	}
}

function assignFragments<T extends Regions.Region>(region: T): T {
	for (const fragment of region.fragments) {
		fragment.region = region;
	}
	return region;
}

/**
 * Finds regions in this container and its nested containers. The supplied
 * ancestors are raw elements open around the container. Returns the regions
 * that belong to no region within this container.
 */
async function findContainerRegions(
	container: Regions.Container,
	ancestors: ReadonlyArray<Regions.Element>,
	result: Regions.DocumentRegions
): Promise<Regions.Region[]> {
	const {
		blocks,
		node: { children },
	} = container;

	const {
		containerAncestors,
		document: { protections },
	} = result;

	if (blocks.length > 0) {
		containerAncestors.set(
			container.node,
			ancestors.map(({ name }) => name)
		);
	}

	const matching = await matchRawTags(blocks, ancestors);
	const contextAt = (index: number) =>
		matching.openElementsAfter.findLast(
			(snapshot) => snapshot.index < index
		)?.elements ?? ancestors;

	function createBlock(run: Regions.JoinedRegion): Regions.BlockRegion {
		return assignFragments({
			ancestors: contextAt(run.firstIndex),
			...run,
			isRejected: false,
			container,
			elements: [],
			kind: 'block',
			parent: undefined,
			position:
				children[run.firstIndex]!.position?.start ?? UNKNOWN_POINT,
			regions: [],
			unpairedClosingTags: [],
		});
	}

	if (matching.overflow) {
		const pending = [container];
		const parts: Regions.Fragment[][] = [];

		for (const current of pending) {
			parts.push(current.blocks);

			for (const inline of current.inlines) {
				if (!inline.isSetext) {
					parts.push(inline.fragments);
				}
			}

			for (const nested of current.containers) {
				pending.push(nested);
			}
		}

		const fragments = parts.flat();
		const isProtected = fragments.every(
			({ node, protection }) =>
				protection !== undefined ||
				getIgnoreCommentKind(node) !== undefined
		);
		const region = createBlock({
			firstIndex: 0,
			fragments,
			isProtected,
			lastIndex: children.length - 1,
		});
		region.overflow = matching.overflow;
		return [region];
	}

	const { spans, unclosed } = findSpans(container, matching);
	const inlines: Regions.InlineRegion[] = [];
	const openText: Regions.Element[] = [];

	for (const { fragments, index, isSetext, node } of container.inlines) {
		const context = contextAt(index);
		const { elements, unpairedClosingTags } = await matchRawTags(
			fragments,
			context
		);

		// Even in a setext heading, an open preformatted or raw text element
		// forces the rest of the container to fall back.
		for (const element of elements) {
			if (
				element.end !== 'closing-tag' &&
				element.end !== 'opening-tag' &&
				isPreformattedOrRawTextTag(element.name)
			) {
				openText.push(element);
				unclosed.add(index);
			}
		}

		if (!isSetext) {
			inlines.push(
				assignFragments({
					ancestors: context,
					container,
					elements,
					fragments,
					index,
					isProtected: protections.has(node),
					isRejected: false,
					kind: 'inline',
					node,
					parent: undefined,
					position: node.position?.start ?? UNKNOWN_POINT,
					regions: [],
					unpairedClosingTags,
				})
			);
		}
	}

	const bounds = findRuns(spans);
	const startOf = ({ index }: Regions.Fragment) =>
		bounds.get(index)?.[0] ?? index;
	const groups = Map.groupBy(blocks, startOf);

	// An unclosed element or opaque construct extends every enclosing run to
	// the end of the container. Ignore directives use the original bounds.
	let extendedStart = children.length;
	const joined: Regions.JoinedRegion[] = [];
	let coveredUntil = -1;

	if (unclosed.size > 0) {
		for (let index = children.length - 1; index >= 0; index--) {
			if (
				unclosed.has(index) ||
				(bounds.get(index)?.[1] ?? index) >= extendedStart
			) {
				extendedStart = index;
				unclosed.add(index);
			}
		}
	}

	function blockRun(
		firstIndex: number,
		fragments: Regions.Fragment[],
		lastIndex = bounds.get(firstIndex)?.[1] ?? firstIndex
	): Regions.JoinedRegion {
		const isProtected = children
			.slice(firstIndex, lastIndex + 1)
			.every((node) => protections.has(node));

		return { firstIndex, fragments, isProtected, lastIndex };
	}

	const inlineAt = Map.groupBy(inlines, (inline) => inline.index);
	const nestedAt = Map.groupBy(
		container.containers,
		(nested) => nested.index
	);

	const firstOpen = openText[0]?.opening.fragment;
	const outer: Regions.Region[] = [];
	const stack: Regions.BlockRegion[] = [];

	function attach(
		region: Regions.Region,
		parent: Regions.BlockRegion | undefined,
		index: number
	): void {
		region.parent = parent;
		(parent?.regions ?? outer).push(region);

		if (parent?.laterRegions && index > coveredUntil) {
			parent.laterRegions.push(region);
		}
	}

	// A block belongs to the innermost run open at its index. Runs can nest
	// thousands deep, so only Markdown containers use recursion.
	for (const index of children.keys()) {
		while (stack.length > 0 && stack.at(-1)!.lastIndex < index) {
			stack.pop();
		}

		const previous = stack.at(-1);
		const fragments = groups.get(index);
		const extended = index === extendedStart;
		let block: Regions.BlockRegion | undefined;

		if (extended) {
			const affected = blocks.filter((block) =>
				unclosed.has(startOf(block))
			);
			block = createBlock(blockRun(index, affected, children.length - 1));
			block.elements = openText;
			block.joinedRegions = joined;
			block.laterRegions = [];
		}

		// Preserve the original outermost runs for notice suppression.
		if (fragments && !unclosed.has(index)) {
			block = createBlock(blockRun(index, fragments));
		} else if (fragments && index > coveredUntil) {
			const run = blockRun(index, fragments);
			joined.push(run);
			coveredUntil = run.lastIndex;
		}

		if (block) {
			attach(block, previous, index);
			stack.push(block);
		}

		// If a table cell opens the run, earlier cells stay outside it.
		let before = extended && firstOpen?.index === index;

		for (const inline of inlineAt.get(index) ?? []) {
			if (inline.node === firstOpen?.block) {
				before = false;
			}

			attach(inline, before ? previous : stack.at(-1), index);
		}

		for (const nested of nestedAt.get(index) ?? []) {
			const nestedRegions = await findContainerRegions(
				nested,
				contextAt(index),
				result
			);

			for (const region of nestedRegions) {
				attach(region, stack.at(-1), index);
			}
		}
	}

	for (const element of matching.elements) {
		element.opening.fragment.region!.elements.push(element);
	}

	for (const tag of matching.unpairedClosingTags) {
		tag.fragment.region!.unpairedClosingTags.push(tag);
	}
	return outer;
}

/**
 * Groups spans that cross or share an endpoint into runs. Each endpoint belongs
 * to the innermost run that contains it.
 */
export function findRuns(spans: ReadonlyArray<Span>): Map<number, Span> {
	// Endpoints are indices among the container’s children. At a shared
	// endpoint, only the outermost bounds matter.
	const earliestStart: number[] = [];
	const latestEnd: number[] = [];

	for (const [start, end] of spans) {
		earliestStart[end] = Math.min(earliestStart[end] ?? start, start);
		latestEnd[start] = Math.max(latestEnd[start] ?? end, end);
	}

	const open: Span[] = [];
	const pending: number[] = [];
	const runs = new Map<number, Span>();

	for (let index = 0; index < earliestStart.length; index++) {
		const earliest = earliestStart[index];
		const latest = latestEnd[index];

		if (earliest === undefined && latest === undefined) {
			continue;
		}

		// A span ending here crosses every still-open run that began later.
		let first = index;
		let last = latest ?? index;

		while (first > (earliest ?? index)) {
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
 * Finds elements that span multiple children. Tracks each unclosed element’s
 * start and every block an unfinished opaque construct reaches.
 */
function findSpans(container: Regions.Container, matching: Matching) {
	const spans: Span[] = [];
	const unclosed = new Set<number>();

	for (const element of matching.elements) {
		const start = element.opening.fragment.index;
		const end = findEndFragment(element)?.index;

		if (end === undefined) {
			unclosed.add(start);
		} else if (start !== end) {
			spans.push([start, end]);
		}
	}

	// Raw text that continues past its fragment belongs to its element.
	for (const fragment of container.blocks) {
		if (
			fragment.tokens.some(
				(token) =>
					token.kind === 'opaque' &&
					token.end === undefined &&
					token.construct !== 'raw-text'
			)
		) {
			unclosed.add(fragment.index);
		}
	}

	return { spans, unclosed };
}
