import type { ParserOptions } from 'prettier';
import type { TrialPrinter } from '../check-printed-regions/index.ts';
import type {
	LayoutDecisions,
	LayoutRejections,
} from '../decide-regions/index.ts';
import type { AST, Regions } from '../types/index.ts';
import { printers as markdownPrinters } from 'prettier/plugins/markdown';
import checkPrintedRegions from '../check-printed-regions/index.ts';
import decideRegions, {
	describeLayoutFailure,
	listNotices,
	prepareLayout,
} from '../decide-regions/index.ts';
import { isHTMLNode } from '../lay-out-html-blocks/format-skeleton.ts';
import layOutHTMLBlocks, {
	canContinueProse,
	formatFragments,
	isAdjacent,
} from '../lay-out-html-blocks/index.ts';
import layOutInlineHTML from '../lay-out-inline-html/index.ts';
import { walkMarkdown } from '../markdown-depth/index.ts';
import { getLayoutNode, reportUnsafeLayout } from '../report-error/index.ts';
import reportNotices from '../report-notices/index.ts';

type ScopeLayout = Pick<
	AST.BlockScope,
	'ambiguousList' | 'continuesList' | 'endsOpenBlocks' | 'prefixWidth'
> & {
	markerWidth: number;
	orderedDepth: number;
};

type ListScope =
	| {
			container: AST.ParentNode;
			orderedDepth: number;
			scope: AST.BlockScope;
	  }
	| { prefixWidth: number; region: Regions.InlineRegion; tag: AST.HTMLNode };

type ScopeState = {
	decisions: LayoutDecisions;
	formattedNodes: WeakSet<AST.Node>;
	ignoredNodes: ReadonlySet<AST.Node>;
	options: ParserOptions;
	snapshots: Map<AST.Node, AST.Node>;
};

// Trial and final prints share the HTML nodes formatted in each prepared tree.
export const formattedHTMLNodesByRoot = new WeakMap<
	AST.Node,
	WeakSet<AST.Node>
>();

// The list marker’s width lets the printer indent the HTML block without
// changing how Prettier wraps the first child.
export const listItemHTMLIndentation = new WeakMap<AST.Node, number>();

// Prettier caps ordered list numbers at nine digits.
const MAX_LIST_NUMBER = 999_999_999;

const ROOT_LAYOUT: ScopeLayout = {
	endsOpenBlocks: true,
	markerWidth: 0,
	orderedDepth: 0,
	prefixWidth: 0,
};

/**
 * Formats raw HTML region by region and reports rejected regions as notices.
 * Checks that each fragment keeps its role in the trial print.
 */
export default async function preprocessMarkdown(
	root: AST.RootNode,
	options: ParserOptions,
	print: TrialPrinter
): Promise<AST.RootNode> {
	const decisions = await decideRegions(root, options);
	const { allRegions, problems } = decisions;

	// A reused root may still have a record of previously formatted HTML.
	if (allRegions.length === 0) {
		formattedHTMLNodesByRoot.delete(root);
		return root;
	}

	const formattedNodes = new WeakSet<AST.Node>();
	const { fragments, ignoredNodes } = decisions.document;

	// Keep the original HTML across retries, even after a region falls back.
	// Inline layout also saves each whitespace node it changes.
	const snapshots = new Map<AST.Node, AST.Node>(
		fragments.map(({ node }) => [node, { ...node }])
	);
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
				snapshots,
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
 * Lays out accepted blocks and inline tags. Checks the trial print, including
 * ordered list item widths, and returns the regions to reject before retrying.
 * Returns an empty array on success.
 */
async function layOutDocument(
	root: AST.RootNode,
	state: ScopeState,
	print: TrialPrinter
): Promise<LayoutRejections> {
	const { decisions, formattedNodes, ignoredNodes, options, snapshots } =
		state;
	const { blockFragments, containerAncestors, rejectedNodes } = decisions;
	const listScopes: ListScope[] = [];
	const orderedWidths = new Map<AST.Node, number>();

	for (const {
		container,
		markerWidth,
		orderedDepth,
		...layout
	} of listBlockScopes(root, options)) {
		if (orderedDepth > 0 && options.proseWrap === 'always') {
			orderedWidths.set(container, layout.prefixWidth);
		}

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
			const failures = await layOutHTMLBlocks(scope, options);

			if (failures.length > 0) {
				// Each rejection replaces the region’s diagnostic. Work
				// backward so the first failing block supplies the message.
				return failures
					.toReversed()
					.flatMap((error) =>
						rejectLayout(error, container, decisions)
					);
			}

			if (markerWidth) {
				alignListItemHTML(scope, markerWidth, rejectedNodes);
			}
		} catch (error: unknown) {
			return rejectLayout(error, container, decisions);
		}

		if (orderedDepth > 0) {
			listScopes.push({ container, orderedDepth, scope });
		}
	}

	const rejections: LayoutRejections = [];

	for (const region of decisions.allRegions) {
		if (region.kind !== 'inline' || decisions.rejectedRegions.has(region)) {
			continue;
		}

		// Leave HTML in shortcut and collapsed reference labels to Prettier so
		// each label still matches its definition.
		const nodes = region.fragments
			.filter(
				({ isInReferenceLabel, node }) =>
					!isInReferenceLabel && !ignoredNodes.has(node)
			)
			.map(({ node }) => node);
		const { container, node } = region;
		const layout =
			node.type === 'paragraph' &&
			container.node.children[region.index] === node
				? { container: container.node, paragraph: node, snapshots }
				: undefined;

		try {
			const needsWidthCheck = await layOutInlineHTML(
				nodes,
				layout,
				options,
				formattedNodes
			);

			const prefixWidth = layout && orderedWidths.get(container.node);

			if (prefixWidth !== undefined && needsWidthCheck) {
				listScopes.push({ prefixWidth, region, tag: nodes[0]! });
			}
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
	if (rejections.length > 0 || decisions.document.fragments.length === 0) {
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
	let followsProse = false;
	let followsList = false;

	for (const [index, child] of container.children.entries()) {
		const previous = container.children[index - 1];
		const adjacent = previous !== undefined && isAdjacent(previous, child);
		const continuesProse =
			previous !== undefined && canContinueProse(previous);

		// GFM can keep a paragraph open across several Markdown blocks.
		// Prettier can also drop a blank line before a nested list.
		followsProse =
			(adjacent ||
				(container.type === 'listItem' && child.type === 'list')) &&
			(continuesProse || followsProse);
		followsList &&= followsProse;

		if (!isParentNode(child)) {
			continue;
		}

		if (child.type === 'blockquote') {
			// GFM can keep the quoted list open across an unquoted line.
			yield* listBlockScopes(child, options, {
				...layout,
				continuesList:
					index === 0
						? layout.continuesList
						: adjacent && continuesProse,
				markerWidth: 0,
				prefixWidth:
					(index === 0 ? layout.prefixWidth : nestedWidth) + 2,
			});
		} else if (child.type === 'list') {
			const { ordered = false, start } = child as {
				ordered?: boolean;
				start?: number;
			};
			const repeat = ordered && isNumberedAsOne(child, options);
			const firstList = continuesProse && !followsList;
			followsList = true;

			for (const [itemIndex, item] of child.children.entries()) {
				if (!isParentNode(item)) {
					continue;
				}

				// Only check the first marker after prose. A later marker
				// and even a template before it may be inside raw HTML.
				if (itemIndex === 0 && firstList) {
					followsProse &&=
						(ordered && start !== 1) ||
						item.children[0]?.position!.start.line !==
							item.position!.start.line;
				} else if (itemIndex > 0) {
					followsProse &&= isAdjacent(
						child.children[itemIndex - 1]!,
						item
					);
				}

				const width = ordered
					? getOrderedMarkerWidth(
							child,
							itemIndex,
							repeat,
							options.tabWidth
						)
					: 2;

				// Prettier indents nested lists by up to three extra spaces. It
				// does the same for block quotes after the first child.
				yield* listBlockScopes(
					item,
					options,
					{
						ambiguousList: followsProse || layout.ambiguousList,
						endsOpenBlocks: false,
						orderedDepth: layout.orderedDepth + Number(ordered),
						markerWidth: width,
						prefixWidth: nestedWidth + width,
					},
					Math.min(Math.max(options.tabWidth - width, 0), 3)
				);
			}
		}
	}

	// When indented code follows the outer list, Prettier can pad its markers.
	// HTML after a leading nested list shares the extra indentation.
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
 * Rechecks HTML whose available width changes with ordered list
 * alignment. Prettier uses the trial print’s columns on the next pass.
 */
async function checkListWidths(
	{ decisions, options }: ScopeState,
	listScopes: ListScope[],
	root: AST.RootNode,
	{ offsets, text }: { offsets: ReadonlyMap<AST.Node, number>; text: string },
	inlineStarts: ReadonlyMap<number | undefined, { block: AST.Node }>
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
			if (child.type === 'html' || child.type === 'paragraph') {
				widths.set(child.position!.start.offset!, prefixWidth);
			}
		}
	}

	// Retry layout once for all items affected by realignment.
	const rejections: LayoutRejections = [];

	for (const entry of listScopes) {
		// When the marker changes width, a line break can leave a tag alone
		// on its line. Let Prettier wrap that paragraph with the original tags.
		if ('region' in entry) {
			const { prefixWidth, region } = entry;
			const paragraph = inlineStarts.get(offsets.get(entry.tag))!.block;

			if (widths.get(paragraph.position!.start.offset!) !== prefixWidth) {
				rejections.push({
					region,
					problem: {
						kind: 'unsafe-layout',
						position: region.position,
					},
				});
			}
			continue;
		}

		const { container, orderedDepth, scope } = entry;
		const block = scope.children.find((child) =>
			scope.formattedNodes.has(child)
		);
		const prefixWidth = block && widths.get(offsets.get(block)!);

		if (prefixWidth === undefined || prefixWidth === scope.prefixWidth) {
			continue;
		}

		try {
			// Aligning an outer marker can move the next list to a tab stop.
			// Its final width may still change after the trial print.
			if (orderedDepth > 1 && isHTMLNode(block)) {
				reportUnsafeLayout(block);
			}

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
		const region = decisions.owners.get(node)!;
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
 * Realigns a trailing HTML block only when the list marker is unambiguous and
 * the first child can keep its layout.
 */
function alignListItemHTML(
	{ ambiguousList, children, formattedNodes }: AST.BlockScope,
	markerWidth: number,
	rejectedNodes: ReadonlySet<AST.Node>
): void {
	const [first, second] = children;

	if (
		children.length === 2 &&
		first?.position &&
		isHTMLNode(second) &&
		second.position &&
		formattedNodes.has(second) &&
		first.position.start.column !== second.position.start.column
	) {
		// Reindenting a paragraph can turn it into a heading or table. Rejected
		// HTML must also keep Prettier’s wrapping.
		if (
			ambiguousList !== true &&
			(isSingleParagraph(first) || containsNode(first, rejectedNodes))
		) {
			listItemHTMLIndentation.set(second, markerWidth);
			return;
		}

		// If GFM reads the marker as prose, indenting the HTML can hide a link
		// definition. Realigning the first child can flatten nested lists or
		// turn prose into a heading, fence, or checkbox.
		reportUnsafeLayout(second);
	}
}

/**
 * Checks for a single paragraph, possibly nested in single-item lists. Prettier
 * can split leading reference definitions from the paragraph.
 */
function isSingleParagraph(node: AST.Node): boolean {
	let block = node;

	while (block.type === 'list' && block.children?.length === 1) {
		const children = block.children[0]!.children!;
		const content = children.filter(
			({ type }) => type !== 'definition' && type !== 'footnoteDefinition'
		);

		if (content.length !== 1) {
			return false;
		}

		block = content[0]!;
		const previous = children[children.indexOf(block) - 1];

		// Only a paragraph can follow a definition on the next line without
		// repeating the list indentation.
		if (previous) {
			return (
				block.type === 'paragraph' &&
				block.position!.start.line === previous.position!.end.line + 1
			);
		}
	}

	return block.type === 'paragraph';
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
	snapshots: ReadonlyMap<AST.Node, AST.Node>,
	formattedNodes: WeakSet<AST.Node>
): void {
	for (const [node, properties] of snapshots) {
		Object.assign(node, properties);
		formattedNodes.delete(node);
		listItemHTMLIndentation.delete(node);
	}
}

/**
 * Returns the width of an ordered list marker, including any spaces Prettier
 * adds to align the item with a tab stop.
 */
function getOrderedMarkerWidth(
	list: AST.ParentNode,
	index: number,
	repeat: boolean,
	tabWidth: number
): number {
	const { isAligned, start } = list as {
		isAligned?: boolean;
		start?: unknown;
	};
	const first = typeof start === 'number' ? start : 1;
	let number = first;

	if (index > 0) {
		number = repeat ? 1 : Math.min(first + index, MAX_LIST_NUMBER);
	}

	const width = `${number}. `.length;
	const remainder = width % tabWidth;
	const alignment = remainder === 0 ? 0 : tabWidth - remainder;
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

	return second === 1 && (first !== 0 || third === 1);
}

/**
 * Recognizes nodes with children.
 */
function isParentNode(node: AST.Node): node is AST.ParentNode {
	return Array.isArray(node.children);
}
