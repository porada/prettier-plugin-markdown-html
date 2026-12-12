import type { ScanState } from '../scan-raw-html/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import { walkMarkdown } from '../markdown-depth/index.ts';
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

/**
 * Locates raw HTML fragments and their tokens within Markdown containers. Skips
 * footnote definitions and reads setext headings only to find open text spans.
 * Walks the tree without recursion, so its depth can’t exhaust the call stack.
 */
export default function readRawHTML(
	root: AST.RootNode,
	source: string
): Regions.Document {
	const document: Regions.Document = {
		...collectProtections(root),
		fragments: [],
		root: createContainer(root),
		source,
	};

	const states = new Map<
		Regions.Container | Regions.InlineBlock,
		ScanState | undefined
	>();

	for (const {
		container,
		index,
		inline,
		isInReferenceLabel,
		node,
	} of walkHTML(document.root, 'source')) {
		const scope = inline ?? container;
		const fragment: Regions.Fragment = {
			block: inline?.node,
			container,
			index,
			isBlock: !inline,
			isInReferenceLabel,
			node,
			protection: document.protections.get(node),
			source: node.value,
			tokens: [],
		};
		const scanned = scanRawHTML(node.value, states.get(scope));
		states.set(scope, scanned.state);
		fragment.tokens = scanned.tokens.map((token) =>
			Object.assign(token, {
				fragment,
				position: locateFragmentOffset(document, fragment, token.start),
			})
		);

		if (inline) {
			if (inline.fragments.length === 0) {
				container.inlines.push(inline);
			}

			inline.fragments.push(fragment);

			if (inline.isSetext) {
				continue;
			}
		} else {
			recordHTMLBlockText(source, node, listContainerNodes(container));
			container.blocks.push(fragment);
		}

		document.fragments.push(fragment);
	}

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
function collectProtections(root: AST.RootNode) {
	const protections = new Map<AST.Node, Regions.Protection>();
	const ignoredNodes = new Set<AST.Node>();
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
				protections.set(ignored, range);

				if (ignored !== range.nodes[0] && ignored !== child) {
					ignoredNodes.add(ignored);
				}
			}

			rangeStart = undefined;
		}
	}

	for (const { node } of walkMarkdown(root)) {
		const protection = protections.get(node);
		const children = node.children ?? [];

		for (const [index, child] of children.entries()) {
			const previous = children[index - 1];

			// A separate directive can target a range marker. The range still
			// determines which tags cross a protection boundary.
			if (
				protection !== undefined ||
				(previous && getIgnoreCommentKind(previous) === 'next')
			) {
				ignoredNodes.add(child);

				if (!protections.has(child)) {
					protections.set(
						child,
						protection ?? { kind: 'next', nodes: [child] }
					);
				}
			}
		}
	}

	return { ignoredNodes, protections };
}

/**
 * Creates an empty record of a Markdown container.
 */
export function createContainer(
	node: AST.ParentNode,
	kind: Regions.Container['kind'] = 'root',
	parent?: Regions.Container,
	index?: number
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

export type HTMLLocation = {
	container: Regions.Container;
	index: number;
	inline?: Regions.InlineBlock | undefined;
	isInReferenceLabel: boolean;
	node: AST.HTMLNode;
};

/**
 * Visits HTML in source order without recursing through the Markdown tree.
 * Includes footnotes in the trial print to locate tags that moved into them.
 */
export function* walkHTML(
	root: Regions.Container,
	mode: 'source' | 'trial'
): Generator<HTMLLocation> {
	const pending: Array<Omit<HTMLLocation, 'node'> & { node: AST.Node }> = [
		{
			container: root,
			index: 0,
			isInReferenceLabel: false,
			node: root.node,
		},
	];

	while (pending.length > 0) {
		const entry = pending.pop()!;
		const { index, node } = entry;
		let { container, inline } = entry;

		if (node.type === 'html') {
			yield { ...entry, node: node as AST.HTMLNode };
			continue;
		}

		if (node.type === 'footnoteDefinition' && mode === 'source') {
			continue;
		}

		const children = node.children ?? [];

		if (node.type === 'blockquote' || node.type === 'listItem') {
			const nested = createContainer(
				node as AST.ParentNode,
				node.type,
				container,
				index
			);
			container.containers.push(nested);
			container = nested;
			inline = undefined;
		} else if (
			node !== container.node &&
			(INLINE_BLOCK_TYPES.has(node.type) ||
				(!inline && children.some((child) => child.type === 'html')))
		) {
			inline = {
				container,
				fragments: [],
				index,
				isSetext:
					node.type === 'heading' &&
					node.position!.start.line < node.position!.end.line,
				// A direct tag in a trial footnote has no enclosing paragraph.
				node: node.type === 'footnoteDefinition' ? root.node : node,
			};
		}

		const isInReferenceLabel =
			entry.isInReferenceLabel ||
			(node.type === 'linkReference' && !isFullReference(node));

		for (let child = children.length - 1; child >= 0; child--) {
			pending.push({
				container,
				index: node === container.node ? child : index,
				inline,
				isInReferenceLabel,
				node: children[child]!,
			});
		}
	}
}

/**
 * Checks whether a reference link has a separate label after its text.
 */
export function isFullReference(node: AST.Node): boolean {
	return (
		node.type === 'linkReference' &&
		(node as { referenceType?: unknown }).referenceType === 'full'
	);
}

/**
 * Lists the enclosing block quotes and list items from the outside in,
 * including the container itself.
 */
export function listContainerNodes(container: Regions.Container): AST.Node[] {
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
