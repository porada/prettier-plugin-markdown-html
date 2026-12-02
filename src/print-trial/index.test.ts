import type { Options } from 'prettier';
import * as prettier from 'prettier';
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
