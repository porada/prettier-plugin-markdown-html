import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import type { SkeletonFormatter } from './format-skeleton.ts';
import findTagEnd from '../find-tag-end/index.ts';
import formatHTML from '../format-html/index.ts';
import {
	endsInContinuingBlock,
	findBlockStartLines,
	findNonBlockLine,
	isHTMLBlockSequence,
	needsCompleteTagLine,
	readTakenInHTML,
} from '../markdown-html-blocks/index.ts';
import { IGNORE_COMMENT_PATTERN } from '../markdown-ignore/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';
import createSkeletonFormatter, {
	findSplitPreservedElement,
	isFragment,
	isHTMLNode,
} from './format-skeleton.ts';

const TAKEN_IN_CONSEQUENCES: Record<TakenInContent, string> = {
	'html': 'end partway through an HTML block that follows',
	'ignore-comment':
		'include the Prettier ignore comment that follows. Add a blank line before the comment. Keep any `>` quote markers on that line',
	'markdown': 'include the Markdown that follows',
};

// Content after a fragment that a block left open would change
type TakenInContent = 'html' | 'ignore-comment' | 'markdown';

/**
 * Formats the HTML blocks of one Markdown container together, so each
 * fragment’s layout reflects the raw HTML elements it shares with the others.
 * Returns the container’s children.
 */
export default async function layOutHTMLBlocks(
	scope: AST.BlockScope,
	options: ParserOptions
): Promise<AST.Node[]> {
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
	const children = [...scope.children];
	const values = new Map<AST.HTMLNode, string>();

	for (const node of fragments) {
		if (scope.ignoredNodes.has(node)) {
			continue;
		}

		values.set(
			node,
			await finishFragment(node, formatted.get(node)!, formattingOptions)
		);
	}

	for (const [node, value] of values) {
		checkBlockEnd(scope, node, values);
		checkHTMLBlocks(
			node,
			value,
			scope.endsOpenBlocks && scope.children.at(-1) === node
		);
	}

	checkBlockBoundaries(scope, values);

	for (const [node, value] of values) {
		node.value = value;
		scope.formattedNodes.add(node);
	}

	return children;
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
	const takenIn = findTakenInContent(scope, node, values);

	if (takenIn) {
		reportUnsafeLayout({
			position: node.position?.start,
			reason: `After formatting, this HTML block would remain open in GitHub Flavored Markdown and ${TAKEN_IN_CONSEQUENCES[takenIn]}.`,
		});
	}
}

/**
 * Narrows the formatting width by the Markdown container prefixes that precede
 * each line of the scope.
 */
export function getScopeOptions(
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
 * Identifies content that would change meaning if the formatted fragment’s HTML
 * block absorbed it. Distinguishes Markdown, ignore comments, and HTML split
 * across blocks. Returns `undefined` when their reading is preserved.
 */
function findTakenInContent(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	values: ReadonlyMap<AST.HTMLNode, string>
): TakenInContent | undefined {
	// If the source block already continues, it can’t absorb a new sibling here
	if (
		!endsInContinuingBlock(values.get(node)!) ||
		endsInContinuingBlock(readHTMLBlockText(node))
	) {
		return undefined;
	}

	return findTakenInSiblings(scope, node, values);
}

/**
 * Identifies the kind of content an open HTML block would absorb incorrectly.
 */
function findTakenInSiblings(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	values: ReadonlyMap<AST.HTMLNode, string>
): TakenInContent | undefined {
	let previous = node;

	for (const next of scope.children.slice(scope.children.indexOf(node) + 1)) {
		if (!isPrintedOnNextLine(scope, previous, next)) {
			return undefined;
		}

		if (!isFragment(scope, next)) {
			return 'markdown';
		}

		if (IGNORE_COMMENT_PATTERN.test(next.value)) {
			return 'ignore-comment';
		}

		const reading = readTakenInHTML(
			/* v8 ignore next -- @preserve */
			values.get(next) ?? readHTMLBlockText(next)
		);

		if (reading !== 'continues') {
			return reading === 'splits' ? 'html' : undefined;
		}

		previous = next;
	}

	return undefined;
}

/**
 * Adjusts a fragment’s formatted value so it keeps reading as HTML blocks.
 */
async function finishFragment(
	node: AST.HTMLNode,
	formatted: string,
	options: ParserOptions
): Promise<string> {
	const joined = await joinFirstTag(formatted, options);
	const aligned = alignBlockStarts(rejoinBrackets(joined));
	const splitElement = findSplitPreservedElement(aligned);

	// Let the block check report fragments that still contain ordinary Markdown
	if (splitElement !== undefined && findNonBlockLine(aligned) === undefined) {
		reportUnsafeLayout({
			position: node.position?.start,
			reason: `After formatting, the \`<${splitElement}>\` element would extend beyond its HTML block.`,
		});
	}

	return aligned;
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
			reportUnsafeLayout({
				position: node.position?.start,
				reason: 'After formatting, this HTML block would continue into the HTML block on the next line.',
			});
		}

		if (findBlockStartLines(value).length > 1) {
			reportUnsafeLayout({
				position: node.position?.start,
				reason: 'After formatting, Markdown would read this fragment as more than one HTML block.',
			});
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
 * Moves the later lines that start HTML blocks within a fragment to the content
 * edge, as for the first line of a fragment. A comment or similar token can end
 * its block on its first line, so the next line starts another block.
 */
function alignBlockStarts(value: string): string {
	const lines = value.split('\n');
	let index = findNonBlockLine(value);

	// Four columns of indentation would make this line a code block
	while (index !== undefined && index > 0) {
		const line = lines[index]!.trimStart();

		if (line === lines[index]) {
			break;
		}

		lines[index] = line;
		index = findNonBlockLine(lines.join('\n'));
	}

	for (const start of findBlockStartLines(lines.join('\n'))) {
		if (start > 0) {
			lines[start] = lines[start]!.trimStart();
		}
	}

	return lines.join('\n');
}

/**
 * Rejoins brackets that Prettier puts on lines of their own to the ends of
 * their tags where the HTML would otherwise stop reading as HTML blocks. A lone
 * `>` after a comment that ends its block can start a block quote.
 */
function rejoinBrackets(value: string): string {
	const lines = value.split('\n');
	let index = findNonBlockLine(value);

	while (index !== undefined && index > 0) {
		const bracket = /^[\t ]*(\/?>)$/.exec(lines[index]!)?.[1];

		if (!bracket) {
			break;
		}

		lines.splice(
			index - 1,
			2,
			lines[index - 1] +
				(bracket === '/>'
					? /* v8 ignore next -- @preserve */ ' />'
					: '>')
		);
		index = findNonBlockLine(lines.join('\n'));
	}

	return lines.join('\n');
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
	// that remains belongs to the value, and the block check rejects the tag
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
 * its container ends it.
 */
function checkHTMLBlocks(
	node: AST.HTMLNode,
	value: string,
	canStayOpen: boolean
): void {
	const source = readHTMLBlockText(node);

	// Prettier’s parser reads some HTML as a block that GitHub Flavored
	// Markdown reads as paragraph text
	if (!isHTMLBlockSequence(source, source)) {
		reportUnsafeLayout({
			position: node.position?.start,
			reason: 'GitHub Flavored Markdown reads this HTML as paragraph text. To start a block, put the first tag on its own line, separated from any preceding paragraph by a blank line.',
		});
	}

	// At the end of the document or block quote, an open HTML block has no more
	// Markdown to absorb. In a list item it can still change how the item reads
	const isOnlyLeftOpen = isHTMLBlockSequence(value, value);

	if (
		!isHTMLBlockSequence(value, source) &&
		/* v8 ignore start -- @preserve */
		!(isOnlyLeftOpen && canStayOpen)
		/* v8 ignore stop -- @preserve */
	) {
		reportUnsafeLayout({
			position: node.position?.start,
			// A block still forms, but its end condition has changed
			reason: isOnlyLeftOpen
				? /* v8 ignore next -- @preserve */ 'After formatting, this HTML block would remain open in GitHub Flavored Markdown.'
				: 'After formatting, GitHub Flavored Markdown would no longer recognize this as an HTML block, and some of its content would be interpreted as Markdown.',
		});
	}
}
