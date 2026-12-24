import type {
	ChoiceSupportOption,
	Parser,
	ParserOptions,
	Plugin,
	Printer,
	SupportOption,
} from 'prettier';
import type { NestingProblem } from './decide-regions/index.ts';
import type { AST, ParserName, PluginOptions } from './types/index.d.ts';
import { doc } from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import findNodeBeyondDepth, {
	MAX_MARKDOWN_DEPTH,
} from './markdown-depth/index.ts';
import { getIgnoreCommentKind } from './markdown-ignore/index.ts';
import preprocessMarkdown, {
	formattedHTMLNodesByRoot,
	listItemHTMLIndentation,
} from './preprocess-markdown/index.ts';
import printTrial from './print-trial/index.ts';
import readRawHTML from './read-raw-html/index.ts';
import reportNotices from './report-notices/index.ts';

// Prettier can look up any name. Even with `noUncheckedIndexedAccess`, callers
// can use `parsers.markdown` without checking for `undefined`.
type PluginMap<Name extends string, Value> = Record<Name, Value> &
	Record<string, Value>;

// Keep this printer separate from Prettier’s other users of `mdast`.
const MARKDOWN_HTML_AST_FORMAT = 'markdown-html-mdast';

const htmlOptions = (pluginHTML as Plugin).options!;

const markdownOptions = (pluginMarkdown as Plugin).options!;

const { parsers: markdownParsers, printers: markdownPrinters } = pluginMarkdown;

const nativePrinter = markdownPrinters.mdast as Printer<AST.Node>;

export const parsers: PluginMap<ParserName, Parser> = {
	markdown: {
		...markdownParsers.markdown,
		astFormat: MARKDOWN_HTML_AST_FORMAT,
	},
	remark: {
		...markdownParsers.remark,
		astFormat: MARKDOWN_HTML_AST_FORMAT,
	},
};

type PrinterOptions = ParserOptions & { printer: Printer<AST.Node> };

/**
 * Returns a `print` method that trims padding from empty HTML lines and
 * restores indentation so formatted HTML blocks stay in their list items.
 */
function trimFormattedHTML(
	printer: Printer<AST.Node>
): Printer<AST.Node>['print'] {
	return (path, options, printChild, args) => {
		const printed = printer.print(path, options, printChild, args);

		if (!formattedHTMLNodesByRoot.get(path.root)?.has(path.node)) {
			return printed;
		}

		// Empty literal lines inherit container padding. Trimming other lines
		// could remove significant whitespace from the HTML.
		const trimmed = doc.utils.mapDoc(printed, (region) =>
			region === '' ? doc.builders.trim : region
		);
		const indentation = listItemHTMLIndentation.get(path.node);

		if (indentation === undefined) {
			return trimmed;
		}

		// Match the indentation Prettier gives list item content.
		const spaces = ' '.repeat(indentation);
		return [spaces, doc.builders.align(spaces, trimmed)];
	};
}

// Apply the same HTML indentation and trimming during trial prints.
const formattedHTMLPrinter: Printer<AST.Node> = {
	...nativePrinter,
	print: trimFormattedHTML(nativePrinter),
};

// Prettier prepares this printer like its own Markdown printer. Its output
// matches plain Prettier unless preprocessing selects a different printer.
const mdastPrinter: Printer<AST.Node> = {
	...nativePrinter,

	async preprocess(ast, options) {
		if (options.parentParser !== undefined) {
			return nativePrinter.preprocess!(ast, options);
		}

		// Measure depth before preprocessing adds levels to the Markdown tree.
		const deepNode = findNodeBeyondDepth(ast, MAX_MARKDOWN_DEPTH);
		const prepared = (await nativePrinter.preprocess!(
			ast,
			options
		)) as AST.RootNode;

		if (deepNode) {
			if (hasUnprotectedHTML(prepared, options.originalText)) {
				reportAfterPrinting(options as PrinterOptions, {
					kind: 'nesting',
					position: deepNode.position?.start,
				});
			}

			return prepared;
		}

		// Analysis and notice positions use the source columns.
		const laidOut = await preprocessMarkdown(
			prepared,
			options,
			async (tree, sentinels) =>
				printTrial(tree, options, sentinels, formattedHTMLPrinter)
		);

		if (formattedHTMLNodesByRoot.has(laidOut)) {
			const printerOptions = options as PrinterOptions;
			const { printer } = printerOptions;

			printerOptions.printer = {
				...printer,
				print: trimFormattedHTML(printer),
			};
		}

		return laidOut;
	},
};

/**
 * Checks whether any HTML warrants a depth-limit notice. Skips protected
 * fragments and fragments that consist of an ignore directive.
 */
function hasUnprotectedHTML(root: AST.RootNode, source: string): boolean {
	return readRawHTML(root, source).fragments.some(
		({ node, protection }) =>
			protection === undefined && getIgnoreCommentKind(node) === undefined
	);
}

/**
 * Reports the depth-limit notice after the root prints, so printing errors take
 * precedence. Child nodes use the printer Prettier prepared.
 */
function reportAfterPrinting(
	options: PrinterOptions,
	problem: NestingProblem
): void {
	const { printer } = options;

	options.printer = {
		...printer,
		print(path, printOptions, print, args) {
			options.printer = printer;

			const printed = printer.print(path, printOptions, print, args);

			reportNotices([{ problem }], options);

			return printed;
		},
	};
}

export const options: Record<string, SupportOption> & {
	[Key in keyof PluginOptions]-?: NonNullable<
		PluginOptions[Key]
	> extends string
		? ChoiceSupportOption<NonNullable<PluginOptions[Key]>>
		: SupportOption;
} = {
	// Standalone Prettier needs these options when this is the only plugin.
	...htmlOptions,
	...markdownOptions,
	htmlFragmentBracketSameLine: {
		category: 'Markdown HTML',
		description:
			'Keep the closing bracket on the last attribute line when formatting raw HTML fragments in Markdown.',
		type: 'boolean',
	},
	htmlFragmentEmbeddedLanguageFormatting: {
		category: 'Markdown HTML',
		description: 'Format embedded code in Markdown’s raw HTML fragments.',
		type: 'choice',
		choices: [
			{
				description: 'Format embedded code.',
				value: 'auto',
			},
			{
				description: 'Leave embedded code as written.',
				value: 'off',
			},
		],
	},
	htmlFragmentPrintWidth: {
		category: 'Markdown HTML',
		description:
			'Set the preferred line length for raw HTML fragments in Markdown.',
		type: 'int',
	},
	htmlFragmentSingleAttributePerLine: {
		category: 'Markdown HTML',
		description:
			'Use one attribute per line when formatting raw HTML fragments in Markdown.',
		type: 'boolean',
	},
	htmlFragmentWhitespaceSensitivity: {
		category: 'Markdown HTML',
		description:
			'Set whitespace sensitivity for raw HTML fragments in Markdown.',
		type: 'choice',
		choices: [
			{
				description: 'Follow each element’s default CSS display value.',
				value: 'css',
			},
			{
				description: 'Treat whitespace around tags as significant.',
				value: 'strict',
			},
			{
				description: 'Treat whitespace around tags as insignificant.',
				value: 'ignore',
			},
		],
	},
};

export const printers: PluginMap<typeof MARKDOWN_HTML_AST_FORMAT, Printer> = {
	[MARKDOWN_HTML_AST_FORMAT]: mdastPrinter,
};

export type { PluginOptions };
