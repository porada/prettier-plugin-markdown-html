import type { Options, ParserOptions } from 'prettier';
import type { AST, PrettierWithDebug } from '../types/index.d.ts';
import * as prettier from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import { reportFormatterFailure } from '../report-error/index.ts';

type FormatOptions = Options & Pick<ParserOptions, 'plugins'>;

// Prettier’s HTML printer uses the five ASCII whitespace characters from HTML.
const HTML_WHITESPACE_CHARACTERS = new Set(['\t', '\n', '\f', '\r', ' ']);

export type NativeHTMLNode = {
	children?: NativeHTMLNode[];
	// The parser omits this span for elements without a closing tag.
	endSourceSpan?: { start: { offset: number } };
	kind: string;
	name?: string;
	sourceSpan: { end: { offset: number }; start: { offset: number } };
};

/**
 * Parses raw HTML with Prettier’s own parser for structural checks.
 */
export async function parseNativeHTML(text: string): Promise<NativeHTMLNode> {
	return (await pluginHTML.parsers.html.parse(text, {
		parser: 'html',
	} as ParserOptions)) as NativeHTMLNode;
}

/**
 * Visits the root’s descendants iteratively to avoid stack overflow in deeply
 * nested HTML. The callback returns the context for the node’s children or
 * `undefined` to skip them.
 */
export function visitHTML<T>(
	root: NativeHTMLNode,
	initial: T,
	visit: (node: NativeHTMLNode, context: T) => T | undefined
): void {
	const pending = [{ node: root, context: initial }];

	while (pending.length > 0) {
		const { context, node } = pending.pop()!;

		for (const child of node.children!) {
			const nested = visit(child, context);

			if (child.children && nested !== undefined) {
				pending.push({ node: child, context: nested });
			}
		}
	}
}

/**
 * Prepares the HTML options once for fragments that share a layout.
 */
export default function createHTMLFormatter(
	options: FormatOptions
): (text: string, position?: AST.Point) => Promise<string> {
	const htmlOptions = getHTMLOptions(options);

	return async (text, position) => {
		try {
			const formatted = await prettier.format(text, htmlOptions);
			return trimHTMLWhitespace(formatted);
		} catch (error: unknown) {
			reportFormatterFailure({ cause: error, position });
		}
	};
}

/**
 * Checks whether the HTML is a single comment that Prettier prints as written.
 * Prettier can reformat conditional comments (`<!--[if` or `<!--<!`).
 */
export function isVerbatimComment(html: string): boolean {
	const comment = trimHTMLWhitespace(html);
	return (
		comment.startsWith('<!--') &&
		!/^<!--(?:\[if|<!)/.test(comment) &&
		comment.indexOf('-->', 4) === comment.length - 3
	);
}

/**
 * Trims the HTML printer’s five whitespace characters from both ends. All other
 * whitespace stays as text.
 */
export function trimHTMLWhitespace(text: string): string {
	let start = 0;
	let end = text.length;

	while (start < end && HTML_WHITESPACE_CHARACTERS.has(text[start]!)) {
		start += 1;
	}

	while (end > start && HTML_WHITESPACE_CHARACTERS.has(text[end - 1]!)) {
		end -= 1;
	}

	return text.slice(start, end);
}

/**
 * Checks whether all plugins are resolved and any HTML hooks they register are
 * Prettier’s own. Format HTML first to load the built-in parser and printer.
 */
export function usesNativeHTML({
	plugins,
}: Pick<ParserOptions, 'plugins'>): boolean {
	return plugins.every((plugin) => {
		if (typeof plugin === 'string' || plugin instanceof URL) {
			return false;
		}

		const parser = plugin.parsers?.html;
		const printer = plugin.printers?.html;

		return (
			(parser === undefined || parser === pluginHTML.parsers.html) &&
			(printer === undefined || printer === pluginHTML.printers.html)
		);
	});
}

/**
 * Reports a formatter failure if the configured parser rejects the HTML output.
 */
export async function checkFormattedHTML(
	text: string,
	options: FormatOptions
): Promise<void> {
	try {
		await parseHTML(text, options);
	} catch (error: unknown) {
		reportFormatterFailure({ cause: error });
	}
}

/**
 * Parses HTML with the configured parser and the options that formatting uses.
 */
async function parseHTML(text: string, options: FormatOptions): Promise<void> {
	// Prettier exposes parsing with the configured plugins only for debugging.
	const { __debug } = prettier as unknown as PrettierWithDebug;

	await __debug.parse(text, getHTMLOptions(options));
}

/**
 * Returns the options for formatting an HTML fragment, letting the plugin’s
 * fragment options override Prettier’s matching options.
 */
function getHTMLOptions(options: FormatOptions): Options {
	const formattingOptions = omitParserOptions(options);
	const {
		htmlFragmentBracketSameLine: bracketSameLine,
		htmlFragmentEmbeddedLanguageFormatting: embeddedLanguageFormatting,
		htmlFragmentPrintWidth: printWidth,
		htmlFragmentSingleAttributePerLine: singleAttributePerLine,
		htmlFragmentWhitespaceSensitivity: htmlWhitespaceSensitivity,
	} = formattingOptions;

	return {
		...formattingOptions,

		// The outer Markdown printer applies the requested line endings.
		endOfLine: 'lf',

		parser: 'html',
		plugins: [pluginHTML, ...formattingOptions.plugins],

		...(bracketSameLine !== undefined && { bracketSameLine }),
		...(typeof embeddedLanguageFormatting === 'string' && {
			embeddedLanguageFormatting,
		}),
		...(typeof htmlWhitespaceSensitivity === 'string' && {
			htmlWhitespaceSensitivity,
		}),
		...(typeof printWidth === 'number' && {
			printWidth,
		}),
		...(singleAttributePerLine !== undefined && {
			singleAttributePerLine,
		}),
	};
}

/**
 * Removes Markdown parser state that a nested format call must not inherit.
 */
export function omitParserOptions(options: FormatOptions): FormatOptions {
	/* oxlint-disable eslint/no-unused-vars */
	const {
		__embeddedInHtml,
		astFormat,
		checkIgnorePragma,
		cursorOffset,
		getVisitorKeys,
		insertPragma,
		locEnd,
		locStart,
		originalText,
		parentParser,
		parser,
		printer,
		rangeEnd,
		rangeStart,
		requirePragma,
		...formattingOptions
	} = options;
	/* oxlint-enable eslint/no-unused-vars */

	return formattingOptions;
}
