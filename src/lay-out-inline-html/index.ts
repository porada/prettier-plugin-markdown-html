import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import type { TagPosition, UnbrokenSeparators } from './measure-paragraph.ts';
import findTagEnd from '../find-tag-end/index.ts';
import formatHTML, { usesNativeHTML } from '../format-html/index.ts';
import { isVoidTag } from '../html-tags/index.ts';
import {
	canInterruptParagraph,
	isBlockTag,
	startsBlockInParagraph,
} from '../markdown-html-blocks/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';
import { readLinesFromContentEdge } from '../slice-markdown-source/index.ts';
import {
	CLOSING_TAG_PATTERN,
	findHTMLNodes,
	findSeparatorAfter,
	findTagPosition,
	getLastDescendant,
	getLinePrefix,
	isAloneOnLine,
	isLeadingNode,
	measureFollowingText,
	measureParagraph,
	measureWidth,
	OPENING_TAG_PATTERN,
	printsAsHeading,
	printsAsOneParagraph,
} from './measure-paragraph.ts';

type ContentEdges = Pick<AST.InlineLayout, 'containerEdge' | 'contentEdge'>;

// The syntax of a table delimiter row after its indentation: cells of hyphens
// with optional colons, separated by pipes, with optional pipes at both ends
const DELIMITER_ROW_PATTERN =
	/^\|?[\t\v\f ]*:?-+:?[\t\v\f ]*(?:\|[\t\v\f ]*:?-+:?[\t\v\f ]*)*\|?[\t\v\f ]*$/;

// These attributes can invoke configured CSS or JavaScript formatters even when
// the tag cannot have children
const EMBEDDED_ATTRIBUTE_PATTERN = /\s(?:on[a-z][\w:-]*|style)\s*=/i;

// One-line ATX headings or setext underlines with optional container prefixes
const HEADING_PATTERN = /^(?<atx>#{1,6})[\t ][^\n]*$|\n[\t >]*(?:=+|-+)[\t ]*$/;

// Line starts that interrupt a paragraph or turn its lines into another
// construct: block quotes, ATX headings, fences, list items, thematic breaks,
// setext underlines, and table delimiter rows
const MARKDOWN_STRUCTURE_PATTERN =
	/^(?:>|#{1,6}(?:[\t ]|$)|`{3}|~{3}|[*+-](?:[\t ]|$)|\d{1,9}[).](?:[\t ]|$)|[*_](?:[\t ]*[*_]){2,}[\t ]*$|=+[\t ]*$|[\t :|-]*-[\t :|-]*$)/;

// Maximum layout rounds before reporting that inline tags failed to settle
const MAX_LAYOUT_ROUNDS = 8;

const TAB_STOP = 4;

/**
 * Checks the printed heading for multiline tags. In setext headings, tags must
 * stay inline and opening tags must match the HTML formatter’s layout.
 */
export async function checkHeadingLayout(
	sourceHeading: AST.Node,
	nodes: ReadonlyArray<AST.HTMLNode>,
	printedHeading: AST.Node | undefined,
	{
		containers,
		offsets,
		text,
	}: {
		containers: ReadonlyArray<AST.Node>;
		offsets: ReadonlyMap<AST.Node, number>;
		text: string;
	},
	containerEdge: number,
	options: ParserOptions
): Promise<void> {
	const sourceMarker = readHeadingMarker(sourceHeading, options.originalText);
	const printedMarker =
		printedHeading && readHeadingMarker(printedHeading, text);
	const tags = printedHeading ? findHTMLNodes(printedHeading) : [];
	const indexes = new Map(
		tags.map(({ position }, index) => [position!.start.offset!, index])
	);
	const lines = printedHeading
		? readLinesFromContentEdge(
				text,
				printedHeading,
				containers,
				() => Number.POSITIVE_INFINITY
			)!
		: [];
	const contentEnd = text.lastIndexOf(
		'\n',
		(printedHeading?.position?.end.offset ?? 0) - 1
	);
	const contents = text.slice(0, contentEnd);
	const contentEdge = printedHeading
		? measureWidth(
				getLinePrefix(text, printedHeading.position!.start.offset!),
				options
			)
		: 0;
	const edges = { containerEdge, contentEdge };
	const brokenByContent = new WeakMap<AST.Node, boolean>();

	for (const node of nodes) {
		const index = indexes.get(offsets.get(node)!);
		const tag = index === undefined ? undefined : tags[index];

		if (
			!sourceMarker ||
			!printedMarker ||
			tag?.value !== node.value ||
			node.value.includes('\n')
		) {
			reportUnsafeLayout({
				position: node.position?.start,
				reason: 'Couldn’t verify a stable layout for this heading’s inline HTML.',
			});
		}

		if (printedMarker.atx !== undefined) {
			continue;
		}

		const { end, start } = tag.position!;
		const line =
			lines[start.line - printedHeading.position!.start.line]!.text;
		const lineEnd = text.indexOf('\n', start.offset);

		// Prefix removal and indent expansion preserve the line’s suffix
		if (
			start.offset === lineEnd - line.trimStart().length &&
			canInterruptParagraph(line)
		) {
			reportUnsafeLayout({
				position: node.position?.start,
				reason: 'Formatting would start an HTML block in this underlined heading.',
			});
		}

		if (!OPENING_TAG_PATTERN.test(node.value)) {
			continue;
		}

		const column = measureWidth(
			getLinePrefix(text, start.offset!),
			options
		);
		const value = await formatTagAt(
			node,
			node.value,
			{
				column: column - contentEdge,
				following: measureFollowingText(
					contents,
					end.offset!,
					tags.slice(index! + 1)
				),
			},
			edges,
			options,
			brokenByContent
		);

		if (value !== node.value) {
			reportUnsafeLayout({
				position: node.position?.start,
				reason: 'Couldn’t keep this tag on one line in the underlined heading with the current HTML formatting options.',
			});
		}
	}
}

/**
 * Distinguishes ATX and setext headings by the Markdown in their source span.
 */
function readHeadingMarker(
	{ position }: AST.Node,
	text: string
): Record<string, string | undefined> | undefined {
	return HEADING_PATTERN.exec(
		text.slice(position?.start.offset, position?.end.offset)
	)?.groups;
}

/**
 * Formats the inline HTML of one paragraph, heading, or table cell without
 * changing its relationship with the surrounding Markdown. Tags start from
 * their one-line forms. Paragraphs lay them out at their printed positions.
 * Headings keep those forms only if the document’s trial print verifies them.
 */
export default async function layOutInlineHTML(
	fragments: ReadonlyArray<AST.Fragment>,
	layout: AST.InlineLayout | undefined,
	options: ParserOptions,
	formattedNodes: WeakSet<AST.Node>
): Promise<void> {
	const values = new Map<AST.HTMLNode, string>();
	const closingTags = new Map<string, string>();
	const singleLineOptions = getSingleLineOptions(options);
	const unbrokenSeparators: UnbrokenSeparators = new WeakMap();

	for (const fragment of fragments) {
		if (
			fragment.blockType !== 'heading' &&
			fragment.blockType !== 'tableCell'
		) {
			keepOffLineStart(fragment, layout, options, unbrokenSeparators);
		}
	}

	await releaseParagraphJoins(fragments, layout, options, unbrokenSeparators);

	for (const fragment of fragments) {
		const { blockType, node } = fragment;
		const formatted = await formatTag(
			fragment,
			node.value,
			singleLineOptions,
			closingTags
		);

		if (formatted !== undefined) {
			if (blockType === 'tableCell' && formatted.includes('\n')) {
				reportUnsafeLayout({
					position: node.position?.start,
					reason: 'The formatted tag spans more than one line in a table cell.',
				});
			}

			values.set(node, formatted);
		}
	}

	if (layout) {
		await layOutParagraph(
			fragments,
			layout,
			values,
			options,
			unbrokenSeparators
		);
	}

	for (const fragment of fragments) {
		const { node } = fragment;
		const value = values.get(node);

		if (value !== undefined) {
			node.value = value;
			formattedNodes.add(node);
		}

		keepLeadingTagInParagraph(fragment, layout, node.value, options);
	}
}

/**
 * Restores ordinary Markdown line breaks before inline HTML when keeping the
 * joins would change how the paragraph parses.
 */
async function releaseParagraphJoins(
	fragments: ReadonlyArray<AST.Fragment>,
	layout: AST.InlineLayout | undefined,
	options: ParserOptions,
	unbrokenSeparators: UnbrokenSeparators
): Promise<void> {
	const joined = fragments
		.map(({ node }) => node)
		.filter((node) => unbrokenSeparators.has(node));

	if (
		layout !== undefined &&
		joined.length > 0 &&
		!(await printsAsOneParagraph(layout, options, unbrokenSeparators))
	) {
		releaseUnbroken(joined, unbrokenSeparators);
	}
}

/**
 * Lays out opening tags at their printed positions and keeps them on one line
 * when wrapping would change the Markdown. Reports an unsafe paragraph layout.
 */
async function layOutParagraph(
	fragments: ReadonlyArray<AST.Fragment>,
	layout: AST.InlineLayout,
	values: Map<AST.HTMLNode, string>,
	options: ParserOptions,
	unbrokenSeparators: UnbrokenSeparators
): Promise<void> {
	const tags = fragments.filter(
		({ node }) => values.has(node) && OPENING_TAG_PATTERN.test(node.value)
	);
	const singleLines = new Map(
		tags.map(({ node }) => [node, values.get(node)!])
	);
	// Reuse content-dependent break decisions across rounds with these options
	const brokenByContent = new WeakMap<AST.Node, boolean>();
	const layouts = new Map<string, string | undefined>();
	let changedTag: AST.Fragment | undefined;
	const printsHeading = printsAsHeading(layout);
	const measure = async () =>
		measureParagraph(
			layout,
			values,
			options,
			unbrokenSeparators,
			printsHeading
		);
	let printed = await measure();

	for (let round = 0; round < MAX_LAYOUT_ROUNDS; round += 1) {
		const updates = new Map<AST.HTMLNode, string>();
		const isSequential = round > 0;
		const roundPrinted = printed;

		changedTag = undefined;

		for (const [index, fragment] of tags.entries()) {
			const position = findTagPosition(
				fragment,
				layout,
				printed.measurement,
				options
			);
			const key =
				position && `${index}:${position.column}:${position.following}`;

			if (key && !layouts.has(key)) {
				layouts.set(
					key,
					await formatTagAt(
						fragment.node,
						singleLines.get(fragment.node)!,
						position,
						layout,
						options,
						brokenByContent
					)
				);
			}

			const value =
				(key && layouts.get(key)) ?? singleLines.get(fragment.node)!;
			const previousValue = values.get(fragment.node)!;

			if (value === previousValue) {
				continue;
			}

			if (printsHeading) {
				reportUnsafeLayout({
					position: fragment.node.position?.start,
					reason: 'Wrapping this tag would change its layout when Prettier reads the paragraph as a heading on the next pass.',
				});
			}

			changedTag = fragment;

			if (!isSequential) {
				updates.set(fragment.node, value);
				continue;
			}

			const previousPrinted = printed;

			values.set(fragment.node, value);
			printed = await measure();

			// A new Markdown block would split the paragraph
			if (previousPrinted.measurement && !printed.measurement) {
				layouts.set(key!, undefined);
				values.set(fragment.node, previousValue);
				printed = previousPrinted;
			}
		}

		if (!changedTag) {
			break;
		}

		if (!isSequential) {
			for (const [node, value] of updates) {
				values.set(node, value);
			}

			printed = await measure();

			// Trying tags one by one reveals which layout starts a new block
			if (!printed.measurement) {
				for (const node of updates.keys()) {
					values.set(node, singleLines.get(node)!);
				}

				printed = roundPrinted;
			}
		}
	}

	/* v8 ignore next -- @preserve */
	if (changedTag) {
		reportUnsafeLayout({
			position: changedTag.node.position?.start,
			reason: 'Formatting couldn’t find a stable layout for this paragraph’s HTML tags.',
		});
	}

	if (printed.changesReading) {
		reportUnsafeLayout({
			position: layout.paragraph.position?.start,
			reason: 'The formatted text wouldn’t read as a single Markdown paragraph with inline HTML. Check for a tag or Markdown block marker at the start of a line.',
		});
	}
}

/**
 * Keeps a whitespace separator from breaking its line.
 */
function keepUnbroken(
	separator: AST.Node,
	before: AST.Node,
	unbrokenSeparators: UnbrokenSeparators
): void {
	unbrokenSeparators.set(before, {
		node: separator,
		type: separator.type,
		value: separator.value,
	});
	separator.value = ' ';
	// Prettier’s Markdown printer may render a `whitespace` node as a line
	// break, but never a `text` node
	separator.type = 'text';
}

/**
 * Restores the separators kept unbroken before some inline HTML, so the HTML
 * takes plain Prettier’s line breaks again.
 */
function releaseUnbroken(
	nodes: ReadonlyArray<AST.Node>,
	unbrokenSeparators: UnbrokenSeparators
): void {
	for (const node of nodes) {
		const separator = unbrokenSeparators.get(node)!;

		separator.node.type = separator.type;
		separator.node.value = separator.value;
		unbrokenSeparators.delete(node);
	}
}

/**
 * Formats an opening tag from its one-line form at its position on the printed
 * line, then adjusts line breaks that would start Markdown structure. Returns
 * `undefined` if Prettier moves the tag from that position, or if another line
 * would start Markdown structure.
 */
async function formatTagAt(
	node: AST.HTMLNode,
	html: string,
	position: TagPosition,
	layout: ContentEdges,
	options: ParserOptions,
	brokenByContent: WeakMap<AST.Node, boolean>
): Promise<string | undefined> {
	const tagName = OPENING_TAG_PATTERN.exec(html)![1]!;
	const needsContentCheck =
		canHaveContent(tagName, html) ||
		EMBEDDED_ATTRIBUTE_PATTERN.test(html) ||
		!usesNativeHTML(options);

	// Prettier lays out unknown tags inline. Match the original name’s width
	const layoutTagName =
		needsContentCheck &&
		(await isBrokenByContent(node, html, options, brokenByContent))
			? 'x'.repeat(tagName.length)
			: tagName;
	const sensitivity =
		options.htmlFragmentWhitespaceSensitivity ??
		options.htmlWhitespaceSensitivity ??
		'css';
	const layoutSensitivity =
		sensitivity === 'ignore' ||
		(sensitivity === 'css' && layoutTagName === tagName)
			? sensitivity
			: 'strict';
	// When the HTML printer can move the tag to its own line, add the preceding
	// columns to the document only after building it
	const prefix =
		layoutSensitivity === 'strict' ? 'x'.repeat(position.column) : '';
	const printWidth =
		typeof options.htmlFragmentPrintWidth === 'number'
			? options.htmlFragmentPrintWidth
			: options.printWidth;
	const formatted = await formatTagInContext(
		node,
		`<${layoutTagName}${html.slice(tagName.length + 1)}`,
		prefix,
		position.following,
		Math.max(printWidth - layout.contentEdge, 1),
		options,
		layoutSensitivity,
		layoutSensitivity === 'strict' ? 0 : position.column
	);
	const end = formatted?.startsWith(`${prefix}<`)
		? findTagEnd(formatted, prefix.length)
		: /* v8 ignore next -- @preserve */ undefined;
	const tag =
		end === undefined
			? /* v8 ignore next -- @preserve */ undefined
			: keepInParagraph(formatted!.slice(prefix.length, end), layout);

	return tag?.replace(`<${layoutTagName}`, `<${tagName}`);
}

/**
 * Checks whether Prettier breaks an opening tag at any width with content but
 * not without it, as it does for lists and `select`. The plugin can’t move the
 * following Markdown content, so these tags use inline layout.
 */
async function isBrokenByContent(
	node: AST.HTMLNode,
	html: string,
	options: ParserOptions,
	brokenByContent: WeakMap<AST.Node, boolean>
): Promise<boolean> {
	let isBroken = brokenByContent.get(node);

	if (isBroken === undefined) {
		const comparisonOptions = {
			...options,
			htmlFragmentSingleAttributePerLine: false,
			singleAttributePerLine: false,
		};
		const withContent = await formatTagInContext(
			node,
			html,
			'',
			'x',
			Number.POSITIVE_INFINITY,
			comparisonOptions
		);
		const withoutContent = await formatTagInContext(
			node,
			html,
			'',
			'',
			Number.POSITIVE_INFINITY,
			comparisonOptions
		);

		isBroken =
			withContent !== undefined &&
			withoutContent !== undefined &&
			findTagLines(withContent) > 1 &&
			findTagLines(withoutContent) === 1;
		brokenByContent.set(node, isBroken);
	}

	return isBroken;
}

/**
 * Formats an opening tag with surrounding text at the given width. Strict
 * whitespace sensitivity keeps the Markdown text attached to the tag.
 */
async function formatTagInContext(
	node: AST.HTMLNode,
	html: string,
	before: string,
	after: string,
	printWidth: number,
	options: ParserOptions,
	whitespaceSensitivity: 'css' | 'ignore' | 'strict' = 'strict',
	precedingColumns = 0
): Promise<string | undefined> {
	const tagName = OPENING_TAG_PATTERN.exec(html)![1]!;
	const fragmentOptions = {
		...options,
		htmlFragmentPrintWidth: printWidth,
		htmlFragmentWhitespaceSensitivity: whitespaceSensitivity,
	};

	const closingTag = canHaveContent(tagName, html) ? `</${tagName}>` : '';

	return formatHTML(
		`${before}${html}${after}${closingTag}`,
		fragmentOptions,
		node.position?.start,
		precedingColumns
	);
}

/**
 * Counts the lines of the opening tag at the start of formatted HTML.
 */
function findTagLines(formatted: string): number {
	return formatted.slice(0, findTagEnd(formatted, 0)).split('\n').length;
}

/**
 * Keeps a formatted tag’s lines in its paragraph. A bracket whose line would
 * start Markdown structure rejoins the last attribute line. Returns `undefined`
 * if another line would start Markdown structure or, at any indentation, would
 * have the syntax of a table delimiter row, which cannot be formatted alongside
 * raw HTML in the same paragraph.
 */
function keepInParagraph(
	tag: string,
	layout: ContentEdges
): string | undefined {
	const lines = tag.split('\n');
	const unsafeLine = lines.findIndex(
		(line, index) =>
			index > 0 &&
			(startsMarkdownStructure(line, layout) ||
				DELIMITER_ROW_PATTERN.test(line.replace(/^[\t ]+/, '')))
	);

	if (unsafeLine === -1) {
		return tag;
	}

	return unsafeLine === lines.length - 1 && lines.at(-1)!.trim() === '>'
		? [...lines.slice(0, -2), `${lines.at(-2)!}>`].join('\n')
		: undefined;
}

/**
 * Checks whether a paragraph’s continuation line would start Markdown
 * structure. The line starts at the paragraph’s content edge, and its
 * indentation counts from the container’s content edge, where four columns or
 * more keep any non-blank line in the paragraph.
 */
function startsMarkdownStructure(line: string, layout: ContentEdges): boolean {
	const content = line.trimStart();
	let column = layout.contentEdge;

	for (const character of line.slice(0, line.length - content.length)) {
		column =
			character === '\t'
				? column + TAB_STOP - (column % TAB_STOP)
				: column + 1;
	}

	const tagName = /^<\/?([a-z][a-z0-9-]*)/i.exec(content)?.[1];

	// A blank line would end the paragraph
	return (
		content === '' ||
		(column - layout.containerEdge < 4 &&
			(MARKDOWN_STRUCTURE_PATTERN.test(content) ||
				canInterruptParagraph(content) ||
				(tagName !== undefined && isBlockTag(tagName))))
	);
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
	// Only the opening tag is kept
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
 * Formats a closing tag with the name that Prettier prints for its element.
 * Prettier lowercases known HTML element names but keeps the case of others,
 * such as custom elements and SVG names.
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
 * Adjusts formatting options to keep a tag on one physical line. A line break
 * inside an attribute value still splits the tag, so the bracket stays on the
 * last attribute line, where it can’t start a block quote.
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
 * Keeps inline HTML from wrapping to a line start where Prettier or the
 * reference renderer would start an HTML block.
 */
function keepOffLineStart(
	fragment: AST.Fragment,
	layout: AST.InlineLayout | undefined,
	options: ParserOptions,
	unbrokenSeparators: UnbrokenSeparators
): void {
	// Continuation lines indented four columns or more past the container’s
	// content edge, as after a task item’s checkbox, stay in the paragraph in
	// both Prettier and the reference renderer
	if (
		layout !== undefined &&
		layout.contentEdge - layout.containerEdge >= 4
	) {
		return;
	}

	if (!startsBlockInParagraph(fragment.node.value)) {
		return;
	}

	const siblings = fragment.parent.children!;
	const previousNode = siblings[siblings.indexOf(fragment.node) - 1];
	const previousEnd = previousNode?.position?.end.offset;
	const separatorNode = previousNode && getLastDescendant(previousNode);

	const start = fragment.node.position?.start.offset;
	const separator = separatorNode?.value ?? '';
	const separatorEnd = separatorNode?.position?.end.offset ?? previousEnd;

	// Only container prefixes and indentation can separate the separator from
	// the HTML. Prettier’s words and spaces have no positions of their own, so
	// the end of their sentence stands in
	const isAdjacent =
		separatorEnd !== undefined &&
		start !== undefined &&
		/^[\t\n >]*$/.test(
			(options.originalText ?? '').slice(separatorEnd, start)
		);

	// A hard line break has to stay, and Prettier prints the next line without
	// the indentation that keeps the HTML inline
	if (separatorNode?.type === 'break' && isAdjacent) {
		reportUnsafeLayout({
			position: fragment.node.position?.start,
			reason: 'Formatting would put this HTML at the start of a line after the hard line break, where Prettier or GitHub Flavored Markdown would read it as an HTML block.',
		});
	}

	// A soft line break can leave the HTML at a line start, and a space can
	// wrap there when Prettier wraps prose
	if (
		separatorNode?.type === 'whitespace' &&
		isAdjacent &&
		(separator.includes('\n') ||
			(options.proseWrap === 'always' && /^[\t ]+$/.test(separator)))
	) {
		keepUnbroken(separatorNode, fragment.node, unbrokenSeparators);
	}
}

/**
 * Keeps a leading tag inline when it would otherwise start an HTML block, or
 * reports a layout error if the tag cannot join the content after it.
 */
function keepLeadingTagInParagraph(
	fragment: AST.Fragment,
	layout: AST.InlineLayout | undefined,
	value: string,
	options: ParserOptions
): void {
	const separator = findSeparatorAfter(fragment.parent, fragment.node);

	if (
		!isLeadingNode(fragment.node, layout) ||
		!isAloneOnLine(value, separator, options)
	) {
		return;
	}

	if (separator?.type === 'whitespace') {
		separator.value = ' ';
		// A `text` node keeps the space from becoming a line break
		separator.type = 'text';

		return;
	}

	reportUnsafeLayout({
		position: fragment.node.position?.start,
		reason: 'Formatting would leave this tag alone on the paragraph’s first line, where Prettier or GitHub Flavored Markdown would read it as an HTML block.',
	});
}
