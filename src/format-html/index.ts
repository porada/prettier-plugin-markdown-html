import type { Options, ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import * as prettier from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import { reportFormatterFailure } from '../report-error/index.ts';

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
 * Formats HTML with fragment options overriding their Prettier counterparts.
 */
export default async function formatHTML(
	text: string,
	options?: Options | ParserOptions,
	position?: AST.Point
): Promise<string> {
	const htmlOptions = getHTMLOptions(options);

	try {
		const formatted = await prettier.format(text, htmlOptions);
		return trimHTMLWhitespace(formatted);
	} catch (error: unknown) {
		reportFormatterFailure({
			cause: error,
			position,
		});
	}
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
	plugins = [],
}: Pick<Options, 'plugins'>): boolean {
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
	options?: Options | ParserOptions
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
async function parseHTML(
	text: string,
	options: Options | ParserOptions | undefined
): Promise<void> {
	// Prettier exposes parsing with the configured plugins only for debugging.
	const { __debug } = prettier as unknown as {
		__debug: {
			parse: (text: string, options: Options) => Promise<unknown>;
		};
	};

	await __debug.parse(text, getHTMLOptions(options));
}

/**
 * Returns the options for formatting an HTML fragment, letting the plugin’s
 * fragment options override Prettier’s matching options.
 */
function getHTMLOptions(options: Options | ParserOptions | undefined): Options {
	const formattingOptions = omitParserOptions(options);
	const {
		filepath,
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

		// Plugins can use the Markdown file’s path to locate their
		// configuration. Without an `.htm` or `.html` extension, Prettier
		// preserves `DOCTYPE` case, which can determine whether the reference
		// renderer recognizes an HTML block.
		filepath: filepath?.replace(/(?:\.html?)+$/, ''),
		parser: 'html',
		plugins: [pluginHTML, ...(formattingOptions.plugins ?? [])],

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
export function omitParserOptions(
	options: Options | ParserOptions | undefined
): Options {
	if (!options) {
		return {};
	}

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
