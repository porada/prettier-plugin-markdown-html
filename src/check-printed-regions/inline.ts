import type {
	LayoutDecisions,
	LayoutRejections,
} from '../decide-regions/index.ts';
import type { AST } from '../types/index.ts';
import type { Changes, InlineHTML, Trial } from './trial.ts';
import { isTaskParagraph } from '../lay-out-inline-html/index.ts';
import { walkMarkdown } from '../markdown-depth/index.ts';
import {
	canInterruptParagraph,
	startsGFMOnlyHTMLBlock,
} from '../markdown-html-blocks/index.ts';
import { isFullReference, listContainerNodes } from '../read-raw-html/index.ts';
import { readLinesFromContentEdge } from '../slice-markdown-source/index.ts';
import { couldDefineLink, findLabelTags } from './reference-definitions.ts';
import { describeChanges } from './trial.ts';

// Only the first line’s check depends on the inline tag’s position.
type PrintedParagraph = {
	first: { hasPrefixes: boolean; text: string };
	hasUnsafeContinuation: boolean;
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

/**
 * Finds accepted regions where the trial print changes the Markdown role of
 * inline HTML or disrupts a reference label, heading, or paragraph.
 */
export function findChangedRoles(
	decisions: LayoutDecisions,
	{
		inlineStarts,
		offsets,
		paragraphStarts,
		printedContinuations,
		sourceContinuations,
		text,
	}: Trial
): LayoutRejections {
	const changes: Changes = new Map();
	// Reuse each paragraph’s layout details and hard break count across tags.
	const paragraphs = new Map<AST.Node, PrintedParagraph>();
	const hardBreaks = new Map<AST.Node, number>();
	const { source } = decisions.document;
	const labelTags = findLabelTags(text, source);

	for (const fragment of decisions.checkedFragments) {
		const region = fragment.region!;

		if (fragment.isBlock || changes.has(region)) {
			continue;
		}

		const offset = offsets.get(fragment.node);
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
			changes.set(region, fragment);
			continue;
		}

		const { block, container } = fragment;

		if (block?.type !== 'paragraph') {
			continue;
		}

		// All tags in the same paragraph share its task and reference context.
		const changesContext =
			!paragraphs.has(inline.block) &&
			((container.kind === 'listItem' &&
				container.node.children[0] === block &&
				getTaskState(source, container.node) !==
					getTaskState(text, inline.container.node)) ||
				sourceContinuations.has(block.position!.start.line) ||
				printedContinuations.has(inline.block.position!.start.line) ||
				couldDefineLink(block, fragment, source) ||
				couldDefineLink(inline.block, inline, text));

		if (
			changesContext ||
			changesParagraph(
				inline,
				text,
				paragraphStarts.get(block),
				offsets.get(block),
				paragraphs
			) ||
			countHardBreaks(inline.block, hardBreaks) >
				countHardBreaks(block, hardBreaks)
		) {
			changes.set(region, undefined);
		}
	}

	return describeChanges(decisions.document, changes);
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
