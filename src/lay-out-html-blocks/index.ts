import type { ParserOptions } from 'prettier';
import type { BlockReading } from '../markdown-html-blocks/index.ts';
import type { AST } from '../types/index.ts';
import findTagEnd from '../find-tag-end/index.ts';
import createHTMLFormatter from '../format-html/index.ts';
import {
	canInterruptParagraph,
	formsHTMLBlocks,
	needsCompleteTagLine,
	readHTMLBlocks,
} from '../markdown-html-blocks/index.ts';
import { getIgnoreCommentKind } from '../markdown-ignore/index.ts';
import {
	createLayoutError,
	reportUnsafeLayout,
} from '../report-error/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';
import createSkeletonFormatter, { isHTMLNode } from './format-skeleton.ts';

type FormattedBlock = { reading: BlockReading; value: string };

// GFM can recognize a list where Prettier reads a paragraph or heading.
export const PROSE_LIST_MARKER_PATTERN = /^(?:[*+-]|\d{1,9}[).])(?=[\t\n ]|$)/u;

/**
 * Formats a container’s HTML blocks together so their layout reflects the
 * elements they share. Checks all blocks before changing the tree and returns
 * the failures that can share a retry. Source and layout errors take precedence
 * over errors at sibling boundaries.
 */
export default async function layOutHTMLBlocks(
	scope: AST.BlockScope,
	options: ParserOptions
): Promise<Error[]> {
	const values = await formatFragments(scope, options);
	const { children } = scope;
	const failures: Error[] = [];
	const contentColumn = children[0]?.position?.start.column ?? 1;
	let boundary: AST.HTMLNode | undefined;
	let inList = scope.continuesList === true;

	for (const [index, node] of children.entries()) {
		const previous = children[index - 1];

		if (!isHTMLNode(node)) {
			// GFM can keep a list open across an adjacent line of text
			// or start one at a marker that Prettier reads as prose.
			const start = node.position?.start;

			if (
				node.type !== 'blockquote' &&
				node.type !== 'list' &&
				previous?.type === 'list' &&
				isAdjacent(previous, node)
			) {
				inList = true;
			} else if (start) {
				const marker =
					(node.type === 'paragraph' || node.type === 'heading') &&
					start.offset !== undefined &&
					PROSE_LIST_MARKER_PATTERN.exec(
						options.originalText.slice(
							start.offset,
							node.position!.end.offset
						)
					);

				if (marker) {
					const next = children[index + 1];
					const empty = /^[\t ]*$/.test(
						marker.input.slice(marker[0].length)
					);
					inList =
						!empty || next === undefined || isAdjacent(node, next);
				} else if (
					previous &&
					start.column <= contentColumn &&
					node.type !== 'code' &&
					!canContinueProse(node) &&
					!isAdjacent(previous, node)
				) {
					inList = false;
				}
			}

			continue;
		}

		const formatted = values.get(node);

		if (!formatted) {
			continue;
		}

		const { reading } = formatted;
		const source = readHTMLBlockText(node);
		const original = readHTMLBlocks(source);
		const next = children[index + 1];

		// A document or block quote can end an open block. A list item can’t.
		const canStayOpen = scope.endsOpenBlocks && !next;

		if (
			original.nonBlockLine !== undefined ||
			(previous !== undefined &&
				(canContinueProse(previous) || previous.type === 'paragraph') &&
				isAdjacent(previous, node) &&
				!canInterruptParagraph(source.split('\n', 1)[0]!, 'gfm')) ||
			// A narrower marker can be hidden in a preceding HTML block.
			(inList && source.startsWith('  ')) ||
			// When GFM might read the list as prose, keep only aligned
			// blocks that stay on one line. Changing line breaks or
			// indentation can hide a link definition inside raw HTML.
			(scope.ambiguousList === true &&
				(/^[\t ]|\n/.test(source) || formatted.value.includes('\n'))) ||
			!formsHTMLBlocks(reading, canStayOpen ? reading : original)
		) {
			// Reject the affected regions together so one retry can recheck the
			// boundaries between siblings.
			failures.push(createLayoutError(node));
		}

		if (
			reading.blockCount > 1 ||
			(reading.isInBlock && isHTMLNode(next) && isAdjacent(node, next))
		) {
			boundary ??= node;
		}
	}

	if (failures.length > 0) {
		return failures;
	}

	if (boundary) {
		reportUnsafeLayout(boundary);
	}

	for (const [node, { value }] of values) {
		node.value = value;
		scope.formattedNodes.add(node);
	}

	return failures;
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
		values.set(node, { reading: readHTMLBlocks(value), value });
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

/** Prettier can split these blocks from a paragraph that GFM keeps open. */
export function canContinueProse(node: AST.Node): boolean {
	return (
		node.type === 'footnoteDefinition' ||
		node.type === 'liquidNode' ||
		node.type === 'math'
	);
}

/**
 * Checks whether the next node starts no later than the line after this node
 * ends, so no blank line separates them.
 */
export function isAdjacent(node: AST.Node, next: AST.Node): boolean {
	const end = node.position?.end.line;
	const start = next.position?.start.line;

	return end !== undefined && start !== undefined && start <= end + 1;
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
