import type { ParserOptions, Plugin, Printer } from 'prettier';
import type { AST } from '../types/index.d.ts';
import * as prettier from 'prettier';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import { omitParserOptions } from '../format-html/index.ts';

/**
 * Prints a laid-out syntax tree as this formatting operation would, without
 * preprocessing it again.
 */
export default async function printTrial(
	root: AST.Node,
	options: ParserOptions,
	sentinels: ReadonlyMap<AST.Node, string>,
	printer: Printer<AST.Node>
): Promise<string> {
	const { __debug } = prettier as unknown as {
		__debug: {
			formatAST: (
				ast: unknown,
				options: unknown
			) => Promise<{ formatted: string }>;
		};
	};
	const trialPrinter: Printer<AST.Node> = {
		...printer,
		preprocess: undefined,
		// A sentinel before a fragment locates it in the printed text
		print(path, printOptions, print, args) {
			const printed = printer.print(path, printOptions, print, args);
			const sentinel = sentinels.get(path.node);

			return sentinel === undefined ? printed : [sentinel, printed];
		},
	};
	const trialPlugin: Plugin = {
		parsers: {
			markdown: markdownParsers.markdown,
			remark: markdownParsers.remark,
		},
		printers: { mdast: trialPrinter },
	};

	const { formatted } = await __debug.formatAST(root, {
		...omitParserOptions(options),
		originalText: options.originalText,
		parser: options.parser,
		plugins: [...options.plugins, trialPlugin],
	});

	// The role check reparses the result, which needs line feeds
	return formatted.replaceAll(/\r\n?/g, '\n');
}
