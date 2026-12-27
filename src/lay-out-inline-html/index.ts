import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.ts';
import createHTMLFormatter, { usesNativeHTML } from '../format-html/index.ts';
import { isVoidTag } from '../html-tags/index.ts';
import { startsHTMLBlock } from '../markdown-html-blocks/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';

const CLOSING_TAG_PATTERN = /^<\/([a-z][a-z0-9-]*)\s*>$/i;

const OPENING_TAG_PATTERN = /^<([a-z][a-z0-9-]*)(?=[\t\n\f\r />])/i;

/**
 * Formats inline tags on one line by default and adjusts leading tags
 * that could start HTML blocks. Reports whether a change could affect
 * wrapping at a different list width.
 */
export default async function layOutInlineHTML(
	nodes: ReadonlyArray<AST.HTMLNode>,
	layout: AST.InlineLayout | undefined,
	options: ParserOptions,
	formattedNodes: WeakSet<AST.Node>
): Promise<boolean> {
	const formatTag = createTagFormatter(options);
	let changed = false;
	let shortened = false;

	for (const node of nodes) {
		const formatted = await formatTag(node);

		if (formatted !== undefined) {
			if (formatted.includes('\n')) {
				reportUnsafeLayout(node);
			}

			changed ||= formatted !== node.value;
			shortened ||= formatted.length < node.value.length;
			node.value = formatted;
			formattedNodes.add(node);
		}
	}

	const [first] = nodes;

	if (
		first &&
		layout &&
		layout.paragraph.children?.[0] === first &&
		!isTaskParagraph(layout.container, layout.paragraph)
	) {
		const adjusted = await keepLeadingTagInParagraph(
			first,
			layout,
			options,
			shortened
		);

		// A tag alone in a paragraph uses the full HTML print width.
		return layout.paragraph.children.length > 1 && (adjusted || changed);
	}

	return changed;
}

/**
 * Formats tags on one line unless an attribute contains a significant line
 * break. Reuses closing tags only with Prettier’s own parser and printer.
 */
function createTagFormatter(options: ParserOptions) {
	const closingTags = new Map<string, string>();
	const formatHTML = createHTMLFormatter({
		...options,
		htmlFragmentBracketSameLine: true,
		htmlFragmentPrintWidth: Number.POSITIVE_INFINITY,
		htmlFragmentSingleAttributePerLine: false,
	});

	return async ({
		position,
		value,
	}: AST.HTMLNode): Promise<string | undefined> => {
		const closing = CLOSING_TAG_PATTERN.exec(value)?.[1];

		if (closing) {
			const cached = closingTags.get(closing);

			if (cached !== undefined) {
				return cached;
			}

			// Use an empty element to get Prettier’s spelling of a closing tag.
			const formatted = await formatHTML(
				`<${closing}></${closing}>`,
				position?.start
			);
			const tag = formatted.slice(formatted.lastIndexOf('</')).trimEnd();

			if (usesNativeHTML(options)) {
				closingTags.set(closing, tag);
			}

			return tag;
		}

		const name = OPENING_TAG_PATTERN.exec(value)?.[1];

		if (!name) {
			return undefined;
		}

		if (isVoidTag(name)) {
			return formatHTML(value, position?.start);
		}

		// Prettier can lowercase the temporary closing tag.
		const closingTag = `</${name}>`;
		const formatted = await formatHTML(value + closingTag, position?.start);

		return formatted.toLowerCase().endsWith(closingTag.toLowerCase())
			? formatted.slice(0, -closingTag.length).trimEnd()
			: /* v8 ignore next -- @preserve */ undefined;
	};
}

/**
 * Returns the node after the leading tag, skipping any sentence wrapper.
 */
function getLeadingTagSeparator(paragraph: AST.Node): AST.Node | undefined {
	const [, next] = paragraph.children!;
	return next?.type === 'sentence' ? next.children?.[0] : next;
}

/**
 * Keeps a leading tag with the following content or splits a standalone void
 * tag across lines. In list items, the trial print checks whether a break
 * after the tag would start an HTML block.
 */
async function keepLeadingTagInParagraph(
	node: AST.HTMLNode,
	{ container, paragraph, snapshots }: AST.InlineLayout,
	options: ParserOptions,
	shortened: boolean
): Promise<boolean> {
	const separator = getLeadingTagSeparator(paragraph);

	if (!isAloneOnLine(node.value, separator, options)) {
		return false;
	}

	if (separator?.type === 'whitespace') {
		// In a list, shortening even the next tag can remove the break
		// after the first one and turn a block into a wrapped paragraph.
		if (container.type === 'listItem') {
			if (shortened && options.proseWrap === 'always') {
				reportUnsafeLayout(node);
			}

			return false;
		}

		// Literal text keeps the tag and the next word on the same line.
		snapshots.set(separator, { ...separator });
		separator.type = 'text';
		separator.value = ' ';

		return true;
	}

	const tagName = OPENING_TAG_PATTERN.exec(node.value)?.[1];

	if (separator === undefined && tagName && isVoidTag(tagName)) {
		const formatHTML = createHTMLFormatter({
			...options,
			htmlFragmentSingleAttributePerLine: true,
		});
		const broken = await formatHTML(node.value, node.position?.start);

		// A single-line tag here would start an HTML block.
		if (broken.includes('\n')) {
			node.value = broken;

			return true;
		}
	}

	reportUnsafeLayout(node);
}

/**
 * Checks whether a paragraph is the first child of a task list item.
 */
export function isTaskParagraph(
	container: AST.ParentNode,
	paragraph: AST.Node
): boolean {
	return (
		container.type === 'listItem' &&
		typeof (container as { checked?: unknown }).checked === 'boolean' &&
		container.children[0] === paragraph
	);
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
