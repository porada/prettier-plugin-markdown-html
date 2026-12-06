import type { ParserOptions, Plugin, Printer } from 'prettier';
import type { RoleSentinels } from '../check-printed-regions/printed-fragments/index.ts';
import type { AST, ParserName } from '../types/index.d.ts';
import * as prettier from 'prettier';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import { omitParserOptions } from '../format-html/index.ts';

/**
 * Prints the tree as laid out. Embedded trees still use the original plugins.
 */
export default async function printTrial(
	root: AST.Node,
	options: ParserOptions,
	{ markers, paragraphStartSuffix }: RoleSentinels,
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
		preprocess(ast, printOptions) {
			// The outer tree is ready to print. Restore the original plugin
			// list so Prettier can select hooks for each embedded tree.
			printOptions.plugins = options.plugins;
			return ast;
		},
		// Locate fragments and their surrounding paragraph boundaries.
		print(path, printOptions, print, args) {
			const printed = printer.print(path, printOptions, print, args);
			const sentinel = markers.get(path.node);

			if (sentinel === undefined) {
				return printed;
			}

			return path.node.type === 'paragraph'
				? [`${sentinel}${paragraphStartSuffix}`, printed, sentinel]
				: [sentinel, printed];
		},
	};
	const astFormat = options.astFormat as string;
	const parser = options.parser as ParserName;
	const trialPlugin: Plugin<AST.Node> = {
		parsers: {
			[parser]: {
				...markdownParsers[parser],
				astFormat,
				locEnd: options.locEnd,
				locStart: options.locStart,
			},
		},
		printers: { [astFormat]: trialPrinter },
	};

	const { formatted } = await __debug.formatAST(root, {
		...omitParserOptions(options),
		originalText: options.originalText,
		parser,
		plugins: [...options.plugins, trialPlugin],
	});

	// The role check reparses the result, which needs line feeds.
	return formatted.replaceAll(/\r\n?/g, '\n');
}
