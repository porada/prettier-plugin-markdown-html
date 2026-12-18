import type { ParserOptions } from 'prettier';
import type { BlockReading } from '../markdown-html-blocks/index.ts';
import type { AST } from '../types/index.d.ts';
import findTagEnd from '../find-tag-end/index.ts';
import createHTMLFormatter from '../format-html/index.ts';
import {
	canInterruptParagraph,
	formsHTMLBlocks,
	needsCompleteTagLine,
	readHTMLBlocks,
	readTakenInHTML,
} from '../markdown-html-blocks/index.ts';
import {
	getIgnoreCommentKind,
	IGNORE_COMMENT_PATTERN,
} from '../markdown-ignore/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';
import createSkeletonFormatter, {
	hasSplitPreservedElement,
	isFragment,
	isHTMLNode,
} from './format-skeleton.ts';

type FormattedBlock = { reading: BlockReading; value: string };

/**
 * Formats a container’s HTML blocks together so their layout reflects the
 * elements they share. Checks all blocks before changing the tree. Source and
 * layout errors take precedence over errors at sibling boundaries.
 */
export default async function layOutHTMLBlocks(
	scope: AST.BlockScope,
	options: ParserOptions
): Promise<void> {
	const values = await formatFragments(scope, options);
	const { children } = scope;
	let boundary: AST.HTMLNode | undefined;

	for (const [index, node] of children.entries()) {
		if (!isHTMLNode(node)) {
			continue;
		}

		const formatted = values.get(node);

		if (!formatted) {
			continue;
		}

		const { reading } = formatted;
		const source = readHTMLBlockText(node);
		const original = readHTMLBlocks(source);
		const previous = children[index - 1];
		const next = children[index + 1];

		if (
			reading.isInBlock &&
			!original.isInBlock &&
			wouldAbsorbSiblings(scope, node, values)
		) {
			reportUnsafeLayout(node);
		}

		// A document or block quote can end an open block. A list item can’t.
		const canStayOpen = scope.endsOpenBlocks && !next;

		if (
			original.nonBlockLine !== undefined ||
			(previous?.type === 'paragraph' &&
				isAdjacent(previous, node) &&
				!canInterruptParagraph(source.split('\n', 1)[0]!, 'gfm')) ||
			!formsHTMLBlocks(reading, canStayOpen ? reading : original)
		) {
			reportUnsafeLayout(node);
		}

		if (
			reading.blockStarts.length > 1 ||
			(reading.isInBlock &&
				isHTMLNode(next) &&
				isPrintedOnNextLine(scope, node, next))
		) {
			boundary ??= node;
		}
	}

	if (boundary) {
		reportUnsafeLayout(boundary);
	}

	for (const [node, { value }] of values) {
		node.value = value;
		scope.formattedNodes.add(node);
	}
}

/**
 * Formats HTML blocks without changing the Markdown tree.
 */
export async function formatFragments(
	scope: AST.BlockScope,
	options: ParserOptions
): Promise<ReadonlyMap<AST.HTMLNode, FormattedBlock>> {
	const formattingOptions = getScopeOptions(scope, options);
	const format = createSkeletonFormatter(scope, formattingOptions);
	const broken = new Set<AST.HTMLNode>();
	let formatted = await format(broken);

	// Expand fragments whose first tag needs a line of its own.
	for (const [node, value] of formatted) {
		if (needsExpandedLayout(scope, node, value)) {
			broken.add(node);
		}
	}

	if (broken.size > 0) {
		formatted = await format(broken);
	}

	const values = new Map<AST.HTMLNode, FormattedBlock>();

	for (const [node, text] of formatted) {
		// Let Prettier print protected source and standalone ignore directives.
		if (
			scope.ignoredNodes.has(node) ||
			getIgnoreCommentKind(node) !== undefined
		) {
			continue;
		}

		const value = await joinFirstTag(text, formattingOptions);
		const reading = readHTMLBlocks(value);

		// Report a split in preserved text before checking adjacent blocks.
		if (
			reading.nonBlockLine === undefined &&
			hasSplitPreservedElement(value, reading.blockStarts, node)
		) {
			reportUnsafeLayout(node);
		}

		values.set(node, { reading, value });
	}

	return values;
}

/**
 * Narrows the formatting width by the Markdown container prefixes that precede
 * each line of the scope.
 */
function getScopeOptions(
	scope: Pick<AST.BlockScope, 'prefixWidth'>,
	options: ParserOptions
): ParserOptions {
	const { htmlFragmentPrintWidth, printWidth } = options;
	const width =
		typeof htmlFragmentPrintWidth === 'number'
			? htmlFragmentPrintWidth
			: printWidth;

	return {
		...options,
		htmlFragmentPrintWidth: undefined,
		printWidth: Math.max(width - scope.prefixWidth, 0),
	};
}

/**
 * Checks whether a fragment needs Prettier’s expanded layout because its first
 * tag shares a line with content, which would turn the block into a paragraph.
 */
function needsExpandedLayout(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	value: string
): boolean {
	if (scope.ignoredNodes.has(node) || !needsCompleteTagLine(value)) {
		return false;
	}

	const tagEnd = findTagEnd(value, 0);
	const lineEnd = value.indexOf('\n', tagEnd);

	return (
		tagEnd !== undefined &&
		/\S/.test(value.slice(tagEnd, lineEnd === -1 ? undefined : lineEnd))
	);
}

/**
 * Checks whether the next node starts no later than the line after this node
 * ends, so no blank line separates them.
 */
function isAdjacent(node: AST.Node, next: AST.Node): boolean {
	const end = node.position?.end.line;
	const start = next.position?.start.line;

	return end !== undefined && start !== undefined && start <= end + 1;
}

/**
 * Checks whether an open HTML block would change how later siblings are read.
 */
function wouldAbsorbSiblings(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	values: ReadonlyMap<AST.HTMLNode, FormattedBlock>
): boolean {
	let previous = node;

	for (const next of scope.children.slice(scope.children.indexOf(node) + 1)) {
		if (!isPrintedOnNextLine(scope, previous, next)) {
			return false;
		}

		if (
			!isFragment(scope, next) ||
			IGNORE_COMMENT_PATTERN.test(next.value)
		) {
			return true;
		}

		const reading = readTakenInHTML(
			/* v8 ignore next -- @preserve */
			values.get(next)?.value ?? readHTMLBlockText(next)
		);

		if (reading !== 'continues') {
			return reading === 'splits';
		}

		previous = next;
	}

	return false;
}

/**
 * Checks whether Prettier’s Markdown printer always puts a sibling on the line
 * right after an HTML node: in an item it prints tight, or as an HTML block on
 * the next line. The role check finds other Markdown printed there.
 */
function isPrintedOnNextLine(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	next: AST.Node
): boolean {
	return (
		scope.isPrintedTight || (next.type === 'html' && isAdjacent(node, next))
	);
}

/**
 * Keeps the first tag of a block on one physical line when GFM recognizes the
 * block only by a complete tag on its first line.
 */
async function joinFirstTag(
	value: string,
	options: ParserOptions
): Promise<string> {
	if (!needsCompleteTagLine(value)) {
		return value;
	}

	const tagEnd = findTagEnd(value, 0);
	const firstLineEnd = value.indexOf('\n');

	if (tagEnd === undefined || firstLineEnd === -1 || tagEnd <= firstLineEnd) {
		return value;
	}

	let joined = joinTagLines(value.slice(0, tagEnd));

	// Prettier can break a formatted attribute value, such as a style, across
	// lines. It prints that value on one line when the tag fits. A line break
	// that remains belongs to the value, and the block check rejects the tag.
	if (joined.includes('\n')) {
		const formatHTML = createHTMLFormatter({
			...options,
			printWidth: Number.MAX_SAFE_INTEGER,
		});
		const formatted = await formatHTML(value.slice(0, tagEnd));

		joined = joinTagLines(formatted.slice(0, findTagEnd(formatted, 0)));
	}

	return joined.replace(/ (?=>$)/, '') + value.slice(tagEnd);
}

/**
 * Collapses runs of whitespace outside quoted attribute values to one space.
 */
function joinTagLines(tag: string): string {
	let joined = '';
	let quote: string | undefined;

	for (const character of tag) {
		if (quote) {
			joined += character;
			quote = character === quote ? undefined : quote;
		} else if (/\s/.test(character)) {
			joined += joined.endsWith(' ') ? '' : ' ';
		} else {
			joined += character;
			quote =
				character === '"' || character === "'" ? character : undefined;
		}
	}

	return joined;
}
