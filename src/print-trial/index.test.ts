import type { Options, ParserOptions, Printer } from 'prettier';
import type { AST } from '../types/index.d.ts';
import * as prettier from 'prettier';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { assert, expect, onTestFinished, test, vi } from 'vite-plus/test';
import * as pluginMarkdownHTML from '../index.ts';

const MARKDOWN_PARSER_NAMES = ['markdown', 'remark'] as const;
const EMBEDDED_MARKDOWN = '    foo\n\n<div   >bar</div>';
const TEST_MARKDOWN = `\`\`\`md\n${EMBEDDED_MARKDOWN}\n\`\`\`\n\n<div   >baz</div>\n`;

const { __debug } = prettier as unknown as {
	__debug: {
		formatAST: (
			ast: unknown,
			options: Options
		) => Promise<{ formatted: string }>;
	};
};

test.each(MARKDOWN_PARSER_NAMES)(
	'prints embedded Markdown with its native layout during the trial with the `%s` parser',
	async (parser) => {
		const options = { parser, tabWidth: 4 };
		const plain = await prettier.format(TEST_MARKDOWN, options);
		const expectedOutput = plain.replace('<div   >baz', '<div>baz');
		const configured = { ...options, plugins: [pluginMarkdownHTML] };
		const formatAST = vi.spyOn(__debug, 'formatAST');
		onTestFinished(() => {
			formatAST.mockRestore();
		});
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});

		const output = await prettier.format(TEST_MARKDOWN, configured);

		expect(formatAST).toHaveBeenCalledTimes(1);

		const [trial] = formatAST.mock.results;
		assert(trial?.type === 'return');
		const { formatted } = await trial.value;

		expect(formatted).toBe(
			expectedOutput.replace('<div>baz', '\u0001<div>baz')
		);
		expect(output).toBe(expectedOutput);
		await expect(prettier.format(output, configured)).resolves.toBe(output);
		expect(warn).not.toHaveBeenCalled();
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'uses the configured embedded printer during the trial with the `%s` parser',
	async (parser) => {
		const nativePrinter = pluginMarkdown.printers.mdast;
		const prepare =
			vi.fn<
				(
					receiver: Printer | undefined,
					options: Partial<ParserOptions>
				) => void
			>();
		const printer: Printer<AST.Node> = {
			...nativePrinter,
			preprocess(ast, options) {
				const {
					astFormat,
					originalText,
					parentParser,
					parser,
					tabWidth,
				} = options;
				prepare(this, {
					astFormat,
					originalText,
					parentParser,
					parser,
					tabWidth,
				});
				return nativePrinter.preprocess!(ast, options);
			},
		};
		const plugin = {
			parsers: pluginMarkdown.parsers,
			printers: { mdast: printer },
		};
		const options = { parser, plugins: [plugin], tabWidth: 4 };

		await prettier.format(TEST_MARKDOWN, options);

		expect(prepare).toHaveBeenCalledTimes(2);

		const [outer, embedded] = prepare.mock.calls;
		assert(outer && embedded);
		const [, outerOptions] = outer;
		const [embeddedReceiver, embeddedOptions] = embedded;
		prepare.mockClear();

		await prettier.format(TEST_MARKDOWN, {
			...options,
			plugins: [...options.plugins, pluginMarkdownHTML],
		});

		expect(prepare).toHaveBeenCalledTimes(3);
		expect(prepare.mock.calls.map(([, options]) => options)).toStrictEqual([
			outerOptions,
			embeddedOptions,
			embeddedOptions,
		]);
		expect(prepare.mock.calls[0]?.[0]).toBe(printer);
		expect(prepare.mock.calls[1]?.[0]).toBe(embeddedReceiver);
		expect(prepare.mock.calls[2]?.[0]).toBe(embeddedReceiver);
	}
);
