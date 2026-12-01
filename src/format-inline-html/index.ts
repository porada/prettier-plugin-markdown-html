import type { ParserOptions } from 'prettier';
import type { MarkdownSource } from '../slice-markdown-source/index.ts';
import type { AST } from '../types/index.d.ts';
import { format, util } from 'prettier';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import findTagEnd from '../find-tag-end/index.ts';
import formatHTML, { usesNativeHTML } from '../format-html/index.ts';
import isBlockTag from '../is-block-tag/index.ts';
import {
	canInterruptParagraph,
	startsBlockInParagraph,
	startsHTMLBlock,
} from '../is-html-block-sequence/index.ts';
import isVoidTag from '../is-void-tag/index.ts';
import removeHTMLNode from '../remove-html-node/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';
import sliceMarkdownSource, {
	readLinesFromContentEdge,
} from '../slice-markdown-source/index.ts';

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

type TagPosition = {
	// Columns before the tag on its line, from the paragraph’s content edge
	column: number;
	// Text after the tag up to the next place Prettier can break the line
	following: string;
};

type ContentEdges = Pick<AST.InlineLayout, 'containerEdge' | 'contentEdge'>;

// Original values and types of separators kept unbroken before inline HTML
type UnbrokenSeparators = WeakMap<
	AST.Node,
	{ node: AST.Node; type: string | undefined; value: string | undefined }
>;

const CLOSING_TAG_PATTERN = /^<\/([a-z][a-z0-9-]*)\s*>$/i;

// The syntax of a table delimiter row after its indentation: cells of hyphens
// with optional colons, separated by pipes, with optional pipes at both ends
const DELIMITER_ROW_PATTERN =
	/^\|?[\t\v\f ]*:?-+:?[\t\v\f ]*(?:\|[\t\v\f ]*:?-+:?[\t\v\f ]*)*\|?[\t\v\f ]*$/;

// These attributes can invoke configured CSS or JavaScript formatters even when
// the tag cannot have children
const EMBEDDED_ATTRIBUTE_PATTERN = /\s(?:on[a-z][\w:-]*|style)\s*=/i;

// One-line ATX headings or setext underlines with optional container prefixes
const HEADING_PATTERN = /^(?<atx>#{1,6})[\t ][^\n]*$|\n[\t >]*(?:=+|-+)[\t ]*$/;

// Prettier escapes lazy setext underlines unless they follow a hard break
const LAZY_UNDERLINE_PATTERN =
	/(?<!(?: {2}|(?:^|[^\\])(?:\\\\)*\\)\n {0,3})(?<=\n {0,3})(?=(?:=+|-+)[\t ]*(?:\n|$))/g;

// Line starts that interrupt a paragraph or turn its lines into another
// construct: block quotes, ATX headings, fences, list items, thematic breaks,
// setext underlines, and table delimiter rows
const MARKDOWN_STRUCTURE_PATTERN =
	/^(?:>|#{1,6}(?:[\t ]|$)|`{3}|~{3}|[*+-](?:[\t ]|$)|\d{1,9}[).](?:[\t ]|$)|[*_](?:[\t ]*[*_]){2,}[\t ]*$|=+[\t ]*$|[\t :|-]*-[\t :|-]*$)/;

// Maximum layout rounds before reporting that inline tags failed to settle
const MAX_LAYOUT_ROUNDS = 8;

// The syntax tree format whose printer updates and removes HTML before printing
const MEASURED_AST_FORMAT = 'markdown-html-measured';

// Text that goes before a paragraph’s measurement: nothing, then a combining
// mark that Prettier measures as zero columns wide, which keeps the first line
// from starting other Markdown structure
const MEASUREMENT_PREFIXES = ['', '\u0301'];

const OPENING_TAG_PATTERN = /^<([a-z][a-z0-9-]*)(?=[\t\n\f\r />])/i;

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
export default async function formatInlineHTML(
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
 * Checks whether inline joins preserve the paragraph. An inconclusive trial
 * counts as a match so the caller keeps the joins.
 */
async function printsAsOneParagraph(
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
 * Measures inline HTML positions in the printed paragraph. The `measurement`
 * field is `undefined` unless the result parses as one paragraph with the
 * original number of HTML nodes.
 */
async function measureParagraph(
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
				!hasInterruptingLine(formatted.slice(prefix.length)))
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

	// Restore the paragraph’s continuation indent before reparsing. In a task
	// item it keeps a list marker after a hard break inside the paragraph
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
			separator.value = locks.unbreakableSpace;
			separator.type = 'text';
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
					separator.value = locks.unbreakableSpace;
					separator.type = 'text';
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
 * Checks for printed lines that interrupt a GFM paragraph with an HTML block.
 */
function hasInterruptingLine(formatted: string): boolean {
	return formatted.split('\n').some((line) => canInterruptParagraph(line));
}

/**
 * Finds the tag’s printed column and builds stand-in text for what follows.
 * Without a measurement, only a leading tag at a line break, whitespace, or the
 * end of the paragraph can be located.
 */
function findTagPosition(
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
function measureFollowingText(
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
function getLinePrefix(text: string, offset: number): string {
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
function measureWidth(text: string, options: ParserOptions): number {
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
function printsAsHeading(layout: AST.InlineLayout): boolean {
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
function findHTMLNodes(root: AST.Node): AST.HTMLNode[] {
	return findParagraphLiterals(root).filter(isHTMLNode);
}

/**
 * Checks whether a Markdown node has the `html` type.
 */
function isHTMLNode(node: AST.Node): node is AST.HTMLNode {
	return node.type === 'html';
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

/**
 * Checks whether an inline node starts its paragraph’s first line. A task list
 * item’s checkbox comes before its first paragraph on that line. The
 * paragraph’s line is unknown until its layout is known.
 */
function isLeadingNode(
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
function findSeparatorAfter(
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
 * Returns the last leaf below a node, or the node itself if it is a leaf.
 */
function getLastDescendant(node: AST.Node): AST.Node {
	let descendant = node;

	while (descendant.children?.length) {
		descendant = descendant.children.at(-1)!;
	}

	return descendant;
}
