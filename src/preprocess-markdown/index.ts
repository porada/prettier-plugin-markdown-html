import type { ParserOptions } from 'prettier';
import type { TrialPrinter } from '../check-printed-regions/index.ts';
import type {
	LayoutDecisions,
	LayoutRejections,
} from '../decide-regions/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import { printers as markdownPrinters } from 'prettier/plugins/markdown';
import checkPrintedRegions from '../check-printed-regions/index.ts';
import decideRegions, {
	describeLayoutFailure,
	listNotices,
	prepareLayout,
} from '../decide-regions/index.ts';
import layOutHTMLBlocks, {
	formatFragments,
} from '../lay-out-html-blocks/index.ts';
import layOutInlineHTML from '../lay-out-inline-html/index.ts';
import { walkMarkdown } from '../markdown-depth/index.ts';
import { getLayoutNode, reportUnsafeLayout } from '../report-error/index.ts';
import reportNotices from '../report-notices/index.ts';

type ScopeLayout = Pick<
	AST.BlockScope,
	'endsOpenBlocks' | 'isPrintedTight' | 'prefixWidth'
> & { inOrderedList: boolean; markerWidth: number };

type ListScope = { container: AST.ParentNode; scope: AST.BlockScope };

type ScopeState = {
	decisions: LayoutDecisions;
	formattedNodes: WeakSet<AST.Node>;
	ignoredNodes: ReadonlySet<AST.Node>;
	options: ParserOptions;
};

// A snapshot holds the node’s own properties so a failed layout can be undone.
type NodeSnapshot = {
	node: AST.Node;
	properties: Record<string, unknown>;
};

// Trial and final prints share the HTML nodes formatted in each prepared tree.
export const formattedHTMLNodesByRoot = new WeakMap<
	AST.Node,
	WeakSet<AST.Node>
>();

// Record the marker width when Prettier omits list indentation and reindenting
// the whole item would rewrap rejected content.
export const listItemHTMLIndentation = new WeakMap<AST.Node, number>();

// Prettier caps ordered list numbers at nine digits.
const MAX_LIST_NUMBER = 999_999_999;

const ROOT_LAYOUT: ScopeLayout = {
	endsOpenBlocks: true,
	inOrderedList: false,
	isPrintedTight: false,
	markerWidth: 0,
	prefixWidth: 0,
};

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
	const { allRegions, problems } = decisions;

	// A reused root may still have a record of previously formatted HTML.
	if (allRegions.length === 0) {
		formattedHTMLNodesByRoot.delete(root);
		return root;
	}

	const formattedNodes = new WeakSet<AST.Node>();
	const { fragments, ignoredNodes } = decisions.document;
	const snapshots = Array.from(walkMarkdown(root), ({ node }) => ({
		node,
		properties: { ...node },
	}));
	formattedHTMLNodesByRoot.set(root, formattedNodes);

	// Each failed attempt rejects at least one more region.
	for (;;) {
		const rejections = await layOutDocument(
			root,
			{
				decisions: prepareLayout(decisions),
				formattedNodes,
				ignoredNodes,
				options,
			},
			print
		);

		if (rejections.length === 0) {
			break;
		}

		restoreNodes(snapshots, formattedNodes);

		// Reject any remaining regions if a retry would fail the same way.
		if (rejections.every(({ region }) => problems.has(region))) {
			if (problems.size === allRegions.length) {
				break;
			}

			for (const region of allRegions) {
				if (!problems.has(region)) {
					problems.set(region, {
						...rejections[0]!.problem,
						position: region.position,
					});
				}
			}
		} else {
			for (const { problem, region } of rejections) {
				problems.set(region, problem);
			}
		}
	}

	// Printing needs the formatted nodes only when HTML was formatted.
	if (!fragments.some(({ node }) => formattedNodes.has(node))) {
		formattedHTMLNodesByRoot.delete(root);
	}

	reportNotices(listNotices(decisions), options);

	return root;
}

/**
 * Lays out accepted blocks and inline tags. When a trial printer is available,
 * checks the result, including the widths of ordered list items. Returns the
 * regions to reject before retrying, or an empty array on success.
 */
async function layOutDocument(
	root: AST.RootNode,
	state: ScopeState,
	print?: TrialPrinter
): Promise<LayoutRejections> {
	const { decisions, formattedNodes, ignoredNodes, options } = state;
	const { blockFragments, containerAncestors, rejectedNodes } = decisions;
	const listScopes: ListScope[] = [];

	for (const {
		container,
		inOrderedList,
		markerWidth,
		...layout
	} of listBlockScopes(root, options)) {
		if (!container.children.some((node) => blockFragments.has(node))) {
			continue;
		}

		const scope = {
			...layout,
			ancestors: containerAncestors.get(container)!,
			blockFragments,
			children: container.children,
			formattedNodes,
			ignoredNodes,
		};

		try {
			await layOutHTMLBlocks(scope, options);
		} catch (error: unknown) {
			return rejectLayout(error, container, decisions);
		}

		if (markerWidth) {
			alignListItemHTML(scope, markerWidth, rejectedNodes);
		}

		if (inOrderedList) {
			listScopes.push({ container, scope });
		}
	}

	const rejections: LayoutRejections = [];

	for (const region of decisions.allRegions) {
		if (region.kind !== 'inline' || decisions.rejectedRegions.has(region)) {
			continue;
		}

		// Leave HTML in shortcut and collapsed reference labels to Prettier so
		// each label still matches its definition.
		const fragments = region.fragments
			.filter(
				({ isInReferenceLabel, node }) =>
					!isInReferenceLabel && !ignoredNodes.has(node)
			)
			.map(({ node }) => ({ blockType: region.node.type, node }));
		const { container, node } = region;
		const layout =
			node.type === 'paragraph' &&
			container.node.children[region.index] === node
				? { container: container.node, paragraph: node }
				: undefined;

		try {
			await layOutInlineHTML(fragments, layout, options, formattedNodes);
		} catch (error: unknown) {
			// Failures confined to individual inline regions can share a retry.
			const failures = rejectLayout(
				error,
				container.node,
				decisions,
				region
			);

			if (!getLayoutNode(error)) {
				return [...failures, ...rejections];
			}

			rejections.push(...failures);
		}
	}

	// Without fragments, no role can change.
	if (
		rejections.length > 0 ||
		!print ||
		decisions.document.fragments.length === 0
	) {
		return rejections;
	}
	return checkPrintedRegions(
		root,
		decisions,
		options,
		print,
		checkListWidths.bind(undefined, state, listScopes)
	);
}

/**
 * Measures the same Markdown prefixes in the source and the trial print.
 */
function* listBlockScopes(
	container: AST.ParentNode,
	options: ParserOptions,
	layout: ScopeLayout = ROOT_LAYOUT,
	nestingIndentation = 0
): Generator<ScopeLayout & { container: AST.ParentNode }> {
	const nestedWidth = layout.prefixWidth + nestingIndentation;

	for (const [index, child] of container.children.entries()) {
		if (!isParentNode(child)) {
			continue;
		}

		if (child.type === 'blockquote') {
			yield* listBlockScopes(child, options, {
				...layout,
				isPrintedTight: false,
				markerWidth: 0,
				prefixWidth:
					(index === 0 ? layout.prefixWidth : nestedWidth) + 2,
			});
		} else if (child.type === 'list') {
			const inOrderedList =
				layout.inOrderedList ||
				(child as { ordered?: boolean }).ordered === true;

			for (const [itemIndex, item] of child.children.entries()) {
				if (!isParentNode(item)) {
					continue;
				}

				const width = getListMarkerWidth(child, itemIndex, options);

				// Prettier indents nested lists by up to three extra spaces. It
				// does the same for block quotes after the first child.
				yield* listBlockScopes(
					item,
					options,
					{
						endsOpenBlocks: false,
						inOrderedList,
						isPrintedTight: !isPrintedLooseItem(
							item,
							child.children[itemIndex + 1]
						),
						markerWidth: width,
						prefixWidth: nestedWidth + width,
					},
					Math.min(Math.max(options.tabWidth - width, 0), 3)
				);
			}
		}
	}

	// HTML after an initial nested list shares the nested list’s indentation.
	yield {
		...layout,
		container,
		prefixWidth:
			layout.markerWidth && container.children[0]?.type === 'list'
				? nestedWidth
				: layout.prefixWidth,
	};
}

/**
 * Rechecks HTML blocks whose available width changes with ordered list
 * alignment. Prettier uses the trial print’s columns on the next pass.
 */
async function checkListWidths(
	{ decisions, options }: ScopeState,
	listScopes: ListScope[],
	root: AST.RootNode,
	{ offsets, text }: { offsets: ReadonlyMap<AST.Node, number>; text: string }
): Promise<LayoutRejections> {
	if (listScopes.length === 0) {
		return [];
	}

	const trialOptions = { ...options, originalText: text };
	const prepared = (await markdownPrinters.mdast.preprocess!(
		root,
		trialOptions
	)) as AST.RootNode;
	const widths = new Map<number, number>();

	for (const { container, prefixWidth } of listBlockScopes(
		prepared,
		trialOptions
	)) {
		for (const child of container.children) {
			if (child.type === 'html') {
				widths.set(child.position!.start.offset!, prefixWidth);
			}
		}
	}

	// Retry layout once for all items affected by realignment.
	const rejections = [];

	for (const { container, scope } of listScopes) {
		const block = scope.children.find((child) =>
			scope.formattedNodes.has(child)
		);
		const prefixWidth = block && widths.get(offsets.get(block)!);

		if (prefixWidth === undefined || prefixWidth === scope.prefixWidth) {
			continue;
		}

		try {
			const values = await formatFragments(
				{ ...scope, prefixWidth },
				options
			);

			for (const [node, { value }] of values) {
				if (node.value !== value) {
					reportUnsafeLayout(node);
				}
			}
		} catch (error: unknown) {
			for (const rejection of rejectLayout(error, container, decisions)) {
				rejections.push(rejection);
			}
		}
	}
	return rejections;
}

/**
 * Rejects the affected node’s region. If the error identifies no node, rejects
 * all accepted regions in the container and its descendants.
 */
function rejectLayout(
	error: unknown,
	scope: AST.Node,
	decisions: LayoutDecisions,
	inlineRegion?: Regions.InlineRegion
): LayoutRejections {
	const node = getLayoutNode(error);

	if (node) {
		const fragment = decisions.document.fragments.find(
			(candidate) => candidate.node === node
		)!;
		const region = decisions.owners.get(fragment)!;
		const position = node.position?.start ?? region.position;
		return [{ region, problem: describeLayoutFailure(error, position) }];
	}

	const regions = new Set(
		decisions.allRegions.filter(
			(region) =>
				isWithin(region, scope) &&
				!decisions.rejectedRegions.has(region)
		)
	);

	// An outer region’s rejection already applies to the regions it encloses.
	return [...regions]
		.filter(({ parent }) => !parent || !regions.has(parent))
		.map((region) => ({
			region,
			problem: describeLayoutFailure(
				error,
				region.position,
				region === inlineRegion
			),
		}));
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
 * Preserves a two-child list item’s indentation when its formatted HTML block
 * starts in a different column from the first child.
 */
function alignListItemHTML(
	{ children, formattedNodes }: AST.BlockScope,
	markerWidth: number,
	rejectedNodes: ReadonlySet<AST.Node>
): void {
	const [first, second] = children;

	if (
		children.length === 2 &&
		second?.position &&
		formattedNodes.has(second) &&
		first?.position
	) {
		// When the children start in different columns, Prettier omits the list
		// marker’s indentation. Indent just the HTML block so the first child
		// keeps Prettier’s wrapping.
		if (
			first.position.start.column !== second.position.start.column &&
			containsNode(first, rejectedNodes)
		) {
			listItemHTMLIndentation.set(second, markerWidth);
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
}

/**
 * Checks whether a node or one of its descendants belongs to the set.
 */
function containsNode(node: AST.Node, nodes: ReadonlySet<AST.Node>): boolean {
	for (const { node: candidate } of walkMarkdown(node)) {
		if (nodes.has(candidate)) {
			return true;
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
