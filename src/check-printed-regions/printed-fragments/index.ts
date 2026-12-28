import type {
	LayoutDecisions,
	LayoutProblem,
} from '../../decide-regions/index.ts';
import type { HTMLLocation } from '../../read-raw-html/index.ts';
import type { AST, Regions } from '../../types/index.ts';
import { isVerbatimComment } from '../../format-html/index.ts';
import { isVoidTag } from '../../html-tags/index.ts';
import { PROSE_LIST_MARKER_PATTERN } from '../../lay-out-html-blocks/index.ts';
import { isTaskParagraph } from '../../lay-out-inline-html/index.ts';
import { walkMarkdown } from '../../markdown-depth/index.ts';
import {
	canInterruptParagraph,
	endsInContinuingBlock,
	startsGFMOnlyHTMLBlock,
} from '../../markdown-html-blocks/index.ts';
import {
	createContainer,
	isFullReference,
	listContainerNodes,
	locateOffset,
	walkHTML,
} from '../../read-raw-html/index.ts';
import scanRawHTML from '../../scan-raw-html/index.ts';
import { readLinesFromContentEdge } from '../../slice-markdown-source/index.ts';

type InlineHTML = {
	block: AST.Node;
	container: Regions.Container;
	index: number;
	isInReferenceLabel: boolean;
	tag: AST.HTMLNode;
};

// Only the first line’s check depends on the inline tag’s position.
type PrintedParagraph = {
	first: { hasPrefixes: boolean; text: string };
	hasUnsafeContinuation: boolean;
};

export type RoleSentinels = {
	digits: string;
	markers: ReadonlyMap<AST.Node, string>;
	nodes: ReadonlyMap<string, AST.Node>;
	paragraphStartSuffix: string;
};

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

// Use characters that Prettier prints at zero width for sentinels. These
// include control characters other than tabs and line breaks, and diacritics in
// the Combining Diacritical Marks block.
const SENTINEL_CHARACTERS = [
	// Each pair gives a range’s first code point and length.
	[0x0, 32],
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

const SPLIT_BLOCK_PATTERN = /\$\$|\[\^|\{[%{]/u;

/**
 * Marks surviving, unprotected fragments and both ends of paragraphs containing
 * accepted fragments. A suffix separates the paragraph start from the first
 * fragment marker when the two would run together.
 */
export function createRoleSentinels(
	decisions: LayoutDecisions,
	excluded: ReadonlySet<string>
): RoleSentinels {
	const { fragments, source } = decisions.document;
	const used = new Set(source.match(SENTINEL_PATTERN));
	const [paragraphStartSuffix = '\0', ...digits] = SENTINEL_CHARACTERS.filter(
		(character) => !used.has(character) && !excluded.has(character)
	);
	const markers = new Map<AST.Node, string>();
	const nodes = new Map<string, AST.Node>();

	function mark(node: AST.Node): void {
		if (markers.has(node)) {
			return;
		}

		const marker = encodeSentinel(markers.size, digits);
		markers.set(node, marker);
		nodes.set(marker, node);

		if (node.type === 'paragraph') {
			nodes.set(marker + paragraphStartSuffix, node);
		}
	}

	if (digits.length > 0) {
		for (const { node, protection } of fragments) {
			if (!protection) {
				mark(node);
			}
		}

		for (const { block } of decisions.checkedFragments) {
			if (block?.type === 'paragraph') {
				mark(block);
			}
		}
	}
	// The first markers use each available digit once before combining them.
	return {
		markers,
		nodes,
		paragraphStartSuffix,
		digits: digits.slice(0, markers.size).join(''),
	};
}

/**
 * Locates fragments and removes recognized markers from the trial print.
 * Reports ambiguous characters to exclude from the next attempt.
 */
export function locateRoleSentinels(
	printed: string,
	{ digits, nodes, paragraphStartSuffix }: RoleSentinels
): {
	ambiguous: Set<string>;
	offsets: Map<AST.Node, number>;
	paragraphStarts: Map<AST.Node, number>;
	text: string;
} {
	const offsets = new Map<AST.Node, number>();
	const paragraphStarts = new Map<AST.Node, number>();
	const ambiguous = new Set<string>();
	let text = '';
	let offset = 0;

	for (const match of printed.matchAll(
		new RegExp(
			`[${digits}]+${paragraphStartSuffix}?|${paragraphStartSuffix}`,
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
	decisions: LayoutDecisions,
	{ inlineStarts, printedContinuations, sourceContinuations }: TrialIndex,
	{
		offsets,
		paragraphStarts,
		text,
	}: Pick<
		ReturnType<typeof locateRoleSentinels>,
		'offsets' | 'paragraphStarts' | 'text'
	>
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	const changes = new Map<Regions.Region, AST.Point>();
	// Reuse each paragraph’s layout details and hard break count across tags.
	const paragraphs = new Map<AST.Node, PrintedParagraph>();
	const hardBreaks = new Map<AST.Node, number>();
	const labelTags = findLabelTags(text, decisions.document.source);

	for (const fragment of decisions.checkedFragments) {
		const region = decisions.owners.get(fragment.node)!;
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
			(inline.tag.value !== fragment.source &&
				labelTags.has(inline.tag.position!.start.offset!)) ||
			(fragment.isInReferenceLabel && inline.tag.value.includes('\n')) ||
			(fragment.block?.type === 'heading' &&
				(inline.block.type !== 'heading' ||
					inline.block.position!.start.line !==
						inline.block.position!.end.line ||
					inline.tag.value !== fragment.node.value))
		) {
			changes.set(region, locateFragment(decisions, fragment, region));
		} else if (
			fragment.block?.type === 'paragraph' &&
			((!paragraphs.has(inline.block) &&
				fragment.container.kind === 'listItem' &&
				fragment.container.node.children[0] === fragment.block &&
				getTaskState(
					decisions.document.source,
					fragment.container.node
				) !== getTaskState(text, inline.container.node)) ||
				(!paragraphs.has(inline.block) &&
					(sourceContinuations.has(
						fragment.block.position!.start.line
					) ||
						printedContinuations.has(
							inline.block.position!.start.line
						) ||
						couldDefineLink(
							fragment.block,
							fragment,
							decisions.document.source
						) ||
						couldDefineLink(inline.block, inline, text))) ||
				changesParagraph(
					inline,
					text,
					paragraphStarts.get(fragment.block),
					offsets.get(fragment.block),
					paragraphs
				) ||
				countHardBreaks(inline.block, hardBreaks) >
					countHardBreaks(fragment.block, hardBreaks))
		) {
			changes.set(region, region.position);
		}
	}

	return describeChanges(changes);
}

/**
 * GFM can hide a definition in a paragraph, including after a checkbox. A
 * changed line break, destination, or title can affect links anywhere.
 */
function couldDefineLink(
	block: AST.Node,
	{ container, index }: Pick<HTMLLocation, 'container' | 'index'>,
	source: string
): boolean {
	const { end, start } = block.position!;
	const previous = container.node.children[index - 1];

	// Prettier can separate a paragraph from a definition even when
	// GFM reads its first line as the destination or title.
	if (
		(previous?.type === 'definition' ||
			previous?.type === 'footnoteDefinition') &&
		previous.position!.end.line + 1 === start.line &&
		(previous.children?.length === 0 ||
			/["'(]/.test(source[start.offset!]!))
	) {
		return true;
	}

	const raw = source.slice(start.offset, end.offset);

	// A later line of the paragraph can start another item or a definition.
	if (PROSE_LIST_MARKER_PATTERN.test(raw)) {
		return labels(raw).some((label) => isDefinition(raw, label.end));
	}

	if (!raw.startsWith('[') && !isTaskParagraph(container.node, block)) {
		return false;
	}

	const text = raw
		.replace(/^\[[ x]\][\t \v\f]+/i, '')
		.replace(/^[\t \v\f\n]+/, '');
	const label = labels(text).next().value;

	return label?.start === 0 && isDefinition(text, label.end);
}

function isDefinition(text: string, end: number): boolean {
	if (text[end] !== ':') {
		return false;
	}

	// A closing angle bracket followed immediately by text rules out
	// a bracketed destination. Two words without a title delimiter rule
	// out an ordinary one. Defer ambiguous cases to Prettier.
	const rest = text.slice(end + 1);
	return (
		!/^[\t \n]*<[^>\\\n]*>[^\t \n\v\f]/.test(rest) &&
		!/^[\t ]*[^<\t\n ][^\t\n ]*[\t ]+[^"'(\t\n\v\f ]/.test(rest)
	);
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
 * Finds possible tag starts in the trial print’s reference labels. GFM can
 * recognize definitions inside math and read labels across Prettier blocks.
 */
function findLabelTags(text: string, source: string): Set<number> {
	const tags = new Set<number>();
	const hasDefinition = [text, source].some(
		(input) =>
			input.includes(']:') &&
			labels(input).some(
				({ end, label }) => input[end] === ':' && label.includes('<')
			)
	);

	if (hasDefinition) {
		for (const { label, start } of labels(text)) {
			for (const tag of label.matchAll(/</g)) {
				tags.add(start + tag.index);
			}
		}
	}

	return tags;
}

/**
 * Yields possible reference labels and their offsets. Scans the raw text to
 * distinguish escaped brackets from label delimiters.
 */
function* labels(text: string) {
	let start = -1;

	// Matching an unclosed label all at once can exhaust the regex stack.
	for (const { 0: token, index } of text.matchAll(/\\[^]|[[\]]/g)) {
		if (token === '[') {
			start = index;
		} else if (token === ']' && start !== -1) {
			yield { end: index + 1, label: text.slice(start, index), start };
			start = -1;
		}
	}
}

/**
 * Returns the task’s checked state or `undefined` for an ordinary list item.
 * GFM can recognize a checkbox that Prettier treats as prose. A later `[x]` or
 * `[X]` on the first line can mark the task as checked, even inside HTML.
 */
function getTaskState(text: string, item: AST.Node): boolean | undefined {
	const { end, start } = item.position!;
	const line = text.slice(start.offset, end.offset).split('\n', 1)[0]!;

	return /^\S+[ \t\v\f]+\[[ x]\][ \t\v\f]/i.test(line)
		? /\[x\]/i.test(line)
		: undefined;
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

		for (const { node } of walkMarkdown(paragraph)) {
			if (node.type === 'break') {
				count += 1;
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
	{ block, container }: InlineHTML,
	text: string,
	start: number
): boolean {
	const printedStart = block.position!.start.offset!;

	if (printedStart < start) {
		return (
			/^\[[ x]\][\t ]+$/.test(text.slice(printedStart, start)) &&
			isTaskParagraph(container.node, block)
		);
	}

	return !/[^\t ]/.test(text.slice(start, printedStart));
}

/**
 * Templates, footnotes and display math can split a GFM definition across
 * Prettier blocks, even when a quote or list ends between them. Check each
 * run of nonblank lines once, regardless of Markdown container boundaries.
 */
function findDefinitionContinuations(source: string): Set<number> {
	const continuations = new Set<number>();

	if (!source.includes(']:') || !SPLIT_BLOCK_PATTERN.test(source)) {
		return continuations;
	}

	let line = 1;

	for (const run of source.split(/\n(?: {0,3}>)*[\t ]*\n/)) {
		const definition = labels(run).find(({ end }) =>
			isDefinition(run, end)
		);
		// The opening bracket of the definition itself can start a footnote.
		const split =
			definition &&
			SPLIT_BLOCK_PATTERN.test(run.slice(definition.start + 1));

		for (const { index } of run.matchAll(/\n/g)) {
			line++;

			if (split && index > definition.start) {
				continuations.add(line);
			}
		}

		line += 2;
	}

	return continuations;
}

type TrialIndex = {
	blocks: HTMLLocation[];
	inlineStarts: Map<number | undefined, InlineHTML>;
	printedContinuations: Set<number>;
	sourceContinuations: Set<number>;
};

/**
 * Indexes block and inline HTML together to share container boundaries.
 */
export function indexTrial(
	root: AST.RootNode,
	source: string,
	text: string
): TrialIndex {
	const blocks: HTMLLocation[] = [];
	const inlineStarts: TrialIndex['inlineStarts'] = new Map();

	for (const location of walkHTML(createContainer(root), 'trial')) {
		const { container, inline, isInReferenceLabel, node } = location;

		if (inline) {
			inlineStarts.set(node.position?.start.offset, {
				block: inline.node,
				container,
				index: inline.index,
				isInReferenceLabel,
				tag: node,
			});
		} else if (node.position) {
			blocks.push(location);
		}
	}
	return {
		blocks,
		inlineStarts,
		printedContinuations: findDefinitionContinuations(text),
		sourceContinuations: findDefinitionContinuations(source),
	};
}

/**
 * Checks for HTML block starts in GFM, delimiter rows that only GFM reads, and
 * missing container prefixes after breaks in prose.
 */
function hasUnsafeParagraphLine(
	text: string,
	{ block, container, tag }: InlineHTML,
	paragraphs: Map<AST.Node, PrintedParagraph>
): boolean {
	let paragraph = paragraphs.get(block);

	if (!paragraph) {
		const [first, ...later] = readLinesFromContentEdge(
			text,
			block,
			listContainerNodes(container)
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
 * Finds accepted regions whose HTML blocks change in the trial print. Includes
 * enclosing regions where moved or newly exposed tags can change which tags
 * pair on the next pass.
 */
export function findChangedBlocks(
	decisions: LayoutDecisions,
	{ blocks, printedContinuations, sourceContinuations }: TrialIndex,
	{ offsets, text }: { offsets: ReadonlyMap<AST.Node, number>; text: string }
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	const absorbedAfter = new Map<AST.Node, number>();
	const changes = new Map<Regions.Region, AST.Point>();
	// Distinct block quotes or list items can have the same container type.
	const containers = new Map<Regions.Region, Regions.Container>();
	let nextBlock = 0;
	const protectedBlocks: string[] = [];

	for (const fragment of decisions.document.fragments) {
		if (!fragment.isBlock) {
			continue;
		}

		// Protected blocks keep their source text and have no markers.
		if (fragment.protection) {
			protectedBlocks.push(fragment.node.value);
			continue;
		}

		const region = decisions.owners.get(fragment.node)!;
		const rejected = decisions.rejectedRegions.has(region);

		if (rejected && !region.parent) {
			continue;
		}

		const offset = offsets.get(fragment.node);

		if (offset === undefined) {
			if (!rejected && !changes.has(region)) {
				changes.set(
					region,
					locateFragment(decisions, fragment, region)
				);
			}
			continue;
		}

		const index = blocks.findIndex(
			({ node }) =>
				node.position!.start.offset! <= offset &&
				offset < node.position!.end.offset!
		);
		const first = blocks[index];

		// Prettier can expose a tag in Markdown text, even beside an inline tag
		// that already has a marker. Check intervening blocks while their
		// container is still open.
		let protectedIndex = 0;
		const exposed =
			index > nextBlock &&
			(region.parent !== undefined || fragment !== region.fragments[0]) &&
			blocks.slice(nextBlock, index).some(({ container, node }) => {
				// A new tag can merge with the start of an ignore range.
				if (node.value === protectedBlocks[protectedIndex]) {
					protectedIndex++;
					return false;
				}

				return (
					container.node.position!.end.offset! > offset &&
					hasUnpairedTags(node.value)
				);
			});

		// A tag before the first marker can pair with the enclosing element’s
		// closing tag, even if all tags in the merged block pair up.
		let moved = false;

		if (rejected && first && index >= nextBlock) {
			const prefix = text.slice(
				first.node.position!.start.offset,
				offset
			);
			moved =
				(/[^\t ]/.test(prefix) ||
					!sameContainers(fragment.container, first.container)) &&
				(hasUnpairedTags(prefix) || hasUnpairedTags(first.node.value));
		}

		if (first) {
			nextBlock = index + 1;
			protectedBlocks.length = 0;
		}

		if (exposed || moved) {
			// Reject the outermost region to avoid a retry for each parent.
			let outermost = region;

			while (outermost.parent) {
				outermost = outermost.parent;
			}

			if (
				!decisions.rejectedRegions.has(outermost) &&
				!changes.has(outermost)
			) {
				changes.set(
					outermost,
					locateFragment(decisions, fragment, outermost)
				);
			}
			continue;
		}

		if (rejected) {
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

		if (changes.has(region)) {
			continue;
		}

		const previous = containers.get(region);

		if (
			!first ||
			first !== last ||
			sourceContinuations.has(fragment.node.position!.start.line) ||
			printedContinuations.has(first.node.position!.start.line) ||
			(previous !== undefined && previous !== first.container) ||
			extendsPastFragment ||
			!matchesBlock(
				first,
				fragment,
				lines,
				text.slice(first.node.position!.start.offset, offset)
			)
		) {
			changes.set(region, locateFragment(decisions, fragment, region));
		} else {
			containers.set(region, first.container);
		}
	}

	return describeChanges(changes);
}

/**
 * Checks whether tags in a printed block might pair with tags outside it.
 */
function hasUnpairedTags(html: string): boolean {
	const open: string[] = [];
	const { state, tokens } = scanRawHTML(html);

	for (const token of tokens) {
		if (token.kind === 'opening-tag' && !isVoidTag(token.name)) {
			open.push(token.name);
		} else if (token.kind === 'closing-tag' && open.pop() !== token.name) {
			return true;
		}
	}

	return state !== undefined || open.length > 0;
}

/**
 * Checks that the fragment starts on the block’s first line and keeps its
 * container and text. The `display` directive must also match unless the
 * fragment starts with a closing tag or is a verbatim comment. An open block
 * needs a blank line before the next sibling.
 */
function matchesBlock(
	block: HTMLLocation,
	fragment: Regions.Fragment,
	lines: string[],
	prefix: string
): boolean {
	const { container, index, node } = block;

	if (
		!sameContainers(fragment.container, container) ||
		(fragment.tokens[0]?.kind !== 'closing-tag' &&
			getDisplayDirective(fragment) !== getDisplayDirective(block) &&
			!isVerbatimComment(fragment.source)) ||
		prefix.includes('\n')
	) {
		return false;
	}

	const parsed = node.value.split('\n');
	const next = container.node.children[index + 1];
	return (
		lines.every((line, i) => parsed[i]?.trimEnd() === line.trimEnd()) &&
		!(
			endsInContinuingBlock(fragment.node.value) &&
			next?.position?.start.line === node.position!.end.line + 1
		)
	);
}

/**
 * Returns the preceding comment’s `display` value, if any. A directive that
 * leaves a paragraph or list item can affect the next block.
 */
function getDisplayDirective({
	container,
	index,
}: HTMLLocation): string | undefined {
	const previous = container.node.children[index - 1];

	return previous?.type === 'html'
		? /^\s*<!--\s*display:\s*([a-z]+)\s*-->\s*$/.exec(previous.value!)?.[1]
		: undefined;
}

/**
 * Uses the fragment’s source offset to locate a notice in the original Markdown.
 */
function locateFragment(
	decisions: LayoutDecisions,
	fragment: Regions.Fragment,
	region: Regions.Region
): AST.Point {
	const offset = fragment.node.position?.start.offset;

	return offset === undefined
		? /* v8 ignore next -- @preserve */ region.position
		: locateOffset(decisions.document, offset);
}

/**
 * Compares container types from the inside out. Only roots lack parents.
 */
function sameContainers(
	source: Regions.Container,
	trial: Regions.Container
): boolean {
	return (
		source.kind === trial.kind &&
		(!source.parent || sameContainers(source.parent, trial.parent!))
	);
}

/**
 * Reports each accepted region at its first unprotected, surviving fragment
 * when the trial print has no markers to locate it.
 */
export function listUnmarkableRegions(
	decisions: LayoutDecisions
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	const changes = new Map<Regions.Region, AST.Point>();

	for (const fragment of decisions.checkedFragments) {
		const region = decisions.owners.get(fragment.node)!;

		if (!changes.has(region)) {
			changes.set(region, locateFragment(decisions, fragment, region));
		}
	}
	return describeChanges(changes);
}

/**
 * Reports one unsafe layout per region at the recorded source position.
 */
function describeChanges(
	changes: ReadonlyMap<Regions.Region, AST.Point>
): Array<{ problem: LayoutProblem; region: Regions.Region }> {
	return [...changes].map(([region, position]) => ({
		problem: { kind: 'unsafe-layout', position },
		region,
	}));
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
