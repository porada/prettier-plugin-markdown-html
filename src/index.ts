import type { Plugin, Printer } from 'prettier';
import type { AST, PluginOptions } from './types/index.d.ts';
import { doc } from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import preprocessMarkdown, {
	formattedHTMLNodesByRoot,
} from './preprocess-markdown/index.ts';
import printTrial from './print-trial/index.ts';

// Keep this printer separate from Prettier’s other users of `mdast`
const MARKDOWN_HTML_AST_FORMAT = 'markdown-html-mdast';
const htmlOptions = (pluginHTML as Plugin).options!;
const markdownOptions = (pluginMarkdown as Plugin).options!;
const { parsers: markdownParsers, printers: markdownPrinters } = pluginMarkdown;
const nativePrinter = markdownPrinters.mdast;

export const parsers: Plugin['parsers'] = {
	markdown: {
		...markdownParsers.markdown,
		astFormat: MARKDOWN_HTML_AST_FORMAT,
	},
	remark: {
		...markdownParsers.remark,
		astFormat: MARKDOWN_HTML_AST_FORMAT,
	},
};

const mdastPrinter: Printer<AST.Node> = {
	...nativePrinter,

	async preprocess(ast, options) {
		const prepared = (await nativePrinter.preprocess!(
			ast,
			options
		)) as AST.Node;

		// Embedded Markdown keeps Prettier’s ordinary formatting
		if (options.parentParser !== undefined) {
			return prepared;
		}

		// Analysis and notice positions use the source columns
		return preprocessMarkdown(
			prepared,
			options,
			async (laidOut, sentinels) =>
				printTrial(laidOut, options, sentinels, mdastPrinter)
		);
	},

	print(path, options, print, args) {
		const printed = nativePrinter.print(path, options, print, args);

		if (!formattedHTMLNodesByRoot.get(path.root)?.has(path.node)) {
			return printed;
		}

		// Empty literal lines inherit container padding. Trim that padding
		// without removing whitespace from nonempty HTML lines
		return doc.utils.mapDoc(printed, (region) =>
			region === '' ? doc.builders.trim : region
		);
	},
};

export const printers: Plugin['printers'] = {
	[MARKDOWN_HTML_AST_FORMAT]: mdastPrinter,
};

export const options: Plugin['options'] = {
	...htmlOptions,
	...markdownOptions,
	htmlFragmentBracketSameLine: {
		category: 'Markdown HTML',
		description:
			'Keep the closing bracket on the last attribute line in raw HTML fragments.',
		type: 'boolean',
	},
	htmlFragmentEmbeddedLanguageFormatting: {
		category: 'Markdown HTML',
		description: 'Format embedded code in raw HTML fragments.',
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
		description: 'Set the preferred line length for raw HTML fragments.',
		type: 'int',
	},
	htmlFragmentSingleAttributePerLine: {
		category: 'Markdown HTML',
		description: 'Use one attribute per line in raw HTML fragments.',
		type: 'boolean',
	},
	htmlFragmentWhitespaceSensitivity: {
		category: 'Markdown HTML',
		description: 'Set whitespace sensitivity for raw HTML fragments.',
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

export type { PluginOptions };
