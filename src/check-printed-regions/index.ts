import type { ParserOptions } from 'prettier';
import type { RegionDecisions, Rejection } from '../decide-regions/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import {
	describeLayoutFailure,
	isRejected,
	listRegions,
} from '../decide-regions/index.ts';
import indexParents from '../index-parents/index.ts';
import { checkHeadingLayout } from '../lay-out-inline-html/index.ts';
import {
	createRoleSentinels,
	findChangedBlocks,
	findChangedRoles,
	listUnmarkableRegions,
	locateRoleSentinels,
} from './printed-fragments/index.ts';

type PrintedRegionLayout = {
	containerEdges: ReadonlyMap<AST.Node, number>;
	decisions: RegionDecisions;
	options: ParserOptions;
};

export type TrialPrinter = (
	root: AST.RootNode,
	sentinels: ReadonlyMap<AST.Node, string>
) => Promise<string>;

/**
 * Checks the trial print for changes to HTML block layout and inline roles,
 * then verifies one-line tags in headings.
 */
export default async function checkPrintedRegions(
	root: AST.RootNode,
	layout: PrintedRegionLayout,
	formattedNodes: WeakSet<AST.Node>,
	print: TrialPrinter
): Promise<Array<{ problem: Rejection; region: Regions.Region }>> {
	const { decisions, options } = layout;

	// Characters that something other than a sentinel printed
	const excluded = new Set<string>();
	let printed: ReturnType<typeof locateRoleSentinels>;

	// Each ambiguous trial print excludes at least one more character
	for (;;) {
		const sentinels = createRoleSentinels(decisions, excluded);

		// Without sentinels, the affected regions fall back to plain Prettier.
		// Print first so Prettier can report its own error if printing fails
		if (sentinels.size === 0) {
			await print(root, sentinels);

			return listUnmarkableRegions(decisions);
		}

		printed = locateRoleSentinels(await print(root, sentinels), sentinels);

		if (printed.ambiguous.size === 0) {
			break;
		}

		for (const character of printed.ambiguous) {
			excluded.add(character);
		}
	}

	const formattedRoot = (await markdownParsers[
		options.parser === 'remark' ? 'remark' : 'markdown'
	].parse(printed.text, { originalText: '' } as ParserOptions)) as AST.Node;
	const changedBlocks = findChangedBlocks(decisions, formattedRoot, printed);

	// Check roles on the next pass. A changed block can absorb later fragments
	if (changedBlocks.length > 0) {
		return changedBlocks;
	}

	const changedRoles = findChangedRoles(
		decisions,
		formattedRoot,
		printed.offsets
	);

	return changedRoles.length > 0
		? changedRoles
		: checkHeadingLayouts(layout, formattedNodes, formattedRoot, printed);
}

/**
 * Finds heading regions whose inline tags fail the trial layout check.
 */
async function checkHeadingLayouts(
	{ containerEdges, decisions, options }: PrintedRegionLayout,
	formattedNodes: WeakSet<AST.Node>,
	formattedRoot: AST.Node,
	printed: ReturnType<typeof locateRoleSentinels>
): Promise<Array<{ problem: Rejection; region: Regions.Region }>> {
	const rejections: Array<{ problem: Rejection; region: Regions.Region }> =
		[];
	let printedHeadings: AST.Node[] | undefined;
	let printedParents: Map<AST.Node, AST.Node> | undefined;

	for (const region of listRegions(decisions)) {
		if (
			region.kind !== 'inline' ||
			region.node.type !== 'heading' ||
			isRejected(decisions, region)
		) {
			continue;
		}

		const nodes = region.fragments
			.map(({ node }) => node)
			.filter((node) => formattedNodes.has(node));

		if (nodes.length === 0) {
			continue;
		}

		printedParents ??= indexParents(formattedRoot);
		printedHeadings ??= [...printedParents.keys()].filter(
			({ type }) => type === 'heading'
		);
		const offset = printed.offsets.get(nodes[0]!)!;
		const heading = printedHeadings.find(
			({ position }) =>
				position!.start.offset! <= offset &&
				offset < position!.end.offset!
		);
		const containers: AST.Node[] = [];

		for (
			let parent = heading && printedParents.get(heading);
			parent;
			parent = printedParents.get(parent)
		) {
			if (parent.type === 'blockquote' || parent.type === 'listItem') {
				containers.unshift(parent);
			}
		}

		try {
			await checkHeadingLayout(
				region.node,
				nodes,
				heading,
				{ containers, offsets: printed.offsets, text: printed.text },
				containerEdges.get(region.container.node)!,
				options
			);
		} catch (error: unknown) {
			rejections.push({
				region,
				problem: describeLayoutFailure(error, region),
			});
		}
	}

	return rejections;
}
