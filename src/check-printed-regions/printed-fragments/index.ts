import type {
	LayoutProblem,
	RegionDecisions,
} from '../../decide-regions/index.ts';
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
	isInReferenceLabel: boolean;
	tag: AST.Node;
};

// Only the first line’s check depends on the inline tag’s position.
type PrintedParagraph = {
	first: { hasPrefixes: boolean; text: string };
	hasUnsafeContinuation: boolean;
};

export type RoleSentinels = {
	markers: ReadonlyMap<AST.Node, string>;
	paragraphStartSuffix: string;
};

// These Markdown nodes have blocks as children.
const CONTAINER_TYPES: ReadonlySet<string | undefined> = new Set([
	'blockquote',
	'list',
	'listItem',
	'root',
]);

// GFM allows vertical tabs and form feeds in table delimiter rows. Prettier’s
// Markdown parser reads those lines as paragraph text.
const GFM_ONLY_DELIMITER_ROW_PATTERN =
	/^(?=.*[\v\f])[\t ]*\|?[\t\v\f ]*:?-+:?[\t\v\f ]*(?:\|[\t\v\f ]*:?-+:?[\t\v\f ]*)*\|?[\t\v\f ]*$/;

// These inline nodes can contain a code span or an image.
const INLINE_CONTAINER_TYPES: ReadonlySet<string | undefined> = new Set([
	'delete',
	'emphasis',
	'link',
	'strong',
]);

const PARAGRAPH_START_SUFFIX = '\0';

// Use characters that Prettier prints at zero width for sentinels. These
// include control characters other than tabs and line breaks, and diacritics in
// the Combining Diacritical Marks block.
const SENTINEL_CHARACTERS = [
	// Each pair gives a range’s first code point and length.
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
		// Indentation can follow a fragment’s sentinel before its text.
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
 * Finds accepted regions where the trial print changes the Markdown role of
 * inline HTML or disrupts a reference label, heading, or paragraph.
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
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	const inlineStarts = indexInlineHTML(formattedRoot);
	const changes = new Map<Regions.Region, LayoutProblem>();
	// Reuse each paragraph’s layout details and hard break count across tags.
	const paragraphs = new Map<AST.Node, PrintedParagraph>();
	const hardBreaks = new Map<AST.Node, number>();

	for (const fragment of listCheckedFragments(decisions)) {
		const region = findFragmentRegion(decisions, fragment);
		const offset = offsets.get(fragment.node);

		if (fragment.isBlock || changes.has(region)) {
			continue;
		}

		const inline =
			offset === undefined ? undefined : inlineStarts.get(offset);

		// Even changing quotes in a tag can turn bracketed text into a shortcut
		// or collapsed reference link. Inside an existing label, a break in the
		// HTML can change an attribute value or keep the label from matching
		// its definition on the next pass.
		if (
			!inline ||
			inline.isInReferenceLabel !== fragment.isInReferenceLabel ||
			(fragment.isInReferenceLabel && inline.tag.value!.includes('\n')) ||
			(fragment.block?.type === 'heading' &&
				(inline.block.type !== 'heading' ||
					inline.block.position!.start.line !==
						inline.block.position!.end.line ||
					inline.tag.value !== fragment.node.value))
		) {
			changes.set(region, {
				kind: 'unsafe-layout',
				/* v8 ignore start -- @preserve */
				position:
					locateFragment(decisions, fragment) ?? region.position,
				/* v8 ignore stop -- @preserve */
			});
		} else if (
			fragment.block?.type === 'paragraph' &&
			(changesParagraph(
				inline,
				text,
				paragraphStarts.get(fragment.block),
				offsets.get(fragment.block),
				paragraphs
			) ||
				countHardBreaks(inline.block, hardBreaks) >
					countHardBreaks(fragment.block, hardBreaks))
		) {
			changes.set(region, {
				kind: 'unsafe-layout',
				position: region.position,
			});
		}
	}

	return [...changes].map(([region, problem]) => ({ region, problem }));
}

/**
 * Checks whether the trial print could change the paragraph’s structure or how
 * Prettier indents it on the next pass.
 */
function changesParagraph(
	inline: InlineHTML,
	text: string,
	start: number | undefined,
	end: number | undefined,
	paragraphs: Map<AST.Node, PrintedParagraph>
): boolean {
	const printedEnd = inline.block.position!.end.offset!;

	return (
		inline.block.type !== 'paragraph' ||
		start === undefined ||
		!startsAtBoundary(inline, text, start) ||
		end === undefined ||
		printedEnd > end ||
		/[^\t ]/.test(text.slice(printedEnd, end)) ||
		hasUnsafeParagraphLine(text, inline, paragraphs)
	);
}

/**
 * Counts hard line breaks throughout a Markdown paragraph. Changing a tag’s
 * width can create a hard break by wrapping just after a literal backslash.
 */
function countHardBreaks(
	paragraph: AST.Node,
	counts: Map<AST.Node, number>
): number {
	let count = counts.get(paragraph);

	if (count === undefined) {
		count = 0;
		const pending = [paragraph];

		for (const node of pending) {
			if (node.type === 'break') {
				count += 1;
			}

			// A node can have more children than `push` accepts in one call.
			for (const child of node.children ?? []) {
				pending.push(child);
			}
		}

		counts.set(paragraph, count);
	}

	return count;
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
 * Maps offsets in the trial print to inline HTML and its Markdown context.
 */
function indexInlineHTML(
	node: AST.Node,
	containers: ReadonlyArray<AST.Node> = [],
	nodes = new Map<number | undefined, InlineHTML>(),
	parentBlock = node,
	isInReferenceLabel = false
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
				isInReferenceLabel,
				tag: child,
			});
		}

		indexInlineHTML(
			child,
			child.type === 'blockquote' || child.type === 'listItem'
				? [...containers, child]
				: containers,
			nodes,
			block,
			isInReferenceLabel ||
				(child.type === 'linkReference' && !isFullReference(child))
		);
	}

	return nodes;
}

/**
 * Checks for HTML block starts in GFM, delimiter rows that only GFM reads, and
 * missing container prefixes after breaks in prose.
 */
function hasUnsafeParagraphLine(
	text: string,
	{ block, containers, tag }: InlineHTML,
	paragraphs: Map<AST.Node, PrintedParagraph>
): boolean {
	let paragraph = paragraphs.get(block);

	if (!paragraph) {
		const [first, ...later] = readLinesFromContentEdge(
			text,
			block,
			containers
		)!;
		const start = block.position!.start.offset!;
		const lineBreaks = [
			...text.slice(start, block.position!.end.offset).matchAll(/\n/g),
		].map(({ index }) => start + index);

		// Prettier can omit list indentation when wrapping prose and restore it
		// on the next pass. Lines after literal breaks can stay unindented.
		paragraph = {
			first: first!,
			hasUnsafeContinuation: later.some((line, index) =>
				line.hasPrefixes
					? canInterruptParagraph(line.text, 'gfm') ||
						GFM_ONLY_DELIMITER_ROW_PATTERN.test(line.text)
					: !isInLiteralText(text, block, lineBreaks[index]!)
			),
		};
		paragraphs.set(block, paragraph);
	}

	const { first, hasUnsafeContinuation } = paragraph;

	if (hasUnsafeContinuation) {
		return true;
	}

	if (tag.position!.start.line !== block.position!.start.line) {
		return false;
	}

	const suffix = text
		.slice(tag.position!.start.offset, block.position!.end.offset)
		.split('\n', 1)[0]!;

	return (
		startsGFMOnlyHTMLBlock(suffix) &&
		first.hasPrefixes &&
		first.text.trimStart() === suffix &&
		startsGFMOnlyHTMLBlock(first.text)
	);
}

/**
 * Checks whether Prettier preserves a break inside a code span, image, link
 * destination, or link title. Shortcut and collapsed reference labels wrap as
 * prose, even inside code spans.
 */
function isInLiteralText(
	text: string,
	node: AST.Node,
	offset: number
): boolean {
	const child = node.children!.find(
		({ position }) =>
			position!.start.offset! <= offset && offset < position!.end.offset!
	);

	if (!child) {
		// Past the label, a link has only its destination and title.
		let labelEnd = node.position!.start.offset! + 1;

		for (const { position } of node.children!) {
			labelEnd = Math.max(labelEnd, position!.end.offset!);
		}

		return (
			node.type === 'link' &&
			offset > labelEnd &&
			text.startsWith('](', labelEnd)
		);
	}

	// Prettier prints an image’s description from the source, so a break
	// anywhere in an image stays as written.
	return (
		child.type === 'image' ||
		child.type === 'imageReference' ||
		child.type === 'inlineCode' ||
		((INLINE_CONTAINER_TYPES.has(child.type) || isFullReference(child)) &&
			isInLiteralText(text, child, offset))
	);
}

/**
 * Recognizes a reference link with a separate, nonempty label after its text.
 */
function isFullReference(node: AST.Node): boolean {
	return (
		node.type === 'linkReference' &&
		(node as { referenceType?: unknown }).referenceType === 'full'
	);
}

/**
 * Finds accepted regions where a fragment fails to keep its text, container, or
 * boundaries as a single HTML block in the trial print.
 */
export function findChangedBlocks(
	decisions: RegionDecisions,
	formattedRoot: AST.Node,
	{ offsets, text }: { offsets: ReadonlyMap<AST.Node, number>; text: string }
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	const blocks = listPrintedBlocks(formattedRoot);
	const fragments = listCheckedFragments(decisions).filter(
		({ isBlock }) => isBlock
	);
	const absorbedAfter = new Map<AST.Node, number>();
	const problems = new Map<Regions.Region, LayoutProblem>();

	for (const fragment of fragments) {
		const region = findFragmentRegion(decisions, fragment);
		const offset = offsets.get(fragment.node);
		const hasProblem = problems.has(region);

		/* v8 ignore start -- @preserve */
		const position = locateFragment(decisions, fragment) ?? region.position;
		/* v8 ignore stop -- @preserve */

		if (offset === undefined) {
			if (!hasProblem) {
				problems.set(region, { kind: 'unsafe-layout', position });
			}
			continue;
		}

		// Each line of the fragment occupies one line in the trial print.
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
		// block that absorbed it falls back.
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
		// The parsed block can include the line feed that ends this fragment.
		const extendsPastFragment =
			last !== undefined && last.node.position!.end.offset! > end + 1;

		// Defer checks on absorbed fragments even if an earlier problem already
		// requires this region to fall back.
		if (extendsPastFragment) {
			absorbedAfter.set(last.node, end);
		}

		if (hasProblem) {
			continue;
		}

		if (!first || !last) {
			problems.set(region, { kind: 'unsafe-layout', position });
			continue;
		}

		if (first !== last) {
			problems.set(region, { kind: 'unsafe-layout', position });
			continue;
		}

		if (first.containers !== listSourceContainers(fragment.container)) {
			problems.set(region, { kind: 'unsafe-layout', position });
			continue;
		}

		const firstLine = text.slice(0, offset).split('\n').length;

		if (first.node.position!.start.line !== firstLine) {
			problems.set(region, { kind: 'unsafe-layout', position });
			continue;
		}

		const parsedLines = first.node.value!.split('\n');

		if (
			lines.some(
				(line, index) =>
					parsedLines[index]?.trimEnd() !== line.trimEnd()
			)
		) {
			problems.set(region, { kind: 'unsafe-layout', position });
			continue;
		}

		const following = first.parent.children![first.index + 1];

		if (
			extendsPastFragment ||
			(endsInContinuingBlock(fragment.node.value) &&
				following?.position?.start.line ===
					first.node.position!.end.line + 1)
		) {
			problems.set(region, { kind: 'unsafe-layout', position });
		}
	}

	return [...problems].map(([region, problem]) => ({ region, problem }));
}

type PrintedBlock = {
	// The path lists the enclosing Markdown containers starting at the root.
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
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	const problems = new Map<Regions.Region, LayoutProblem>();

	for (const fragment of listCheckedFragments(decisions)) {
		const region = findFragmentRegion(decisions, fragment);

		if (!problems.has(region)) {
			problems.set(region, {
				kind: 'unsafe-layout',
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
 * Lists unprotected fragments in source order, from accepted regions by default
 * or from rejected regions when requested.
 */
function listCheckedFragments(
	decisions: RegionDecisions,
	isRejected = false
): Regions.Fragment[] {
	const rejected = listRejectedNodes(decisions);

	return decisions.documentRegions.document.fragments.filter(
		({ node, protection }) =>
			!protection && rejected.has(node) === isRejected
	);
}
