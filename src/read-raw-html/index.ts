import type { ScanState } from '../scan-raw-html/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import { getIgnoreCommentKind } from '../markdown-ignore/index.ts';
import scanRawHTML from '../scan-raw-html/index.ts';
import { recordHTMLBlockText } from '../slice-markdown-source/index.ts';

// Inline HTML forms a single region within each of these block types.
const INLINE_BLOCK_TYPES: ReadonlySet<string | undefined> = new Set([
	'heading',
	'paragraph',
	'tableCell',
]);

// Cache line start offsets for the Markdown source and fragment HTML.
const lineStarts = new WeakMap<Regions.Document | Regions.Fragment, number[]>();

type ReadState = {
	document: Regions.Document;
	protections: Map<AST.Node, Regions.Protection>;
};

/**
 * Locates raw HTML fragments and their tokens within Markdown containers. Skips
 * footnote definitions and reads setext headings only to find open text spans.
 * Walks the tree without recursion, so its depth can’t exhaust the call stack.
 */
export default function readRawHTML(
	root: AST.RootNode,
	source: string
): Regions.Document {
	const protections = new Map<AST.Node, Regions.Protection>();
	const document: Regions.Document = {
		fragments: [],
		protections,
		root: createContainer(root, 'root', undefined, undefined),
		source,
	};

	collectProtections(root, protections);
	readContainers(document.root, { document, protections });

	return document;
}

/**
 * Converts an offset in a fragment’s HTML to a point in the original Markdown.
 * Block quote and list item prefixes are missing from the HTML of later lines,
 * so those lines are matched from their ends.
 */
export function locateFragmentOffset(
	document: Regions.Document,
	fragment: Regions.Fragment,
	offset: number
): AST.Point {
	const { node, source } = fragment;
	const start = node.position?.start.offset;

	// A syntax tree from another plugin can omit positions, which then all
	// count as the start of the document.
	if (start === undefined) {
		return { column: 1, line: 1, offset: 0 };
	}

	const valueStarts = getLineStarts(fragment, source);
	const valueLine = findLine(valueStarts, offset);
	const starts = getLineStarts(document, document.source);
	const lineIndex = findLine(starts, start) + valueLine;
	const isLastLine = valueLine === valueStarts.length - 1;
	const remaining =
		(isLastLine ? source.length : valueStarts[valueLine + 1]! - 1) - offset;
	const sourceLineEnd = isLastLine
		? node.position!.end.offset!
		: starts[lineIndex + 1]! - 1;

	// A tab before the first line’s HTML can leave spaces in the value that the
	// source lacks after the node’s start, so that line also matches from its
	// end once its value outgrows the source.
	if (valueLine === 0) {
		return locateOffset(
			document,
			sourceLineEnd - start < remaining + offset
				? Math.max(start, sourceLineEnd - remaining)
				: start + offset
		);
	}

	return locateOffset(
		document,
		Math.max(starts[lineIndex]!, sourceLineEnd - remaining)
	);
}

/**
 * Converts an offset in the original Markdown to a point.
 */
export function locateOffset(
	document: Regions.Document,
	offset: number
): AST.Point {
	const starts = getLineStarts(document, document.source);
	const line = findLine(starts, offset);

	return { column: offset - starts[line]! + 1, line: line + 1, offset };
}

/**
 * Returns the start offset of each line of a document’s source or a fragment’s
 * HTML, reading the text once.
 */
function getLineStarts(
	key: Regions.Document | Regions.Fragment,
	text: string
): number[] {
	let starts = lineStarts.get(key);

	if (!starts) {
		starts = [0];

		for (
			let index = text.indexOf('\n');
			index !== -1;
			index = text.indexOf('\n', index + 1)
		) {
			starts.push(index + 1);
		}

		lineStarts.set(key, starts);
	}

	return starts;
}

/**
 * Finds the index of the line that contains an offset.
 */
function findLine(starts: ReadonlyArray<number>, offset: number): number {
	let low = 0;
	let high = starts.length - 1;

	while (low < high) {
		const middle = Math.ceil((low + high) / 2);

		if (starts[middle]! <= offset) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}

	return low;
}

/**
 * Records the outermost Markdown ignore directive or range protecting each
 * node. Only closed ranges at the document root count.
 */
function collectProtections(
	root: AST.RootNode,
	protections: Map<AST.Node, Regions.Protection>
): void {
	const ranges = new Map<AST.Node, Regions.Protection>();
	let rangeStart: number | undefined;

	for (const [index, child] of root.children.entries()) {
		const kind = getIgnoreCommentKind(child);

		if (rangeStart === undefined && kind === 'start') {
			rangeStart = index;
		} else if (rangeStart !== undefined && kind === 'end') {
			const range: Regions.Protection = {
				kind: 'range',
				nodes: root.children.slice(rangeStart, index + 1),
			};

			for (const ignored of range.nodes) {
				ranges.set(ignored, range);
			}

			rangeStart = undefined;
		}
	}

	const pending: Array<{
		node: AST.Node;
		protection: Regions.Protection | undefined;
	}> = [{ node: root, protection: undefined }];

	while (pending.length > 0) {
		const { node, protection } = pending.pop()!;
		const children = node.children ?? [];

		for (const [index, child] of children.entries()) {
			const previous = children[index - 1];
			const childProtection =
				protection ??
				ranges.get(child) ??
				(previous && getIgnoreCommentKind(previous) === 'next'
					? { kind: 'next', nodes: [child] }
					: undefined);

			if (childProtection) {
				protections.set(child, childProtection);
			}

			pending.push({ node: child, protection: childProtection });
		}
	}
}

/**
 * Creates an empty record of a Markdown container.
 */
function createContainer(
	node: AST.ParentNode,
	kind: Regions.Container['kind'],
	parent: Regions.Container | undefined,
	index: number | undefined
): Regions.Container {
	return {
		blocks: [],
		containers: [],
		index,
		inlines: [],
		kind,
		node,
		parent,
	};
}

/**
 * Records nested containers and reads block and inline HTML in source order.
 */
function readContainers(root: Regions.Container, state: ReadState): void {
	// Resume each container’s HTML scan where its previous block left off.
	const scanStates = new Map<Regions.Container, ScanState | undefined>();
	// Keep the containing block’s index when descending through its children.
	const pending: Array<{
		container: Regions.Container;
		index: number;
		node: AST.Node;
	}> = [];

	const addChildren = (
		node: AST.Node,
		container: Regions.Container,
		index?: number
	): void => {
		const children = node.children ?? [];

		for (
			let childIndex = children.length - 1;
			childIndex >= 0;
			childIndex--
		) {
			pending.push({
				container,
				index: index ?? childIndex,
				node: children[childIndex]!,
			});
		}
	};

	addChildren(root.node, root);

	while (pending.length > 0) {
		const { container, index, node } = pending.pop()!;

		// Only a container holds HTML blocks, since other blocks with HTML
		// children form inline regions.
		if (node.type === 'html') {
			const fragment = readFragment(
				node as AST.HTMLNode,
				container,
				index,
				undefined,
				false,
				scanStates.get(container),
				state
			);
			scanStates.set(container, fragment.state);
			container.blocks.push(fragment.fragment);
			state.document.fragments.push(fragment.fragment);
		} else if (node.type === 'blockquote' || node.type === 'listItem') {
			const nested = createContainer(
				node as AST.ParentNode,
				node.type,
				container,
				index
			);
			container.containers.push(nested);
			addChildren(node, nested);
		} else if (node.type !== 'footnoteDefinition') {
			// Read HTML in unfamiliar blocks as inline content.
			if (
				INLINE_BLOCK_TYPES.has(node.type) ||
				node.children?.some(({ type }) => type === 'html')
			) {
				readInlineBlock(node, container, index, state);
			} else {
				addChildren(node, container, index);
			}
		}
	}
}

/**
 * Reads inline HTML from a paragraph, heading, table cell, or another block
 * with HTML children.
 */
function readInlineBlock(
	node: AST.Node,
	container: Regions.Container,
	index: number,
	state: ReadState
): void {
	const inline: Regions.InlineBlock = {
		container,
		fragments: [],
		index,
		isSetext:
			node.type === 'heading' &&
			node.position!.start.line < node.position!.end.line,
		node,
	};
	let scanState: ScanState | undefined;

	for (const { isInReferenceLabel, node: html } of findHTMLNodes(node)) {
		const fragment = readFragment(
			html,
			container,
			index,
			node,
			isInReferenceLabel,
			scanState,
			state
		);
		scanState = fragment.state;
		inline.fragments.push(fragment.fragment);

		if (!inline.isSetext) {
			state.document.fragments.push(fragment.fragment);
		}
	}

	if (inline.fragments.length > 0) {
		container.inlines.push(inline);
	}
}

/**
 * Lists the HTML nodes inside a block, in source order, noting those inside the
 * label of a shortcut or collapsed reference link.
 */
function findHTMLNodes(
	block: AST.Node
): Array<{ isInReferenceLabel: boolean; node: AST.HTMLNode }> {
	const nodes: Array<{ isInReferenceLabel: boolean; node: AST.HTMLNode }> =
		[];
	// Blocks with inline content have children. Visit them in source order.
	const pending = block.children!.toReversed().map((node) => ({
		isInReferenceLabel: false,
		node,
	}));

	while (pending.length > 0) {
		const { isInReferenceLabel, node } = pending.pop()!;

		if (node.type === 'html') {
			nodes.push({ isInReferenceLabel, node: node as AST.HTMLNode });
			continue;
		}

		const children = node.children ?? [];
		const isLabel =
			isInReferenceLabel || isShortcutOrCollapsedReference(node);

		for (let index = children.length - 1; index >= 0; index--) {
			pending.push({
				isInReferenceLabel: isLabel,
				node: children[index]!,
			});
		}
	}

	return nodes;
}

/**
 * Recognizes a reference link whose text also identifies its definition.
 */
function isShortcutOrCollapsedReference(node: AST.Node): boolean {
	return (
		node.type === 'linkReference' &&
		(node as { referenceType?: unknown }).referenceType !== 'full'
	);
}

/**
 * Lists the enclosing block quotes and list items from the outside in,
 * including the container itself.
 */
function listContainerNodes(container: Regions.Container): AST.Node[] {
	const nodes: AST.Node[] = [];

	for (
		let current: Regions.Container | undefined = container;
		current && current.kind !== 'root';
		current = current.parent
	) {
		nodes.unshift(current.node);
	}

	return nodes;
}

/**
 * Reads one fragment and its tokens, continuing any raw text or opaque
 * construct that an earlier fragment left unfinished.
 */
function readFragment(
	node: AST.HTMLNode,
	container: Regions.Container,
	index: number,
	block: AST.Node | undefined,
	isInReferenceLabel: boolean,
	scanState: ScanState | undefined,
	state: ReadState
): { fragment: Regions.Fragment; state: ScanState | undefined } {
	const fragment: Regions.Fragment = {
		block,
		container,
		index,
		isBlock: block === undefined,
		isInReferenceLabel,
		node,
		protection: state.protections.get(node),
		source: node.value,
		tokens: [],
	};
	const scanned = scanRawHTML(fragment.source, scanState);

	if (fragment.isBlock) {
		recordHTMLBlockText(
			state.document.source,
			node,
			listContainerNodes(container)
		);
	}

	fragment.tokens = scanned.tokens.map((token) => ({
		...token,
		fragment,
		position: locateFragmentOffset(state.document, fragment, token.start),
	}));

	return { fragment, state: scanned.state };
}
