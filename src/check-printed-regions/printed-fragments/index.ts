import type { RegionDecisions, Rejection } from '../../decide-regions/index.ts';
import type { AST, Regions } from '../../types/index.d.ts';
import {
	findFragmentRegion,
	listRejectedNodes,
} from '../../decide-regions/index.ts';
import {
	endsInContinuingBlock,
	startsGFMOnlyHTMLBlock,
} from '../../markdown-html-blocks/index.ts';
import { locateOffset } from '../../read-raw-html/index.ts';
import { readLinesFromContentEdge } from '../../slice-markdown-source/index.ts';

type LeadingHTML = {
	containers: ReadonlyArray<AST.Node>;
	paragraph: AST.Node;
};

// Markdown nodes whose children are blocks
const CONTAINER_TYPES: ReadonlySet<string | undefined> = new Set([
	'blockquote',
	'list',
	'listItem',
	'root',
]);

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

const SENTINEL_PATTERN = new RegExp(`[${SENTINEL_CHARACTERS.join('')}]`, 'gu');

/**
 * Marks surviving, unprotected fragments in accepted and rejected regions.
 * Returns an empty map when no usable marker characters remain.
 */
export function createRoleSentinels(
	decisions: RegionDecisions,
	excluded: ReadonlySet<string> = new Set()
): Map<AST.Node, string> {
	const { source } = decisions.documentRegions.document;
	const used = new Set(source.match(SENTINEL_PATTERN));
	const digits = SENTINEL_CHARACTERS.filter(
		(character) => !used.has(character) && !excluded.has(character)
	);
	const sentinels = new Map<AST.Node, string>();

	if (digits.length === 0) {
		return sentinels;
	}

	for (const [index, { node }] of [
		...listCheckedFragments(decisions),
		...listCheckedFragments(decisions, true),
	].entries()) {
		sentinels.set(node, encodeSentinel(index, digits));
	}

	return sentinels;
}

/**
 * Locates fragments and removes recognized markers from the trial print.
 * Reports ambiguous characters to exclude from the next attempt.
 */
export function locateRoleSentinels(
	printed: string,
	sentinels: ReadonlyMap<AST.Node, string>
): {
	ambiguous: Set<string>;
	offsets: Map<AST.Node, number>;
	text: string;
} {
	const nodes = new Map(
		[...sentinels].map(([node, sentinel]) => [sentinel, node])
	);
	const offsets = new Map<AST.Node, number>();
	const ambiguous = new Set<string>();
	const digits = new Set<string>();

	for (const sentinel of sentinels.values()) {
		for (const digit of sentinel) {
			digits.add(digit);
		}
	}

	let text = '';
	let offset = 0;

	for (const match of printed.matchAll(
		new RegExp(`[${[...digits].join('')}]+`, 'gu')
	)) {
		const node = nodes.get(match[0]);

		if (!node || offsets.has(node)) {
			for (const character of match[0]) {
				ambiguous.add(character);
			}

			continue;
		}

		text += printed.slice(offset, match.index);
		offset = match.index + match[0].length;
		// Indentation can follow the sentinel, before the fragment’s text
		offsets.set(
			node,
			text.length + /^[\t ]*/.exec(printed.slice(offset))![0].length
		);
	}

	return { ambiguous, offsets, text: text + printed.slice(offset) };
}

/**
 * Finds accepted regions where Prettier loses an inline HTML node on reparse or
 * GFM reads the leading HTML in a printed paragraph as a block.
 */
export function findChangedRoles(
	decisions: RegionDecisions,
	formattedRoot: AST.Node,
	{ offsets, text }: { offsets: ReadonlyMap<AST.Node, number>; text: string }
): Array<{ problem: Rejection; region: Regions.Region }> {
	const inlineStarts = indexInlineHTML(formattedRoot);
	const changes = new Map<Regions.Region, Rejection>();

	for (const fragment of listCheckedFragments(decisions)) {
		const region = findFragmentRegion(decisions, fragment);
		const offset = offsets.get(fragment.node);

		if (fragment.isBlock || changes.has(region)) {
			continue;
		}

		let kind: 'changed-role' | 'paragraph-block';

		if (offset === undefined || !inlineStarts.has(offset)) {
			kind = 'changed-role';
		} else {
			const leading = inlineStarts.get(offset);

			if (!leading || !startsGFMParagraphBlock(text, offset, leading)) {
				continue;
			}

			kind = 'paragraph-block';
		}

		changes.set(region, {
			kind,
			/* v8 ignore start -- @preserve */
			position: locateFragment(decisions, fragment) ?? region.position,
			/* v8 ignore stop -- @preserve */
		});
	}

	return [...changes].map(([region, problem]) => ({ region, problem }));
}

/**
 * Indexes inline HTML by its offset in the trial print. Entries at paragraph
 * starts also record the surrounding containers.
 */
function indexInlineHTML(
	node: AST.Node,
	containers: ReadonlyArray<AST.Node> = [],
	nodes = new Map<number | undefined, LeadingHTML | undefined>()
): typeof nodes {
	for (const child of node.children ?? []) {
		if (child.type === 'html' && !CONTAINER_TYPES.has(node.type)) {
			const offset = child.position?.start.offset;
			nodes.set(
				offset,
				node.type === 'paragraph' &&
					offset === node.position?.start.offset
					? { containers, paragraph: node }
					: undefined
			);
		}

		indexInlineHTML(
			child,
			child.type === 'blockquote' || child.type === 'listItem'
				? [...containers, child]
				: containers,
			nodes
		);
	}

	return nodes;
}

/**
 * Checks whether GFM alone reads the paragraph’s first line as an HTML block,
 * accounting for indentation and task checkboxes.
 */
function startsGFMParagraphBlock(
	text: string,
	offset: number,
	{ containers, paragraph }: LeadingHTML
): boolean {
	if (!startsGFMOnlyHTMLBlock(text.slice(offset).split('\n', 1)[0]!)) {
		return false;
	}

	const [line] = readLinesFromContentEdge(
		text,
		paragraph,
		containers,
		() => Number.POSITIVE_INFINITY
	)!;

	return line!.hasPrefixes && startsGFMOnlyHTMLBlock(line!.text);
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
