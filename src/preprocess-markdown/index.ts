import type { ParserOptions } from 'prettier';
import type { TrialPrinter } from '../check-printed-regions/index.ts';
import type {
	LayoutRejection,
	RegionDecisions,
} from '../decide-regions/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import checkPrintedRegions from '../check-printed-regions/index.ts';
import decideRegions, {
	describeLayoutFailure,
	findFragmentRegion,
	isRejected,
	listContainerAncestors,
	listNotices,
	listRegions,
	listRejectedNodes,
} from '../decide-regions/index.ts';
import indexParents from '../index-parents/index.ts';
import layOutHTMLBlocks from '../lay-out-html-blocks/index.ts';
import layOutInlineHTML from '../lay-out-inline-html/index.ts';
import { getIgnoreCommentKind } from '../markdown-ignore/index.ts';
import removeHTMLNode from '../remove-html-node/index.ts';
import { getLayoutNode } from '../report-error/index.ts';
import reportNotices from '../report-notices/index.ts';

type ScopeLayout = Pick<
	AST.BlockScope,
	| 'ancestors'
	| 'endsOpenBlocks'
	| 'isListItem'
	| 'isPrintedTight'
	| 'prefixWidth'
>;

type ScopeState = {
	// Only HTML blocks in accepted regions belong to this set.
	blockFragments: Set<AST.HTMLNode>;
	decisions: RegionDecisions;
	formattedNodes: WeakSet<AST.Node>;
	ignoredNodes: Set<AST.Node>;
	options: ParserOptions;
};

// A snapshot holds the node’s own properties so a failed layout can be undone.
type NodeSnapshot = {
	node: AST.Node;
	properties: Record<string, unknown>;
};

// Prettier prints no list item number above this one.
const MAX_LIST_NUMBER = 999_999_999;

// Trial and final prints share the HTML nodes formatted in each prepared tree.
export const formattedHTMLNodesByRoot = new WeakMap<
	AST.Node,
	WeakSet<AST.Node>
>();

// Record the marker width when Prettier omits list indentation and reindenting
// the whole item would rewrap rejected content.
export const listItemHTMLIndentation = new WeakMap<AST.Node, number>();

/**
 * Identifies regions to reject before retrying Markdown layout.
 */
class RegionLayoutError extends Error {
	readonly rejections: ReadonlyArray<{
		problem: LayoutRejection;
		region: Regions.Region;
	}>;

	constructor(cause: unknown, rejections: RegionLayoutError['rejections']) {
		super(
			'Formatting would change how Prettier reads the Markdown around this HTML.',
			{ cause }
		);
		this.name = 'RegionLayoutError';
		this.rejections = rejections;
	}
}

/**
 * Formats raw HTML region by region and reports rejected regions as notices.
 * The optional printer checks whether each fragment keeps its source role.
 */
export default async function preprocessMarkdown(
	root: AST.Node,
	options: ParserOptions,
	print?: TrialPrinter
): Promise<AST.Node> {
	if (!isRootNode(root)) {
		return root;
	}

	const decisions = await decideRegions(root, options);
	const formattedNodes = new WeakSet<AST.Node>();
	const ignoredNodes = collectIgnoredNodes(root);
	const snapshots = snapshotNodes(root);
	formattedHTMLNodesByRoot.set(root, formattedNodes);

	// Each failed attempt rejects at least one more region.
	for (;;) {
		try {
			await layOutDocument(root, {
				decisions,
				formattedNodes,
				ignoredNodes,
				options,
			});

			// Without fragments, no role can change.
			const changes =
				print && decisions.documentRegions.document.fragments.length > 0
					? await checkPrintedRegions(root, decisions, options, print)
					: [];

			if (changes.length > 0) {
				throw new RegionLayoutError(undefined, changes);
			}

			break;
		} catch (error: unknown) {
			const { problems } = decisions;

			// Only failures tied to a region can be handled by retrying layout.
			if (!(error instanceof RegionLayoutError)) {
				throw error;
			}

			restoreNodes(snapshots, formattedNodes);

			// Reject the remaining regions if a retry would fail the same way.
			const isRepeated = error.rejections.every(({ region }) =>
				problems.has(region)
			);
			const rejections = isRepeated
				? listRegions(decisions)
						.filter((region) => !problems.has(region))
						.map((region) => ({
							region,
							problem: {
								...error.rejections[0]!.problem,
								position: region.position,
							},
						}))
				: error.rejections;

			if (rejections.length === 0) {
				break;
			}

			for (const { problem, region } of rejections) {
				problems.set(region, problem);
			}
		}
	}

	// Printing needs the formatted nodes only when HTML was formatted.
	if (
		!decisions.documentRegions.document.fragments.some(({ node }) =>
			formattedNodes.has(node)
		)
	) {
		formattedHTMLNodesByRoot.delete(root);
	}

	reportNotices(listNotices(decisions), options);

	return root;
}

/**
 * Formats the raw HTML of the regions that aren’t rejected.
 */
async function layOutDocument(
	root: AST.RootNode,
	{
		decisions,
		formattedNodes,
		ignoredNodes,
		options,
	}: Pick<
		ScopeState,
		'decisions' | 'formattedNodes' | 'ignoredNodes' | 'options'
	>
): Promise<void> {
	const rejectedNodes = listRejectedNodes(decisions);

	applyClosingTagCorrections(root, decisions, rejectedNodes);

	const accepted = decisions.documentRegions.document.fragments.filter(
		({ node }) =>
			!rejectedNodes.has(node) && !decisions.removedNodes.has(node)
	);
	const state: ScopeState = {
		blockFragments: new Set(
			accepted.filter(({ isBlock }) => isBlock).map(({ node }) => node)
		),
		decisions,
		formattedNodes,
		ignoredNodes,
		options,
	};

	await formatScopes(
		root,
		{
			ancestors: [],
			endsOpenBlocks: true,
			isListItem: false,
			isPrintedTight: false,
			prefixWidth: 0,
		},
		state
	);
	alignListItemHTML(root, { formattedNodes, options, rejectedNodes });

	const parents = indexParents(root);

	for (const region of listRegions(decisions)) {
		if (region.kind !== 'inline' || isRejected(decisions, region)) {
			continue;
		}

		// Leave HTML in shortcut and collapsed reference labels to Prettier so
		// each label still matches its definition.
		const fragments = region.fragments
			.filter(
				({ isInReferenceLabel, node }) =>
					!isInReferenceLabel &&
					!ignoredNodes.has(node) &&
					!decisions.removedNodes.has(node)
			)
			.map((fragment) => toInlineFragment(fragment, parents));
		const { container, node } = region;
		const layout =
			node.type === 'paragraph' && parents.get(node) === container.node
				? { container: container.node, paragraph: node }
				: undefined;

		try {
			await layOutInlineHTML(fragments, layout, options, formattedNodes);
		} catch (error: unknown) {
			throw createLayoutError(error, container.node, decisions, region);
		}
	}
}

/**
 * Corrects closing tags in accepted regions and removes emptied inline nodes.
 */
function applyClosingTagCorrections(
	root: AST.RootNode,
	decisions: RegionDecisions,
	rejectedNodes: ReadonlySet<AST.Node>
): void {
	const { closingTags } = decisions.documentRegions.corrections;
	const parents = indexParents(root);

	decisions.removedNodes.clear();

	for (const fragment of decisions.documentRegions.document.fragments) {
		const { node } = fragment;
		const tags = fragment.tokens.filter(
			(token): token is Regions.ClosingTag =>
				token.kind === 'closing-tag' && closingTags?.has(token) === true
		);

		if (tags.length === 0 || rejectedNodes.has(node)) {
			continue;
		}

		const value = replaceClosingTags(fragment.source, tags, closingTags!);

		if (value.trim() !== '') {
			node.value = value;
			continue;
		}

		removeHTMLNode(node, parents.get(node)!);
		decisions.removedNodes.add(node);
	}
}

/**
 * Replaces corrected closing tags in a fragment’s HTML.
 */
function replaceClosingTags(
	value: string,
	tags: ReadonlyArray<Regions.ClosingTag>,
	closingTags: ReadonlyMap<Regions.ClosingTag, string>
): string {
	let corrected = '';
	let offset = 0;

	for (const tag of tags) {
		corrected += value.slice(offset, tag.start) + closingTags.get(tag)!;
		offset = tag.end;
	}

	return corrected + value.slice(offset);
}

/**
 * Formats HTML blocks together within each Markdown container.
 */
async function formatScopes(
	container: AST.ParentNode,
	layout: ScopeLayout,
	state: ScopeState,
	nestingIndentation = 0
): Promise<void> {
	const { blockFragments, formattedNodes, ignoredNodes, options } = state;

	for (const [index, child] of container.children.entries()) {
		if (!isParentNode(child)) {
			continue;
		}

		if (child.type === 'blockquote') {
			await formatScopes(
				child,
				{
					ancestors: listContainerAncestors(state.decisions, child),
					endsOpenBlocks: layout.endsOpenBlocks,
					isListItem: false,
					isPrintedTight: false,
					prefixWidth:
						layout.prefixWidth +
						(index > 0 ? nestingIndentation : 0) +
						2,
				},
				state
			);
		} else if (child.type === 'list') {
			await formatListScopes(
				child,
				layout.prefixWidth + nestingIndentation,
				state
			);
		}
	}

	const hasFragments = container.children.some(
		(child) =>
			child.type === 'html' && blockFragments.has(child as AST.HTMLNode)
	);

	if (!hasFragments) {
		return;
	}

	// If a list item starts with a nested list, indent the HTML blocks that
	// follow to match the nested list.
	const blockLayout =
		layout.isListItem && container.children[0]?.type === 'list'
			? {
					...layout,
					prefixWidth: layout.prefixWidth + nestingIndentation,
				}
			: layout;

	try {
		container.children = await layOutHTMLBlocks(
			{
				...blockLayout,
				blockFragments,
				children: container.children,
				formattedNodes,
				ignoredNodes,
			},
			options
		);
	} catch (error: unknown) {
		throw createLayoutError(error, container, state.decisions);
	}
}

/**
 * Builds a layout error for the known node’s region. Without a specific node,
 * the error covers accepted regions in the container and its descendants.
 */
function createLayoutError(
	error: unknown,
	scope: AST.Node,
	decisions: RegionDecisions,
	inlineRegion?: Regions.InlineRegion
): RegionLayoutError {
	const node = getLayoutNode(error);

	if (node) {
		const fragment = decisions.documentRegions.document.fragments.find(
			(candidate) => candidate.node === node
		)!;
		const region = findFragmentRegion(decisions, fragment);
		const position = node.position?.start ?? region.position;
		return new RegionLayoutError(error, [
			{ region, problem: describeLayoutFailure(error, position) },
		]);
	}

	const regions = new Set(
		listRegions(decisions).filter(
			(region) =>
				isWithin(region, scope) && !isRejected(decisions, region)
		)
	);

	// An outer region’s rejection already applies to the regions it encloses.
	return new RegionLayoutError(
		error,
		[...regions]
			.filter(({ parent }) => !parent || !regions.has(parent))
			.map((region) => ({
				region,
				problem: describeLayoutFailure(
					error,
					region.position,
					region === inlineRegion
				),
			}))
	);
}

/**
 * Checks whether a region lies in a Markdown container or one nested in it.
 */
function isWithin(region: Regions.Region, scope: AST.Node): boolean {
	for (
		let container: Regions.Container | undefined = region.container;
		container;
		container = container.parent
	) {
		if (container.node === scope) {
			return true;
		}
	}

	return false;
}

/**
 * Identifies the inline node’s parent and surrounding Markdown block.
 */
function toInlineFragment(
	fragment: Regions.Fragment,
	parents: ReadonlyMap<AST.Node, AST.Node>
): AST.Fragment {
	return {
		blockType: fragment.block!.type,
		node: fragment.node,
		parent: parents.get(fragment.node)!,
	};
}

/**
 * Saves each node’s own properties so a failed layout can be retried.
 */
function snapshotNodes(root: AST.Node): NodeSnapshot[] {
	const snapshots: NodeSnapshot[] = [];
	const pending = [root];

	for (const node of pending) {
		snapshots.push({ node, properties: { ...node } });

		// A node can have more children than `push` accepts in one call.
		for (const child of node.children ?? []) {
			pending.push(child);
		}
	}

	return snapshots;
}

/**
 * Preserves a two-child list item’s indentation when its formatted HTML block
 * starts in a different column from the first child.
 */
function alignListItemHTML(
	node: AST.Node,
	layout: Pick<ScopeState, 'formattedNodes' | 'options'> & {
		rejectedNodes: ReadonlySet<AST.Node>;
	},
	parent?: AST.Node,
	index = 0
): void {
	const children = node.children ?? [];
	const [first, second] = children;

	if (
		node.type === 'listItem' &&
		children.length === 2 &&
		second?.position &&
		layout.formattedNodes.has(second) &&
		first?.position
	) {
		// When the children start in different columns, Prettier omits the list
		// marker’s indentation. Indent just the HTML block so the first child
		// keeps Prettier’s wrapping.
		if (
			first.position.start.column !== second.position.start.column &&
			containsNode(first, layout.rejectedNodes)
		) {
			listItemHTMLIndentation.set(
				second,
				getListMarkerWidth(
					parent as AST.ParentNode,
					index,
					layout.options
				)
			);
		} else {
			second.position = {
				...second.position,
				start: {
					...second.position.start,
					column: first.position.start.column,
				},
			};
		}
	}

	for (const [childIndex, child] of children.entries()) {
		alignListItemHTML(child, layout, node, childIndex);
	}
}

/**
 * Checks whether a node or one of its descendants belongs to the set.
 */
function containsNode(node: AST.Node, nodes: ReadonlySet<AST.Node>): boolean {
	const pending = [node];

	for (const candidate of pending) {
		if (nodes.has(candidate)) {
			return true;
		}

		// A node can have more children than `push` accepts in one call.
		for (const child of candidate.children ?? []) {
			pending.push(child);
		}
	}

	return false;
}

/**
 * Restores the nodes of a syntax tree to their recorded properties, and forgets
 * what the failed layout recorded for them.
 */
function restoreNodes(
	snapshots: ReadonlyArray<NodeSnapshot>,
	formattedNodes: WeakSet<AST.Node>
): void {
	for (const { node, properties } of snapshots) {
		for (const key of Object.keys(node)) {
			// Formatting currently adds no properties. Remove any it might add
			// before retrying layout.
			/* v8 ignore next -- @preserve */
			if (!Object.hasOwn(properties, key)) {
				Reflect.deleteProperty(node, key);
			}
		}

		Object.assign(node, properties);
		formattedNodes.delete(node);
		listItemHTMLIndentation.delete(node);
	}
}

/**
 * Formats the HTML blocks in each item of a list.
 */
async function formatListScopes(
	list: AST.ParentNode,
	prefixWidth: number,
	state: ScopeState
): Promise<void> {
	for (const [index, item] of list.children.entries()) {
		if (!isParentNode(item)) {
			continue;
		}

		const markerWidth = getListMarkerWidth(list, index, state.options);
		const isPrintedTight = !isPrintedLooseItem(
			item,
			list.children[index + 1]
		);

		// A blank line after a list item’s content doesn’t necessarily end the
		// item, so an HTML block can remain open past that content.
		await formatScopes(
			item,
			{
				ancestors: listContainerAncestors(state.decisions, item),
				endsOpenBlocks: false,
				isListItem: true,
				isPrintedTight,
				prefixWidth: prefixWidth + markerWidth,
			},
			state,
			// Prettier adds indentation to nested lists and to block quotes
			// after an item’s first child. The extra width is
			// `tabWidth - markerWidth`, clamped to zero through three columns.
			Math.min(Math.max(state.options.tabWidth - markerWidth, 0), 3)
		);
	}
}

/**
 * Checks whether Prettier’s Markdown printer prints a list item loose, with
 * blank lines between its children and after it.
 */
function isPrintedLooseItem(
	item: AST.Node,
	next: AST.Node | undefined
): boolean {
	const end = item.position?.end.line;
	const nextStart = next?.position?.start.line;

	return (
		(item as { spread?: boolean }).spread === true ||
		(end !== undefined && nextStart !== undefined && end + 1 < nextStart)
	);
}

/**
 * Returns the width of the marker that Prettier prints for a list item,
 * including the spaces after it. Accounts for Prettier’s repeated `1.`
 * numbering and alignment of ordered markers to tab stops.
 */
function getListMarkerWidth(
	list: AST.ParentNode,
	index: number,
	options: ParserOptions
): number {
	const { isAligned, ordered, start } = list as {
		isAligned?: boolean;
		ordered?: boolean;
		start?: unknown;
	};

	if (!ordered) {
		return 2;
	}

	const first = typeof start === 'number' ? start : 1;
	let number = Math.min(first + index, MAX_LIST_NUMBER);

	if (index === 0) {
		number = first;
	} else if (isNumberedAsOne(list, options)) {
		number = 1;
	}

	const width = `${number}. `.length;
	const remainder = width % options.tabWidth;
	const alignment = remainder === 0 ? 0 : options.tabWidth - remainder;

	return isAligned && alignment < 4 ? width + alignment : width;
}

/**
 * Checks whether Prettier uses `1.` for every item after the first, as when the
 * source uses `1.` throughout or starts with `0.`, `1.`, `1.`.
 */
function isNumberedAsOne(
	list: AST.ParentNode,
	options: ParserOptions
): boolean {
	const [first, second, third] = list.children
		.slice(0, 3)
		.map((item) =>
			Number(
				/^\d+/.exec(
					options.originalText.slice(item.position?.start.offset)
				)?.[0]
			)
		);

	if (second !== 1) {
		return false;
	}

	return first !== 0 || third === 1;
}

/**
 * Collects nodes that Markdown ignore comments protect from formatting.
 */
function collectIgnoredNodes(root: AST.RootNode): Set<AST.Node> {
	const ignoredNodes = new Set<AST.Node>();
	const pending: AST.Node[] = [root];

	while (pending.length > 0) {
		const node = pending.pop()!;
		let previous: AST.Node | undefined;

		for (const child of node.children ?? []) {
			if (previous && getIgnoreCommentKind(previous) === 'next') {
				markIgnored(child, ignoredNodes);
			}

			pending.push(child);
			previous = child;
		}
	}

	// Only closed ignore ranges at the document root take effect.
	let rangeStart: number | undefined;

	for (const [index, child] of root.children.entries()) {
		const kind = getIgnoreCommentKind(child);

		if (rangeStart === undefined && kind === 'start') {
			rangeStart = index;
		} else if (rangeStart !== undefined && kind === 'end') {
			for (const ignored of root.children.slice(rangeStart + 1, index)) {
				markIgnored(ignored, ignoredNodes);
			}

			rangeStart = undefined;
		}
	}

	return ignoredNodes;
}

/**
 * Marks a node and its descendants as protected by an ignore comment.
 */
function markIgnored(node: AST.Node, ignoredNodes: Set<AST.Node>): void {
	ignoredNodes.add(node);

	for (const child of node.children ?? []) {
		markIgnored(child, ignoredNodes);
	}
}

/**
 * Recognizes nodes with children.
 */
function isParentNode(node: AST.Node | undefined): node is AST.ParentNode {
	return Array.isArray(node?.children);
}

/**
 * Recognizes Markdown root nodes.
 */
function isRootNode(node: AST.Node | undefined): node is AST.RootNode {
	return node?.type === 'root' && Array.isArray(node.children);
}
