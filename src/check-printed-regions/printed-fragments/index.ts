import type { RegionDecisions, Rejection } from '../../decide-regions/index.ts';
import type { AST, Regions } from '../../types/index.d.ts';
import {
	findFragmentRegion,
	listRejectedNodes,
} from '../../decide-regions/index.ts';
import { isTaskParagraph } from '../../lay-out-inline-html/index.ts';
import {
	canInterruptParagraph,
	endsInContinuingBlock,
	startsGFMOnlyHTMLBlock,
} from '../../markdown-html-blocks/index.ts';
import { locateOffset } from '../../read-raw-html/index.ts';
import { readLinesFromContentEdge } from '../../slice-markdown-source/index.ts';

type InlineHTML = {
	block: AST.Node;
	containers: ReadonlyArray<AST.Node>;
	tag: AST.Node;
};

export type RoleSentinels = {
	markers: ReadonlyMap<AST.Node, string>;
	paragraphStartSuffix: string;
};

// Markdown nodes whose children are blocks
const CONTAINER_TYPES: ReadonlySet<string | undefined> = new Set([
	'blockquote',
	'list',
	'listItem',
	'root',
]);

const PARAGRAPH_START_SUFFIX = '\0';

// Characters that can form sentinels, which Prettier’s printer gives no width:
// control characters other than tabs and line breaks, and diacritics in the
// Combining Diacritical Marks block
const SENTINEL_CHARACTERS = [
	// Each range’s first code point and length
	[0x1, 31],
	[0x80, 32],
	[0x3_00, 112],
]
	.flatMap(([start, length]) =>
		Array.from({ length: length! }, (_, index) =>
			String.fromCodePoint(start! + index)
		)
	)
	.filter((character) => !/[\t\n\r]/.test(character));

const SENTINEL_PATTERN = new RegExp(
	`[${PARAGRAPH_START_SUFFIX}${SENTINEL_CHARACTERS.join('')}]`,
	'gu'
);

/**
 * Marks surviving, unprotected fragments and both ends of paragraphs containing
 * accepted fragments. A suffix separates the paragraph start from the first
 * fragment marker when the two would run together.
 */
export function createRoleSentinels(
	decisions: RegionDecisions,
	excluded: ReadonlySet<string> = new Set()
): RoleSentinels {
	const { source } = decisions.documentRegions.document;
	const used = new Set(source.match(SENTINEL_PATTERN));
	const [paragraphStartSuffix = PARAGRAPH_START_SUFFIX, ...digits] = [
		PARAGRAPH_START_SUFFIX,
		...SENTINEL_CHARACTERS,
	].filter((character) => !used.has(character) && !excluded.has(character));
	const markers = new Map<AST.Node, string>();
	const sentinels = { markers, paragraphStartSuffix };

	if (digits.length === 0) {
		return sentinels;
	}

	const accepted = listCheckedFragments(decisions);
	const nodes = new Set<AST.Node>([
		...accepted.map(({ node }) => node),
		...listCheckedFragments(decisions, true).map(({ node }) => node),
	]);

	for (const { block } of accepted) {
		if (block?.type === 'paragraph') {
			nodes.add(block);
		}
	}

	for (const [index, node] of [...nodes].entries()) {
		markers.set(node, encodeSentinel(index, digits));
	}

	return sentinels;
}

/**
 * Locates fragments and removes recognized markers from the trial print.
 * Reports ambiguous characters to exclude from the next attempt.
 */
export function locateRoleSentinels(
	printed: string,
	{ markers, paragraphStartSuffix }: RoleSentinels
): {
	ambiguous: Set<string>;
	offsets: Map<AST.Node, number>;
	paragraphStarts: Map<AST.Node, number>;
	text: string;
} {
	const nodes = new Map<string, AST.Node>();
	const offsets = new Map<AST.Node, number>();
	const paragraphStarts = new Map<AST.Node, number>();
	const ambiguous = new Set<string>();
	const digits = new Set<string>();

	for (const [node, sentinel] of markers) {
		nodes.set(sentinel, node);

		if (node.type === 'paragraph') {
			nodes.set(`${sentinel}${paragraphStartSuffix}`, node);
		}

		for (const digit of sentinel) {
			digits.add(digit);
		}
	}

	let text = '';
	let offset = 0;

	for (const match of printed.matchAll(
		new RegExp(
			`[${[...digits].join('')}]+${paragraphStartSuffix}?|${paragraphStartSuffix}`,
			'gu'
		)
	)) {
		const node = nodes.get(match[0]);
		const positions = match[0].endsWith(paragraphStartSuffix)
			? paragraphStarts
			: offsets;

		if (!node || positions.has(node)) {
			for (const character of match[0]) {
				ambiguous.add(character);
			}

			continue;
		}

		text += printed.slice(offset, match.index);
		offset = match.index + match[0].length;
		// Indentation can follow a fragment’s sentinel before its text
		positions.set(
			node,
			text.length +
				(node.type === 'html'
					? /^[\t ]*/.exec(printed.slice(offset))![0].length
					: 0)
		);
	}

	return {
		ambiguous,
		offsets,
		paragraphStarts,
		text: text + printed.slice(offset),
	};
}

/**
 * Finds accepted regions whose inline HTML loses its role on reparse, changes
 * its paragraph or heading, or starts an HTML block in GFM.
 */
export function findChangedRoles(
	decisions: RegionDecisions,
	formattedRoot: AST.Node,
	{
		offsets,
		paragraphStarts,
		text,
	}: Pick<
		ReturnType<typeof locateRoleSentinels>,
		'offsets' | 'paragraphStarts' | 'text'
	>
): Array<{ problem: Rejection; region: Regions.Region }> {
	const inlineStarts = indexInlineHTML(formattedRoot);
	const changes = new Map<Regions.Region, Rejection>();

	for (const fragment of listCheckedFragments(decisions)) {
		const region = findFragmentRegion(decisions, fragment);
		const offset = offsets.get(fragment.node);

		if (fragment.isBlock || changes.has(region)) {
			continue;
		}

		const inline =
			offset === undefined ? undefined : inlineStarts.get(offset);

		if (
			!inline ||
			(fragment.block?.type === 'heading' &&
				(inline.block.type !== 'heading' ||
					inline.block.position!.start.line !==
						inline.block.position!.end.line ||
					inline.tag.value !== fragment.node.value))
		) {
			changes.set(region, {
				kind: 'changed-role',
				/* v8 ignore start -- @preserve */
				position:
					locateFragment(decisions, fragment) ?? region.position,
				/* v8 ignore stop -- @preserve */
			});
		} else if (
			fragment.block?.type === 'paragraph' &&
			changesParagraph(
				inline,
				text,
				paragraphStarts.get(fragment.block),
				offsets.get(fragment.block)
			)
		) {
			changes.set(region, {
				kind: 'paragraph-block',
				position: region.position,
			});
		}
	}

	return [...changes].map(([region, problem]) => ({ region, problem }));
}

/**
 * Detects changes to the paragraph’s role or boundaries, including inline HTML
 * that GFM reads as a block.
 */
function changesParagraph(
	inline: InlineHTML,
	text: string,
	start: number | undefined,
	end: number | undefined
): boolean {
	const printedEnd = inline.block.position!.end.offset!;

	return (
		inline.block.type !== 'paragraph' ||
		start === undefined ||
		!startsAtBoundary(inline, text, start) ||
		end === undefined ||
		printedEnd > end ||
		/[^\t ]/.test(text.slice(printedEnd, end)) ||
		startsGFMParagraphBlock(text, inline)
	);
}

/**
 * Matches the paragraph start to its marker across spaces or tabs. The first
 * paragraph of a task item can start earlier at the checkbox.
 */
function startsAtBoundary(
	{ block, containers }: InlineHTML,
	text: string,
	start: number
): boolean {
	const printedStart = block.position!.start.offset!;

	if (printedStart < start) {
		return (
			/^\[[ x]\][\t ]+$/.test(text.slice(printedStart, start)) &&
			isTaskParagraph(containers.at(-1), block)
		);
	}

	return !/[^\t ]/.test(text.slice(start, printedStart));
}

/**
 * Indexes inline HTML by its offset in the trial print, recording the
 * surrounding Markdown block and containers.
 */
function indexInlineHTML(
	node: AST.Node,
	containers: ReadonlyArray<AST.Node> = [],
	nodes = new Map<number | undefined, InlineHTML>(),
	parentBlock = node
): typeof nodes {
	const block =
		node.type === 'heading' ||
		node.type === 'paragraph' ||
		node.type === 'tableCell'
			? node
			: parentBlock;

	for (const child of node.children ?? []) {
		if (child.type === 'html' && !CONTAINER_TYPES.has(node.type)) {
			nodes.set(child.position?.start.offset, {
				block,
				containers,
				tag: child,
			});
		}

		indexInlineHTML(
			child,
			child.type === 'blockquote' || child.type === 'listItem'
				? [...containers, child]
				: containers,
			nodes,
			block
		);
	}

	return nodes;
}

/**
 * Checks whether GFM reads a tag that Prettier still sees inside a paragraph as
 * an HTML block, accounting for indentation and task checkboxes.
 */
function startsGFMParagraphBlock(
	text: string,
	{ block, containers, tag }: InlineHTML
): boolean {
	const index = tag.position!.start.line - block.position!.start.line;
	const suffix = text
		.slice(tag.position!.start.offset, block.position!.end.offset)
		.split('\n', 1)[0]!;
	const startsBlock =
		index === 0
			? startsGFMOnlyHTMLBlock
			: (line: string) => canInterruptParagraph(line, 'gfm');

	if (!startsBlock(suffix)) {
		return false;
	}

	const line = readLinesFromContentEdge(
		text,
		block,
		containers,
		() => Number.POSITIVE_INFINITY
	)![index]!;

	return (
		line.hasPrefixes &&
		line.text.trimStart() === suffix &&
		startsBlock(line.text)
	);
}

/**
 * Finds accepted regions whose HTML changes indentation, container, or block
 * boundaries in the trial print. A block may continue into the next accepted
 * HTML block in the same container.
 */
export function findChangedBlocks(
	decisions: RegionDecisions,
	formattedRoot: AST.Node,
	{ offsets, text }: { offsets: ReadonlyMap<AST.Node, number>; text: string }
): Array<{ problem: Rejection; region: Regions.Region }> {
	const blocks = listPrintedBlocks(formattedRoot);
	const fragments = listCheckedFragments(decisions).filter(
		({ isBlock }) => isBlock
	);
	const absorbedAfter = new Map<AST.Node, number>();
	const problems = new Map<Regions.Region, Rejection>();

	for (const fragment of fragments) {
		const region = findFragmentRegion(decisions, fragment);
		const offset = offsets.get(fragment.node);
		const hasProblem = problems.has(region);

		/* v8 ignore start -- @preserve */
		const position = locateFragment(decisions, fragment) ?? region.position;
		/* v8 ignore stop -- @preserve */

		if (offset === undefined) {
			if (!hasProblem) {
				problems.set(region, { kind: 'changed-role', position });
			}
			continue;
		}

		// Each line of the fragment occupies one line in the trial print
		const lines = fragment.node.value.split('\n');
		let end = offset - 1;

		for (
			let line = 0;
			line < lines.length && end < text.length;
			line += 1
		) {
			const lineEnd = text.indexOf('\n', end + 1);

			end =
				lineEnd === -1
					? /* v8 ignore next -- @preserve */ text.length
					: lineEnd;
		}

		const first = blocks.find(
			({ node }) =>
				node.position!.start.offset! <= offset &&
				offset < node.position!.end.offset!
		);

		// The fragment’s own role becomes visible on the next trial, after the
		// block that absorbed it falls back
		if (
			first &&
			offset > (absorbedAfter.get(first.node) ?? Number.POSITIVE_INFINITY)
		) {
			continue;
		}

		const last = blocks.find(
			({ node }) =>
				node.position!.start.offset! < end &&
				end <= node.position!.end.offset!
		);
		const next = fragments.find(
			(candidate) =>
				candidate.container === fragment.container &&
				candidate.index === fragment.index + 1
		);
		const nextOffset = next && offsets.get(next.node);
		const nextLineEnd = text.indexOf('\n', end + 1);
		const continuesIntoNext =
			nextOffset !== undefined &&
			nextOffset > end &&
			(nextLineEnd === -1 || nextOffset <= nextLineEnd);
		// The parsed block can include the line feed that ends this fragment
		const extendsPastFragment =
			last !== undefined && last.node.position!.end.offset! > end + 1;

		// Defer checks on absorbed fragments even if an earlier problem already
		// requires this region to fall back
		if (extendsPastFragment && !continuesIntoNext) {
			absorbedAfter.set(last.node, end);
		}

		if (hasProblem) {
			continue;
		}

		if (
			!first ||
			!last ||
			first.parent !== last.parent ||
			!first.parent
				.children!.slice(first.index, last.index + 1)
				.every(({ type }) => type === 'html')
		) {
			problems.set(region, { kind: 'changed-role', position });
			continue;
		}

		if (first.containers !== listSourceContainers(fragment.container)) {
			problems.set(region, { kind: 'moved-block', position });
			continue;
		}

		// Each printed line must still belong to an HTML block and match the
		// formatted line apart from trailing whitespace
		const firstLine = text.slice(0, offset).split('\n').length;
		const siblings = first.parent.children!.slice(
			first.index,
			last.index + 1
		);
		let lineProblem: 'reindented-block' | 'split-block' | undefined;

		for (const [index, line] of lines.entries()) {
			const lineNumber = firstLine + index;
			const node = siblings.find(
				({ position }) =>
					position!.start.line <= lineNumber &&
					lineNumber <= position!.end.line
			);
			const parsedLine =
				node?.value?.split('\n')[
					lineNumber - node.position!.start.line
				];

			if (parsedLine?.trimEnd() !== line.trimEnd()) {
				lineProblem = node ? 'reindented-block' : 'split-block';
				break;
			}
		}

		if (lineProblem) {
			problems.set(region, { kind: lineProblem, position });
			continue;
		}

		const following = last.parent.children![last.index + 1];

		if (
			!continuesIntoNext &&
			(extendsPastFragment ||
				(endsInContinuingBlock(fragment.node.value) &&
					following?.position?.start.line ===
						last.node.position!.end.line + 1))
		) {
			problems.set(region, { kind: 'open-block', position });
		}
	}

	return [...problems].map(([region, problem]) => ({ region, problem }));
}

type PrintedBlock = {
	// The Markdown containers around the block, from the root
	containers: string;
	index: number;
	node: AST.Node;
	parent: AST.Node;
};

/**
 * Locates a fragment’s start in the original Markdown. Layout can move an HTML
 * block’s start column to steer Prettier’s printer.
 */
function locateFragment(
	decisions: RegionDecisions,
	fragment: Regions.Fragment
): AST.Point | undefined {
	const offset = fragment.node.position?.start.offset;

	return offset === undefined
		? /* v8 ignore next -- @preserve */ undefined
		: locateOffset(decisions.documentRegions.document, offset);
}

/**
 * Lists the HTML blocks of a reparsed trial print in document order, with their
 * place among their parent’s children and the containers around them.
 */
function listPrintedBlocks(
	node: AST.Node,
	containers = 'root',
	blocks: PrintedBlock[] = []
): PrintedBlock[] {
	for (const [index, child] of (node.children ?? []).entries()) {
		if (
			child.type === 'html' &&
			child.position &&
			CONTAINER_TYPES.has(node.type)
		) {
			blocks.push({ containers, index, node: child, parent: node });
		}

		listPrintedBlocks(
			child,
			child.type === 'blockquote' || child.type === 'listItem'
				? `${containers}/${child.type}`
				: containers,
			blocks
		);
	}

	return blocks;
}

/**
 * Returns the path of Markdown container kinds from the root to this container.
 */
function listSourceContainers(container: Regions.Container): string {
	return container.parent
		? `${listSourceContainers(container.parent)}/${container.kind}`
		: container.kind;
}

/**
 * Reports each accepted region at its first unprotected, surviving fragment
 * when the trial print has no markers to locate it.
 */
export function listUnmarkableRegions(
	decisions: RegionDecisions
): Array<{ problem: Rejection; region: Regions.Region }> {
	const problems = new Map<Regions.Region, Rejection>();

	for (const fragment of listCheckedFragments(decisions)) {
		const region = findFragmentRegion(decisions, fragment);

		if (!problems.has(region)) {
			problems.set(region, {
				kind: 'unmarkable',
				/* v8 ignore start -- @preserve */
				position:
					locateFragment(decisions, fragment) ?? region.position,
				/* v8 ignore stop -- @preserve */
			});
		}
	}

	return [...problems].map(([region, problem]) => ({ region, problem }));
}

/**
 * Writes a fragment’s index in bijective numeration with the free sentinel
 * characters as digits, so a single character gives distinct runs.
 */
function encodeSentinel(index: number, digits: ReadonlyArray<string>): string {
	let sentinel = '';

	for (
		let rest = index + 1;
		rest > 0;
		rest = Math.floor((rest - 1) / digits.length)
	) {
		sentinel = digits[(rest - 1) % digits.length]! + sentinel;
	}

	return sentinel;
}

/**
 * Lists surviving, unprotected fragments in source order, from accepted regions
 * by default or from rejected regions when requested.
 */
function listCheckedFragments(
	decisions: RegionDecisions,
	isRejected = false
): Regions.Fragment[] {
	const rejected = listRejectedNodes(decisions);

	return decisions.documentRegions.document.fragments.filter(
		({ node, protection }) =>
			!protection &&
			rejected.has(node) === isRejected &&
			!decisions.removedNodes.has(node)
	);
}
