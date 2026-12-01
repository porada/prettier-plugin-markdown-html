import type { ParserOptions } from 'prettier';
import type { MarkdownSource } from '../slice-markdown-source/index.ts';
import type { AST } from '../types/index.d.ts';
import { format, util } from 'prettier';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { isVoidTag } from '../html-tags/index.ts';
import {
	canInterruptParagraph,
	startsGFMOnlyHTMLBlock,
	startsHTMLBlock,
} from '../markdown-html-blocks/index.ts';
import removeHTMLNode from '../remove-html-node/index.ts';
import sliceMarkdownSource from '../slice-markdown-source/index.ts';

// Prettier’s Markdown layout of a paragraph, with the HTML it contains
type Measurement = {
	formatted: string;
	formattedNodes: AST.HTMLNode[];
	htmlNodes: AST.HTMLNode[];
	// The width of the mark added before the paragraph, if any
	prefixWidth: number;
	// The character that stands in for spaces the Markdown printer can’t break
	unbreakableSpace: string;
};

// A paragraph as Prettier’s Markdown printer prints it
type PrintedParagraph = {
	// Whether the paragraph no longer reads as one paragraph once Prettier
	// prints it, where measuring it outside its container can show that
	changesReading: boolean;
	// Layout if the print still reads as one paragraph with the original HTML
	measurement: Measurement | undefined;
};

export type TagPosition = {
	// Columns before the tag on its line, from the paragraph’s content edge
	column: number;
	// Text after the tag up to the next place Prettier can break the line
	following: string;
};

// Original values and types of separators kept unbroken before inline HTML
export type UnbrokenSeparators = WeakMap<
	AST.Node,
	{ node: AST.Node; type: string | undefined; value: string | undefined }
>;

export const CLOSING_TAG_PATTERN = /^<\/([a-z][a-z0-9-]*)\s*>$/i;

// Prettier escapes lazy setext underlines unless they follow a hard break
const LAZY_UNDERLINE_PATTERN =
	/(?<!(?: {2}|(?:^|[^\\])(?:\\\\)*\\)\n {0,3})(?<=\n {0,3})(?=(?:=+|-+)[\t ]*(?:\n|$))/g;

// The syntax tree format whose printer updates and removes HTML before printing
const MEASURED_AST_FORMAT = 'markdown-html-measured';

// Text that goes before a paragraph’s measurement: nothing, then a combining
// mark that Prettier measures as zero columns wide, which keeps the first line
// from starting other Markdown structure
const MEASUREMENT_PREFIXES = ['', '\u0301'];

export const OPENING_TAG_PATTERN = /^<([a-z][a-z0-9-]*)(?=[\t\n\f\r />])/i;

/**
 * Measures inline HTML positions in the printed paragraph. The `measurement`
 * field is `undefined` unless the result parses as one paragraph with the
 * original number of HTML nodes.
 */
export async function measureParagraph(
	layout: AST.InlineLayout,
	values: ReadonlyMap<AST.HTMLNode, string>,
	options: ParserOptions,
	unbrokenSeparators: UnbrokenSeparators,
	printsHeading: boolean
): Promise<PrintedParagraph> {
	const literals = findParagraphLiterals(layout.paragraph);
	const htmlNodes = literals.filter(isHTMLNode);
	const removedNodes = layout.removedNodes ?? [];
	const removedSet = new Set<AST.Node>(removedNodes);
	const allLiterals =
		removedNodes.length > 0
			? [...literals, ...removedNodes].toSorted(
					(a, b) =>
						/* v8 ignore start -- @preserve */
						(a.position?.start.offset ?? 0) -
						(b.position?.start.offset ?? 0)
					/* v8 ignore stop -- @preserve */
				)
			: literals;
	const allHTMLNodes = allLiterals.filter(isHTMLNode);
	const paragraph = buildParagraphText(
		layout,
		allLiterals,
		values,
		options,
		unbrokenSeparators,
		printsHeading
	);

	if (paragraph === undefined) {
		return { changesReading: false, measurement: undefined };
	}

	const { text, unbreakableSpace } = paragraph;

	const printedValues = allHTMLNodes.map((node) =>
		removedSet.has(node) ? undefined : (values.get(node) ?? node.value)
	);
	const joinedNode =
		removedNodes.length > 0
			? findJoinedLeadingNode(layout, values, options)
			: undefined;
	const locks =
		removedNodes.length > 0
			? {
					joinedIndex: joinedNode
						? htmlNodes.indexOf(joinedNode)
						: -1,
					unbreakableIndexes: new Set(
						htmlNodes.flatMap((node, index) =>
							unbrokenSeparators.has(node) ? [index] : []
						)
					),
					unbreakableSpace,
				}
			: undefined;
	const areLaterLinesIndented =
		layout.contentEdge - layout.containerEdge >= 4;
	let isComparable = false;

	for (const prefix of MEASUREMENT_PREFIXES) {
		const printed = await printParagraph(
			`${prefix}${text}`,
			printedValues,
			layout,
			options,
			locks
		);

		if (!printed) {
			continue;
		}

		const { formatted, root } = printed;

		isComparable = true;

		// After a checkbox and on later lines four columns past the container’s
		// content edge, HTML starts no block
		if (
			isParagraph(root, htmlNodes.length) &&
			(areLaterLinesIndented ||
				!hasHTMLBlockLine(formatted.slice(prefix.length)))
		) {
			return {
				changesReading: false,
				measurement: {
					formatted,
					formattedNodes: findHTMLNodes(root),
					htmlNodes,
					prefixWidth: measureWidth(prefix, options),
					unbreakableSpace,
				},
			};
		}
	}

	// The source on its own shows how Prettier’s printing reads only if it
	// contains the same HTML
	return {
		changesReading: isComparable && !areLaterLinesIndented,
		measurement: undefined,
	};
}

/**
 * Checks whether inline joins preserve the paragraph. An inconclusive trial
 * counts as a match so the caller keeps the joins.
 */
export async function printsAsOneParagraph(
	layout: AST.InlineLayout,
	options: ParserOptions,
	unbrokenSeparators: UnbrokenSeparators
): Promise<boolean> {
	const literals = findParagraphLiterals(layout.paragraph);
	const values = literals.filter(isHTMLNode).map(({ value }) => value);
	const paragraph = buildParagraphText(
		layout,
		literals,
		new Map(),
		options,
		unbrokenSeparators,
		printsAsHeading(layout),
		true
	);
	const printed =
		paragraph &&
		(await printParagraph(paragraph.text, values, layout, options));

	if (!printed) {
		return true;
	}

	// The placeholder for each join prints as a space
	const root = (await pluginMarkdown.parsers.markdown.parse(
		printed.formatted.replaceAll(paragraph.unbreakableSpace, ' '),
		{} as ParserOptions
	)) as AST.Node;

	return isParagraph(root, values.length);
}

type SeparatorLocks = {
	joinedIndex: number;
	unbreakableIndexes: ReadonlySet<number>;
	unbreakableSpace: string;
};

/**
 * Prints and reparses the paragraph at its available width. Returns `undefined`
 * if its prepared HTML nodes cannot be paired with the supplied values.
 */
async function printParagraph(
	markdown: string,
	printedValues: ReadonlyArray<string | undefined>,
	layout: AST.InlineLayout,
	options: ParserOptions,
	locks?: SeparatorLocks
): Promise<{ formatted: string; root: AST.Node } | undefined> {
	let isPrintedWithValues = false;
	const { mdast } = pluginMarkdown.printers;

	const formatted = await format(markdown, {
		endOfLine: 'lf',
		parser: 'markdown',
		plugins: [
			pluginMarkdown,
			{
				parsers: {
					markdown: {
						...pluginMarkdown.parsers.markdown,
						astFormat: MEASURED_AST_FORMAT,
					},
				},
				printers: {
					[MEASURED_AST_FORMAT]: {
						...mdast,
						async preprocess(ast, printOptions) {
							const prepared = (await mdast.preprocess!(
								ast,
								printOptions
							)) as AST.Node;
							const nodes = findHTMLNodes(prepared);

							isPrintedWithValues =
								nodes.length === printedValues.length;

							if (isPrintedWithValues) {
								if (printedValues.includes(undefined)) {
									applyParagraphHTMLValues(
										prepared,
										new Map(
											nodes.map((node, index) => [
												node,
												printedValues[index],
											])
										)
									);
								} else {
									for (const [
										index,
										node,
									] of nodes.entries()) {
										node.value = printedValues[index]!;
									}
								}

								if (locks) {
									applySeparatorLocks(prepared, locks);
								}
							}

							return prepared;
						},
					},
				},
			},
		],
		printWidth: Math.max(options.printWidth - layout.contentEdge, 1),
		proseWrap: options.proseWrap,
	});

	if (!isPrintedWithValues) {
		return undefined;
	}

	// Restore the paragraph’s continuation indent before reparsing. This keeps
	// a list marker after a hard break inside a task item’s paragraph
	const indent = layout.contentEdge - layout.containerEdge;
	const text = indent
		? formatted.replaceAll('\n', `\n${' '.repeat(indent)}`)
		: formatted;
	const root = (await pluginMarkdown.parsers.markdown.parse(
		text,
		{} as ParserOptions
	)) as AST.Node;

	return { formatted: text, root };
}

/**
 * Replaces or removes HTML nodes in a prepared paragraph tree, matching how
 * `applyClosingTagCorrections` updates the document tree.
 */
function applyParagraphHTMLValues(
	node: AST.Node,
	replacements: ReadonlyMap<AST.HTMLNode, string | undefined>
): void {
	for (const child of (node.children ?? []).toReversed()) {
		if (isHTMLNode(child) && replacements.has(child)) {
			const value = replacements.get(child);

			if (value === undefined) {
				removeHTMLNode(child, node);
			} else {
				child.value = value;
			}
		} else {
			applyParagraphHTMLValues(child, replacements);
		}
	}
}

/**
 * Prevents a line break at the separator by printing it as literal text.
 * Paragraph measurements can substitute a marker for the space.
 */
export function lockSeparator(separator: AST.Node, value = ' '): void {
	separator.type = 'text';
	separator.value = value;
}

/**
 * Keeps selected spaces around surviving inline HTML on the same line.
 */
function applySeparatorLocks(root: AST.Node, locks: SeparatorLocks): void {
	const paragraph = root.children![0]!;
	const surviving = findHTMLNodes(paragraph);

	if (locks.joinedIndex >= 0) {
		const joined = surviving[locks.joinedIndex];
		const separator =
			joined &&
			paragraph.children?.[0] === joined &&
			findSeparatorAfter(paragraph, joined);

		/* v8 ignore else -- @preserve */
		if (separator && separator.type === 'whitespace') {
			lockSeparator(separator, locks.unbreakableSpace);
		}
	}

	if (locks.unbreakableIndexes.size === 0) {
		return;
	}

	const targets = new Set(
		[...locks.unbreakableIndexes]
			.map((index) => surviving[index])
			.filter((node): node is AST.HTMLNode => node !== undefined)
	);

	const lockBefore = (node: AST.Node): void => {
		const children = node.children ?? [];

		for (const [index, child] of children.entries()) {
			if (isHTMLNode(child) && targets.has(child)) {
				const previous = children[index - 1];
				const separator = previous && getLastDescendant(previous);

				/* v8 ignore else -- @preserve */
				if (separator?.type === 'whitespace') {
					lockSeparator(separator, locks.unbreakableSpace);
				}
			} else {
				lockBefore(child);
			}
		}
	};

	lockBefore(paragraph);
}

/**
 * Checks whether a parsed Markdown root consists of one paragraph with the
 * given number of HTML nodes.
 */
function isParagraph(root: AST.Node, htmlCount: number): boolean {
	return (
		root.children?.length === 1 &&
		root.children[0]!.type === 'paragraph' &&
		findHTMLNodes(root).length === htmlCount
	);
}

/**
 * Checks for HTML blocks that interrupt a GFM paragraph. On the first line,
 * also checks for block starts that only GFM recognizes.
 */
function hasHTMLBlockLine(formatted: string): boolean {
	return formatted
		.split('\n')
		.some(
			(line, index) =>
				canInterruptParagraph(line, 'gfm') ||
				(index === 0 && startsGFMOnlyHTMLBlock(line))
		);
}

/**
 * Finds the tag’s printed column and builds stand-in text for what follows.
 * Without a measurement, only a leading tag at a line break, whitespace, or the
 * end of the paragraph can be located.
 */
export function findTagPosition(
	fragment: AST.Fragment,
	layout: AST.InlineLayout,
	measurement: Measurement | undefined,
	options: ParserOptions
): TagPosition | undefined {
	const separator = findSeparatorAfter(fragment.parent, fragment.node);

	if (
		isLeadingNode(fragment.node, layout) &&
		(separator === undefined ||
			separator.type === 'break' ||
			separator.type === 'whitespace')
	) {
		let following = separator ? ' x' : '';

		if (
			separator?.type === 'break' &&
			options.originalText.charAt(
				separator.position?.start.offset ?? -1
			) === '\\'
		) {
			following = 'x x';
		}

		return { column: 0, following };
	}

	if (!measurement) {
		return undefined;
	}

	const { formatted, formattedNodes, htmlNodes, prefixWidth } = measurement;

	const index = htmlNodes.indexOf(fragment.node);
	const start = formattedNodes[index]!.position!.start.offset!;
	const end = formattedNodes[index]!.position!.end.offset!;

	const following = measureFollowingText(
		formatted,
		end,
		formattedNodes.slice(index + 1),
		measurement.unbreakableSpace
	);

	const prefix = getLinePrefix(formatted, start);

	// The reparse includes the continuation indentation relative to the
	// container. The HTML formatter measures from the paragraph’s content edge
	const column =
		measureWidth(prefix, options) -
		(prefix.length === start
			? prefixWidth
			: layout.contentEdge - layout.containerEdge);

	return {
		column: layout.paragraph.children?.[0] === fragment.node ? 0 : column,
		following,
	};
}

/**
 * Substitutes width-equivalent text for the content attached to a tag.
 */
export function measureFollowingText(
	formatted: string,
	end: number,
	laterNodes: ReadonlyArray<AST.HTMLNode>,
	unbreakableSpace = ''
): string {
	const { content, following } = findAttachedContent(
		formatted,
		end,
		laterNodes,
		`\t\n\f\r ${unbreakableSpace}`
	);

	return `${'x'.repeat(util.getStringWidth(content))}${following}`;
}

/**
 * Returns the text from the start of the line up to the given offset.
 */
export function getLinePrefix(text: string, offset: number): string {
	return text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
}

/**
 * Finds the text and HTML attached to a tag before the next break. Describes
 * what follows so the caller can distinguish more content, a space before the
 * closing tag, and the end of the content.
 */
function findAttachedContent(
	formatted: string,
	end: number,
	laterNodes: ReadonlyArray<AST.HTMLNode>,
	whitespace: string
): { content: string; following: string } {
	const textPattern = new RegExp(`^[^${whitespace}]*`);
	const contentPattern = new RegExp(`^[${whitespace}]+[^${whitespace}]`);
	let content = '';
	let offset = end;
	let depth = 0;

	for (const node of laterNodes) {
		const start = node.position!.start.offset!;
		const nodeEnd = node.position!.end.offset!;

		const [text] = textPattern.exec(formatted.slice(offset, start))!;
		const isClosingTag = CLOSING_TAG_PATTERN.test(node.value);

		content += text;

		// A gap before the element’s own closing tag must be whitespace
		if (offset + text.length < start) {
			const isBeforeOwnClosingTag =
				isClosingTag &&
				depth === 0 &&
				!new RegExp(`[^${whitespace}]`).test(
					formatted.slice(offset + text.length, start)
				);

			return { content, following: isBeforeOwnClosingTag ? ' ' : ' x' };
		}

		if (isClosingTag && depth === 0) {
			return { content, following: '' };
		}

		const tagStart =
			/^<[a-z][a-z0-9-]*(?=[\t\n\f\r ]+[^\t\n\f\r />])/i.exec(node.value);

		if (tagStart) {
			return { content: content + tagStart[0], following: ' x' };
		}

		const tagName = OPENING_TAG_PATTERN.exec(node.value)?.[1];
		const [firstLine] = node.value.split('\n');

		content += firstLine;

		if (firstLine!.length < node.value.length) {
			return { content, following: ' x' };
		}

		if (isClosingTag) {
			depth -= 1;
		} else if (
			tagName &&
			!isVoidTag(tagName) &&
			!node.value.endsWith('/>')
		) {
			depth += 1;
		}

		offset = nodeEnd;
	}

	const rest = formatted.slice(offset);
	const [text] = textPattern.exec(rest)!;

	return {
		content: content + text,
		following: contentPattern.test(rest.slice(text.length)) ? ' x' : '',
	};
}

/**
 * Measures the printed width of text, counting each tab as `tabWidth` spaces.
 */
export function measureWidth(text: string, options: ParserOptions): number {
	return util.getStringWidth(
		text.replaceAll('\t', ' '.repeat(options.tabWidth))
	);
}

/**
 * Builds Markdown for measuring a paragraph outside its container. Preserves
 * the breaks inside HTML and code and marks spaces that must stay together.
 */
function buildParagraphText(
	layout: AST.InlineLayout,
	literals: ReadonlyArray<AST.Node>,
	values: ReadonlyMap<AST.HTMLNode, string>,
	options: ParserOptions,
	unbrokenSeparators: UnbrokenSeparators,
	printsHeading: boolean,
	isRejected = false
): { text: string; unbreakableSpace: string } | undefined {
	const sliced = sliceMarkdownSource(
		options.originalText,
		layout.paragraph,
		layout.containers
	);
	const hasRemovals = !isRejected && (layout.removedNodes?.length ?? 0) > 0;
	const joinedNode = hasRemovals
		? undefined
		: findJoinedLeadingNode(layout, values, options);

	if (!sliced) {
		return undefined;
	}

	// Represent spaces the Markdown printer must keep with a private use
	// character absent from the paragraph. The HTML printer can wrap the spaces
	// restored in the output
	const contents = [sliced.text, ...values.values()].join('');
	let codePoint = '\uE000'.codePointAt(0)!;

	while (contents.includes(String.fromCodePoint(codePoint))) {
		codePoint += 1;
	}

	const unbreakableSpace = String.fromCodePoint(codePoint);

	let text = '';
	let offset = findCheckboxEnd(layout, sliced, literals);
	let previous: AST.Node | undefined;

	for (const node of [...literals, undefined]) {
		const start = node
			? sliced.offsets.indexOf(node.position?.start.offset ?? -1)
			: sliced.text.length;
		const end = node
			? sliced.offsets.indexOf(node.position?.end.offset ?? -1)
			: sliced.text.length;

		if (start < offset || end < start) {
			return undefined;
		}

		let between = sliced.text.slice(offset, start);

		if (previous && previous === joinedNode) {
			between = between.replace(/^[\t\n ]+/, unbreakableSpace);
		}

		if (!hasRemovals && node && unbrokenSeparators.has(node)) {
			between = between.replace(/[\t\n ]+$/, unbreakableSpace);
		}

		if (options.proseWrap !== 'preserve') {
			between = joinSoftLineBreaks(between);
		}

		// A later line of prose in a task item can start with a list marker
		// without leaving this paragraph. Keep that context in its first parse
		if (layout.contentEdge - layout.containerEdge >= 4) {
			between = between.replaceAll(/\n(?! {4})/g, '\n    ');
		}

		text += between + sliced.text.slice(start, end);

		offset = end;
		previous = node;
	}

	// A lazy underline can start a heading outside its container. Use the same
	// escapes in the measurement that Prettier uses in the document
	text = text.replace(/^[\t ]+/, '').replaceAll(LAZY_UNDERLINE_PATTERN, '\\');

	// When Prettier turns the whole paragraph into a heading, measure the tags
	// in its prose and check the other lines for Markdown structure
	if (printsHeading) {
		text = text.replace(/\n[\t ]*((?:=+|-+)[\t ]*)$/, '\n\\$1');
	}

	return { text, unbreakableSpace };
}

/**
 * Checks whether a final setext underline after a hard break makes Prettier
 * print the whole paragraph as a heading.
 */
export function printsAsHeading(layout: AST.InlineLayout): boolean {
	const children = layout.paragraph.children!;
	const underline = children.at(-1)!;

	// A task item’s checkbox can put the line four or more columns past the
	// container’s content edge, too far to underline a heading
	return (
		layout.contentEdge - layout.containerEdge < 4 &&
		children.at(-2)?.type === 'break' &&
		underline.type === 'sentence' &&
		underline.children!.length === 1 &&
		/^(?:=+|-+)$/.test(underline.children![0]!.value!)
	);
}

/**
 * Replaces soft line breaks in Markdown text with spaces. A hard line break
 * written as two or more trailing spaces or a backslash stays.
 */
function joinSoftLineBreaks(text: string): string {
	const lines = text.split('\n');
	let joined = lines[0]!;

	for (const line of lines.slice(1)) {
		joined = /(?: {2}|(?:^|[^\\])(?:\\\\)*\\)$/.test(joined)
			? `${joined}\n${line}`
			: // Prettier joins the lines at spaces and tabs only
				`${joined.replace(/[\t ]+$/, '')} ${line.replace(/^[\t ]+/, '')}`;
	}

	return joined;
}

/**
 * Finds a leading HTML tag that would stand alone and needs the following
 * whitespace to keep it inline.
 */
function findJoinedLeadingNode(
	layout: AST.InlineLayout,
	values: ReadonlyMap<AST.HTMLNode, string>,
	options: ParserOptions
): AST.HTMLNode | undefined {
	const first = layout.paragraph.children?.[0] as AST.HTMLNode | undefined;
	const separator = first && findSeparatorAfter(layout.paragraph, first);

	return first?.type === 'html' &&
		isLeadingNode(first, layout) &&
		separator?.type === 'whitespace' &&
		isAloneOnLine(values.get(first) ?? first.value, separator, options)
		? first
		: undefined;
}

/**
 * Lists the spans whose line breaks belong to HTML or code instead of prose.
 */
function findParagraphLiterals(node: AST.Node): AST.Node[] {
	return node.type === 'html' || node.type === 'inlineCode'
		? [node]
		: (node.children ?? []).flatMap(findParagraphLiterals);
}

/**
 * Lists the HTML nodes in a paragraph tree in source order.
 */
export function findHTMLNodes(root: AST.Node): AST.HTMLNode[] {
	return findParagraphLiterals(root).filter(isHTMLNode);
}

/**
 * Checks whether a Markdown node has the `html` type.
 */
function isHTMLNode(node: AST.Node): node is AST.HTMLNode {
	return node.type === 'html';
}

/**
 * Checks whether an inline node starts its paragraph’s first line. A task list
 * item’s checkbox comes before its first paragraph on that line. The
 * paragraph’s line is unknown until its layout is known.
 */
export function isLeadingNode(
	node: AST.Node,
	layout: AST.InlineLayout | undefined
): boolean {
	return (
		layout !== undefined &&
		layout.paragraph.children?.[0] === node &&
		!isTaskParagraph(layout)
	);
}

/**
 * Checks whether a paragraph is the first child of a task list item.
 */
function isTaskParagraph(
	layout: Pick<AST.InlineLayout, 'containers' | 'paragraph'>
): boolean {
	const container = layout.containers.at(-1);

	return (
		container?.type === 'listItem' &&
		typeof (container as { checked?: unknown }).checked === 'boolean' &&
		container.children?.[0] === layout.paragraph
	);
}

/**
 * Returns the index after a task item’s checkbox and following whitespace in
 * its first paragraph’s sliced source. Prettier’s Markdown parser removes the
 * checkbox from the paragraph only when the paragraph starts with text. Returns
 * 0 if the source doesn’t start with the checkbox.
 */
function findCheckboxEnd(
	layout: AST.InlineLayout,
	sliced: MarkdownSource,
	literals: ReadonlyArray<AST.Node>
): number {
	const childStart = layout.paragraph.children?.[0]?.position?.start.offset;
	const literalStart = literals[0]?.position?.start.offset;
	const start =
		childStart !== undefined && literalStart !== undefined
			? Math.min(childStart, literalStart)
			: (childStart ?? literalStart);
	const end =
		start === undefined
			? /* v8 ignore next -- @preserve */ -1
			: sliced.offsets.indexOf(start);

	return isTaskParagraph(layout) &&
		end > 0 &&
		/^\[[ Xx]\][\t\n ]+$/.test(sliced.text.slice(0, end))
		? end
		: 0;
}

/**
 * Returns the next inline node, looking inside a following `sentence` node.
 */
export function findSeparatorAfter(
	parent: AST.Node,
	node: AST.Node
): AST.Node | undefined {
	const siblings = parent.children!;
	const next = siblings[siblings.indexOf(node) + 1];

	return next?.type === 'sentence' ? next.children?.[0] : next;
}

/**
 * Checks whether a tag with a given value would appear complete and alone on
 * its line, starting an HTML block. A hard line break written as trailing
 * spaces, the paragraph’s end, or whitespace that the Markdown printer can
 * break ends the line after the tag.
 */
export function isAloneOnLine(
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
 * Returns the last leaf below a node, or the node itself if it is a leaf.
 */
export function getLastDescendant(node: AST.Node): AST.Node {
	let descendant = node;

	while (descendant.children?.length) {
		descendant = descendant.children.at(-1)!;
	}

	return descendant;
}
