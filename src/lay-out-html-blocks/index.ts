import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import type { SkeletonFormatter } from './format-skeleton.ts';
import findTagEnd from '../find-tag-end/index.ts';
import formatHTML from '../format-html/index.ts';
import {
	canInterruptParagraph,
	endsInContinuingBlock,
	findBlockStartLines,
	findNonBlockLine,
	isHTMLBlockSequence,
	needsCompleteTagLine,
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

/**
 * Formats the HTML blocks of one Markdown container together, so each
 * fragment’s layout reflects the raw HTML elements it shares with the others.
 */
export default async function layOutHTMLBlocks(
	scope: AST.BlockScope,
	options: ParserOptions
): Promise<void> {
	const values = await formatFragments(scope, options);

	for (const [node, value] of values) {
		checkBlockEnd(scope, node, values);
		checkHTMLBlocks(
			node,
			value,
			scope.endsOpenBlocks && scope.children.at(-1) === node,
			followsParagraph(scope, node)
		);
	}

	checkBlockBoundaries(scope, values);

	for (const [node, value] of values) {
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
): Promise<ReadonlyMap<AST.HTMLNode, string>> {
	const formatSkeleton = createSkeletonFormatter(scope);
	const formattingOptions = getScopeOptions(scope, options);
	const fragments = scope.children.filter((child) =>
		isFragment(scope, child)
	);

	const formatted = await layOutScope(
		scope,
		formatSkeleton,
		formattingOptions
	);
	const values = new Map<AST.HTMLNode, string>();

	for (const node of fragments) {
		// Let Prettier print protected source and standalone ignore directives.
		if (
			scope.ignoredNodes.has(node) ||
			getIgnoreCommentKind(node) !== undefined
		) {
			continue;
		}

		values.set(
			node,
			await finishFragment(node, formatted.get(node)!, formattingOptions)
		);
	}

	return values;
}

/**
 * Formats a scope’s skeleton. Fragments whose first tag would share a line with
 * content use Prettier’s expanded layout.
 */
async function layOutScope(
	scope: AST.BlockScope,
	formatSkeleton: SkeletonFormatter,
	options: ParserOptions
): Promise<ReadonlyMap<AST.HTMLNode, string>> {
	const brokenFragments = new Set<AST.HTMLNode>();
	const formatted = await formatSkeleton(scope, brokenFragments, options);

	for (const node of scope.children) {
		if (
			isFragment(scope, node) &&
			needsExpandedLayout(scope, node, formatted.get(node)!)
		) {
			brokenFragments.add(node);
		}
	}

	return brokenFragments.size > 0
		? formatSkeleton(scope, brokenFragments, options)
		: formatted;
}

/**
 * Rejects a newly open HTML block that would absorb later Markdown content.
 */
function checkBlockEnd(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	values: ReadonlyMap<AST.HTMLNode, string>
): void {
	// Formatting cannot make the block absorb a new sibling here if it already
	// continues in the source.
	if (
		endsInContinuingBlock(values.get(node)!) &&
		!endsInContinuingBlock(readHTMLBlockText(node)) &&
		wouldAbsorbSiblings(scope, node, values)
	) {
		reportUnsafeLayout(node);
	}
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
 * Checks whether a paragraph ends on the previous line in the same container.
 */
function followsParagraph(scope: AST.BlockScope, node: AST.HTMLNode): boolean {
	const previous = scope.children[scope.children.indexOf(node) - 1];

	return previous?.type === 'paragraph' && isAdjacent(previous, node);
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
	values: ReadonlyMap<AST.HTMLNode, string>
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
			values.get(next) ?? readHTMLBlockText(next)
		);

		if (reading !== 'continues') {
			return reading === 'splits';
		}

		previous = next;
	}

	return false;
}

/**
 * Tries to keep the first tag on one line when GFM requires it. Rejects layouts
 * that split a raw text or preformatted element across HTML blocks.
 */
async function finishFragment(
	node: AST.HTMLNode,
	formatted: string,
	options: ParserOptions
): Promise<string> {
	const value = await joinFirstTag(formatted, options);

	// Let the block check report any ordinary Markdown left in a fragment.
	if (
		hasSplitPreservedElement(value) &&
		findNonBlockLine(value) === undefined
	) {
		reportUnsafeLayout(node);
	}

	return value;
}

/**
 * Rejects printed fragments that split into multiple HTML blocks or continue
 * into an adjacent HTML sibling.
 */
function checkBlockBoundaries(
	scope: AST.BlockScope,
	values: ReadonlyMap<AST.HTMLNode, string>
): void {
	for (const [index, node] of scope.children.entries()) {
		if (!isHTMLNode(node)) {
			continue;
		}

		const value = values.get(node);

		if (value === undefined) {
			continue;
		}

		const next = scope.children[index + 1];

		if (
			isHTMLNode(next) &&
			endsInContinuingBlock(value) &&
			isPrintedOnNextLine(scope, node, next)
		) {
			reportUnsafeLayout(node);
		}

		if (findBlockStartLines(value).length > 1) {
			reportUnsafeLayout(node);
		}
	}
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
		const formatted = await formatHTML(value.slice(0, tagEnd), {
			...options,
			printWidth: Number.MAX_SAFE_INTEGER,
		});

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

/**
 * Reports an error unless the source and formatted HTML both form blocks in
 * GitHub Flavored Markdown. An open block must keep its end condition unless
 * its container ends it. If the block directly follows a paragraph, its first
 * source line must interrupt that paragraph in GFM.
 */
function checkHTMLBlocks(
	node: AST.HTMLNode,
	value: string,
	canStayOpen: boolean,
	isAfterParagraph: boolean
): void {
	const source = readHTMLBlockText(node);

	// Prettier’s parser reads some HTML as a block that GitHub Flavored
	// Markdown reads as paragraph text.
	if (
		!isHTMLBlockSequence(source, source) ||
		(isAfterParagraph &&
			!canInterruptParagraph(source.split('\n', 1)[0]!, 'gfm'))
	) {
		reportUnsafeLayout(node);
	}

	// At the end of a document or block quote, no Markdown remains for an open
	// HTML block to absorb. In a list item, leaving the block open can still
	// affect how the item is parsed.
	const isOnlyLeftOpen = isHTMLBlockSequence(value, value);

	if (
		!isHTMLBlockSequence(value, source) &&
		/* v8 ignore start -- @preserve */
		!(isOnlyLeftOpen && canStayOpen)
		/* v8 ignore stop -- @preserve */
	) {
		reportUnsafeLayout(node);
	}
}
