import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import formatHTML, { usesNativeHTML } from '../format-html/index.ts';
import { isVoidTag } from '../html-tags/index.ts';
import { startsHTMLBlock } from '../markdown-html-blocks/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';

const CLOSING_TAG_PATTERN = /^<\/([a-z][a-z0-9-]*)\s*>$/i;
const OPENING_TAG_PATTERN = /^<([a-z][a-z0-9-]*)(?=[\t\n\f\r />])/i;

/**
 * Formats inline tags on one line by default and keeps leading tags from
 * turning paragraphs into HTML blocks.
 */
export default async function layOutInlineHTML(
	fragments: ReadonlyArray<AST.Fragment>,
	layout: AST.InlineLayout | undefined,
	options: ParserOptions,
	formattedNodes: WeakSet<AST.Node>
): Promise<void> {
	const closingTags = new Map<string, string>();
	const singleLineOptions = getSingleLineOptions(options);

	for (const fragment of fragments) {
		const { blockType, node } = fragment;
		const formatted = await formatTag(
			fragment,
			node.value,
			singleLineOptions,
			closingTags
		);

		if (formatted !== undefined) {
			if (
				(blockType === 'heading' ||
					blockType === 'paragraph' ||
					blockType === 'tableCell') &&
				formatted.includes('\n')
			) {
				reportUnsafeLayout(node);
			}

			node.value = formatted;
			formattedNodes.add(node);
		}

		await keepLeadingTagInParagraph(fragment, layout, options);
	}
}

/**
 * Formats an opening or closing tag. Returns `undefined` for other HTML tokens,
 * which keep their source text.
 */
async function formatTag(
	fragment: AST.Fragment,
	html: string,
	options: ParserOptions,
	closingTags: Map<string, string>
): Promise<string | undefined> {
	const position = fragment.node.position?.start;
	const closingTagName = CLOSING_TAG_PATTERN.exec(html)?.[1];

	if (closingTagName) {
		return formatClosingTag(closingTagName, options, position, closingTags);
	}

	const tagName = OPENING_TAG_PATTERN.exec(html)?.[1];

	if (!tagName) {
		return undefined;
	}

	if (!canHaveContent(tagName, html)) {
		return formatHTML(html, options, position);
	}

	// An explicit closing tag lets Prettier format a complete element. The
	// closing tag check ignores case because Prettier may lowercase tag names.
	// Only the opening tag is kept.
	const closingTag = `</${tagName}>`;
	const formatted = await formatHTML(
		`${html}${closingTag}`,
		options,
		position
	);

	return formatted.toLowerCase().endsWith(closingTag.toLowerCase())
		? formatted.slice(0, -closingTag.length).trimEnd()
		: /* v8 ignore next -- @preserve */ undefined;
}

/**
 * Checks whether the tag is neither void nor self-closing.
 */
function canHaveContent(tagName: string, html: string): boolean {
	return !isVoidTag(tagName) && !html.endsWith('/>');
}

/**
 * Uses an empty element to get Prettier’s spelling of a closing tag.
 */
async function formatClosingTag(
	tagName: string,
	options: ParserOptions,
	position: AST.Point | undefined,
	closingTags: Map<string, string>
): Promise<string> {
	const cached = closingTags.get(tagName);

	if (cached !== undefined) {
		return cached;
	}

	const formatted = await formatHTML(
		`<${tagName}></${tagName}>`,
		options,
		position
	);
	const closingTag = formatted.slice(formatted.lastIndexOf('</')).trimEnd();

	if (usesNativeHTML(options)) {
		closingTags.set(tagName, closingTag);
	}

	return closingTag;
}

/**
 * Overrides HTML layout controls that can split a tag. An attribute value can
 * still contain a significant line break.
 */
function getSingleLineOptions(options: ParserOptions): ParserOptions {
	return {
		...options,
		bracketSameLine: true,
		htmlFragmentBracketSameLine: true,
		htmlFragmentPrintWidth: Number.POSITIVE_INFINITY,
		htmlFragmentSingleAttributePerLine: false,
		printWidth: Number.POSITIVE_INFINITY,
		singleAttributePerLine: false,
	};
}

/**
 * Keeps a leading tag with the following content or splits a standalone void
 * tag across lines. Reports a layout error if neither keeps the tag inline.
 */
async function keepLeadingTagInParagraph(
	fragment: AST.Fragment,
	layout: AST.InlineLayout | undefined,
	options: ParserOptions
): Promise<void> {
	const { node } = fragment;
	const separator = findSeparatorAfter(fragment.parent, node);

	if (
		!isLeadingNode(node, layout) ||
		!isAloneOnLine(node.value, separator, options)
	) {
		return;
	}

	if (separator?.type === 'whitespace') {
		lockSeparator(separator);

		return;
	}

	const tagName = OPENING_TAG_PATTERN.exec(node.value)?.[1];

	if (separator === undefined && tagName && isVoidTag(tagName)) {
		const broken = await formatHTML(
			node.value,
			getBrokenTagOptions(options),
			node.position?.start
		);

		// A single-line tag here would start an HTML block.
		if (broken.includes('\n')) {
			node.value = broken;

			return;
		}
	}

	reportUnsafeLayout(node);
}

/**
 * Requests one attribute per line and keeps the remaining HTML options.
 * Prettier splits tags with multiple attributes even if they fit on one line.
 */
function getBrokenTagOptions(options: ParserOptions): ParserOptions {
	return {
		...options,
		htmlFragmentSingleAttributePerLine: true,
		singleAttributePerLine: true,
	};
}

/**
 * Checks whether the inline node starts the paragraph’s first printed line. In
 * a task item’s first paragraph, the checkbox comes first.
 */
function isLeadingNode(
	node: AST.Node,
	layout: AST.InlineLayout | undefined
): boolean {
	return (
		layout !== undefined &&
		layout.paragraph.children?.[0] === node &&
		!isTaskParagraph(layout.container, layout.paragraph)
	);
}

/**
 * Checks whether a paragraph is the first child of a task list item.
 */
export function isTaskParagraph(
	container: AST.Node | undefined,
	paragraph: AST.Node
): boolean {
	return (
		container?.type === 'listItem' &&
		typeof (container as { checked?: unknown }).checked === 'boolean' &&
		container.children?.[0] === paragraph
	);
}

/**
 * Returns the next inline node, looking inside a following `sentence` node.
 */
function findSeparatorAfter(
	parent: AST.Node,
	node: AST.Node
): AST.Node | undefined {
	const siblings = parent.children!;
	const next = siblings[siblings.indexOf(node) + 1];

	return next?.type === 'sentence' ? next.children?.[0] : next;
}

/**
 * Checks whether the Markdown printer could leave a leading tag alone on a line
 * where it would start an HTML block.
 */
function isAloneOnLine(
	value: string,
	separator: AST.Node | undefined,
	options: ParserOptions
): boolean {
	const isLineEnd =
		separator === undefined ||
		(separator.type === 'break' &&
			/^[\t ]/.test(
				options.originalText.charAt(
					separator.position?.start.offset ?? -1
				)
			)) ||
		(separator.type === 'whitespace' &&
			(options.proseWrap === 'always' ||
				(options.proseWrap === 'preserve' &&
					separator.value?.includes('\n') === true)));

	return isLineEnd && !value.includes('\n') && startsHTMLBlock(value);
}

/**
 * Prevents a line break at the separator by printing it as literal text.
 */
function lockSeparator(separator: AST.Node): void {
	separator.type = 'text';
	separator.value = ' ';
}
