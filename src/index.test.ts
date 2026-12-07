import type { Options, ParserOptions, Plugin } from 'prettier';
import type { PluginOptions } from './index.ts';
import type { AST } from './types/index.d.ts';
import { format, formatWithCursor } from 'prettier';
import { parsers as babelParsers } from 'prettier/plugins/babel';
import * as pluginHTML from 'prettier/plugins/html';
import {
	parsers as markdownParsers,
	printers as markdownPrinters,
} from 'prettier/plugins/markdown';
import { parsers as cssParsers } from 'prettier/plugins/postcss';
import { format as standaloneFormat } from 'prettier/standalone';
import {
	assert,
	expect,
	expectTypeOf,
	onTestFinished,
	test,
	vi,
} from 'vite-plus/test';
import * as pluginMarkdownHTML from './index.ts';

test('exposes correct public API', () => {
	expectTypeOf(pluginMarkdownHTML).toExtend<Plugin>();

	expect(pluginMarkdownHTML).toHaveProperty('options');
	expect(pluginMarkdownHTML).toHaveProperty('parsers');
	expect(pluginMarkdownHTML).toHaveProperty('printers');

	expect(pluginMarkdownHTML.parsers).toHaveProperty('markdown');
	expect(pluginMarkdownHTML.parsers).toHaveProperty('remark');
	expect(pluginMarkdownHTML.printers).toHaveProperty('markdown-html-mdast');
	expect(pluginMarkdownHTML.parsers?.markdown?.astFormat).toBe(
		'markdown-html-mdast'
	);
	expect(pluginMarkdownHTML.parsers?.remark?.astFormat).toBe(
		'markdown-html-mdast'
	);

	expectTypeOf<PluginOptions>().toEqualTypeOf<{
		htmlFragmentBracketSameLine?: Options['bracketSameLine'];
		htmlFragmentEmbeddedLanguageFormatting?: Options['embeddedLanguageFormatting'];
		htmlFragmentPrintWidth?: Options['printWidth'];
		htmlFragmentSingleAttributePerLine?: Options['singleAttributePerLine'];
		htmlFragmentWhitespaceSensitivity?: Options['htmlWhitespaceSensitivity'];
	}>();
});

const MARKDOWN_PARSER_NAMES = ['markdown', 'remark'] as const;

async function formatWithNotices(
	input: string,
	options: Options
): Promise<{ notices: unknown[][]; output: string }> {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);

	try {
		const output = await format(input, options);

		return { notices: [...warn.mock.calls], output };
	} finally {
		warn.mockRestore();
	}
}

// Include the root, paragraph, and text node in the requested depth.
const NESTING_CASES = [
	{
		nest: (depth: number) => `${'> '.repeat(depth - 3)}baz\n`,
		nesting: 'block quotes',
	},
	{
		nest: (depth: number) =>
			`${'> '.repeat((depth - 3) % 2)}${'- '.repeat(Math.floor((depth - 3) / 2))}baz\n`,
		nesting: 'lists',
	},
	{
		nest: (depth: number) =>
			`${'*foo '.repeat(depth - 3)}baz${'*'.repeat(depth - 3)}\n`,
		nesting: 'emphasis',
	},
];

function nestInBlockQuotes(depth: number): string {
	return NESTING_CASES[0]!.nest(depth);
}

function quoteBeyondDepthLimit(markdown: string): string {
	return markdown.replaceAll(/^(?=[\s\S])/gmu, '> '.repeat(101));
}

// Use these blocks to check whether rejection reaches the end of the document.
const LATER_HTML =
	'\n\nPara <b   class="x">ok</b>.\n\n<p   class=\'y\'>later</p>\n';

// These characters can mark fragments in the trial print.
const MARKER_CHARACTERS = [
	...Array.from({ length: 31 }, (_, index) =>
		String.fromCodePoint(index + 1)
	).filter((character) => !/[\t\n\r]/.test(character)),
	...Array.from({ length: 32 }, (_, index) =>
		String.fromCodePoint(0x80 + index)
	),
	...Array.from({ length: 112 }, (_, index) =>
		String.fromCodePoint(0x3_00 + index)
	),
];

const TEST_MARKDOWN = `
<p align="center">
    <a href="#">
        <picture>
            <source srcset="#" media="(prefers-color-scheme: dark)" />
            <source srcset="#" media="(prefers-color-scheme: light)" />
            <img src="#" width="520" alt="" />
        </picture>
    </a>
</p>


<h1 align="center">
    prettier-plugin-markdown-html
</h1>

## Description

<p align="center">
    Format raw HTML in&nbsp;Markdown with&nbsp;Prettier.
</p>

Comes without any additional dependencies.

<p align="center">
    <a href="#"><img src="#" alt="" /></a>
    <a href="#"><img src="#" alt="" /></a>
    <a href="#"><img src="#" alt="" /></a>

</p>
<p><a href="#"><img src="#" alt="" /></a></p>

<!-- <p><a href="#">
<img src="#" alt="" /></a></p> -->

<div>
&nbsp;
</div>

## Example

<details> <summary>Show example</summary>

\`\`\`html
<p align="center">

<a href="#">
	<img src="#" alt="" title="Format raw HTML in Markdown with Prettier" />
</a>

</p>
\`\`\`

</details>
<div>
&nbsp;
</div>
`;

test('formats raw HTML in Markdown', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('formats raw HTML with the `remark` parser', async () => {
	const input = '<div id = "foo">bar</div>\n';
	const options = {
		parser: 'remark' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<div id="foo">bar</div>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('leaves raw HTML in unrelated `mdast` parsers to plain Prettier', async () => {
	const aliasPlugin: Plugin = {
		parsers: { 'markdown-alias': markdownParsers.markdown },
	};
	const input = '<div id = "foo">bar</div>\n\nCopyright <year>.\n';
	const baseline = { parser: 'markdown-alias', plugins: [aliasPlugin] };
	const options = {
		...baseline,
		plugins: [...baseline.plugins, pluginMarkdownHTML],
	};
	const expectedResult = await formatWithNotices(input, baseline);

	const { notices, output } = await formatWithNotices(input, options);

	expect(expectedResult.output).toBe(input);
	expect(expectedResult.notices).toStrictEqual([]);
	expect(output).toBe(expectedResult.output);
	expect(notices).toHaveLength(expectedResult.notices.length);
});

test('leaves an unrelated `mdast` parser to its fallback printer', async () => {
	const aliasPlugin: Plugin = {
		parsers: { 'markdown-alias': markdownParsers.markdown },
	};
	const printerPlugin: Plugin = {
		defaultOptions: { tabWidth: 6 },
		printers: {
			mdast: {
				print: (_path, { tabWidth }) => `Tab width is ${tabWidth}`,
			},
		},
	};
	const input = 'Plain text\n';
	const baseline = {
		parser: 'markdown-alias',
		plugins: [aliasPlugin, printerPlugin],
	};
	const options = {
		...baseline,
		plugins: [...baseline.plugins, pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, baseline);

	const output = await format(input, options);

	expect(expectedOutput).toBe('Tab width is 6');
	expect(output).toBe(expectedOutput);
});

test.each(MARKDOWN_PARSER_NAMES)(
	'uses Prettier’s built-in Markdown hooks with the `%s` parser',
	async (parser) => {
		const parse = vi.fn(markdownParsers[parser].parse);
		const preprocess = vi.fn(markdownPrinters.mdast.preprocess);
		const earlierPlugin: Plugin = {
			parsers: {
				[parser]: { ...markdownParsers[parser], parse },
			},
			printers: {
				mdast: { ...markdownPrinters.mdast, preprocess },
			},
		};
		const input = '*   See <span id = "foo">bar</span>\n';
		const options = {
			parser,
			plugins: [earlierPlugin, pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe('- See <span id="foo">bar</span>\n');
		await expect(format(output, options)).resolves.toBe(output);
		expect(parse).not.toHaveBeenCalled();
		expect(preprocess).not.toHaveBeenCalled();
	}
);

test('formats HTML with optional end tags', async () => {
	const input = '<ul><li id = "foo">bar<li id = "baz">qux</ul>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<ul>
		  <li id="foo">bar</li>
		  <li id="baz">qux</li>
		</ul>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('formats inline HTML in paragraphs', async () => {
	const input = 'Before <span id = "foo" class = "bar">baz</span> After\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		singleAttributePerLine: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"Before <span id="foo" class="bar">baz</span> After
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each(['script', 'style', 'textarea', 'title'])(
	'rejects inline raw text `%s` elements',
	async (tagName) => {
		const input = `Before <${tagName} id = "foo" class = "bar">baz</${tagName}> After\n`;

		const { notices, output } = await formatWithNotices(input, {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		expect(notices).toHaveLength(1);
	}
);

test.each(['script', 'style', 'textarea', 'title'])(
	'leaves paragraphs with inline `%s` elements to plain Prettier',
	async (tagName) => {
		const content = {
			script: `const html = "<b id='foo'>";`,
			style: `b::before { content: "<b id='foo'>"; }`,
			textarea: `<b id='foo'>bar</b>`,
			title: `<b id='foo'>bar</b>`,
		}[tagName];
		const input = `Before <${tagName} id = "foo">${content}</${tagName}> <span id = "bar">baz</span> After\n`;
		// The width keeps the line unwrapped, so only the tags change.
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			printWidth: 120,
		};

		const { output } = await formatWithNotices(input, options);
		const expectedOutput = await format(input, {
			parser: 'markdown',
			printWidth: 120,
		});

		expect(output).toBe(expectedOutput);
	}
);

test.each([
	{
		input: 'Before <title id = "foo">bar **baz</title> qux**\n',
		parserName: 'markdown',
	},
	{
		input: 'Before **<title id = "foo">bar** baz</title> After\n',
		parserName: 'markdown',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\nbaz</textarea> After\n',
		parserName: 'markdown',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<b id="baz">qux</b>\n\n</textarea> After\n',
		parserName: 'markdown',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<div></textarea><section>\n\n<aside>baz</aside>\n</section>\n',
		parserName: 'markdown',
	},
	{
		input: '> Before <textarea>foo\n>\n> <script>\n>\n> bar</script>\n>\n> </textarea>\n',
		parserName: 'markdown',
	},
	{
		input: 'Before <title id = "foo">bar **baz</title> qux**\n',
		parserName: 'remark',
	},
	{
		input: 'Before **<title id = "foo">bar** baz</title> After\n',
		parserName: 'remark',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\nbaz</textarea> After\n',
		parserName: 'remark',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<b id="baz">qux</b>\n\n</textarea> After\n',
		parserName: 'remark',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<div></textarea><section>\n\n<aside>baz</aside>\n</section>\n',
		parserName: 'remark',
	},
	{
		input: '> Before <textarea>foo\n>\n> <script>\n>\n> bar</script>\n>\n> </textarea>\n',
		parserName: 'remark',
	},
] as const)(
	'leaves raw text that takes in later Markdown to plain Prettier with the `$parserName` parser',
	async ({ input, parserName }) => {
		const { notices, output } = await formatWithNotices(input, {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, { parser: parserName }));
		expect(notices).toHaveLength(1);
	}
);

test.each([
	['cr', 'markdown', '<div id="foo" class="bar">baz</div>\n'],
	['cr', 'markdown', '> <div id="foo" class="bar">baz</div>\n'],
	['cr', 'markdown', '- <div id="foo" class="bar">baz</div>\n'],
	['cr', 'markdown', 'Before <span id="foo" class="bar">baz</span> After\n'],
	['cr', 'remark', '<div id="foo" class="bar">baz</div>\n'],
	['cr', 'remark', '> <div id="foo" class="bar">baz</div>\n'],
	['cr', 'remark', '- <div id="foo" class="bar">baz</div>\n'],
	['cr', 'remark', 'Before <span id="foo" class="bar">baz</span> After\n'],
	['crlf', 'markdown', '<div id="foo" class="bar">baz</div>\n'],
	['crlf', 'markdown', '> <div id="foo" class="bar">baz</div>\n'],
	['crlf', 'markdown', '- <div id="foo" class="bar">baz</div>\n'],
	[
		'crlf',
		'markdown',
		'Before <span id="foo" class="bar">baz</span> After\n',
	],
	['crlf', 'remark', '<div id="foo" class="bar">baz</div>\n'],
	['crlf', 'remark', '> <div id="foo" class="bar">baz</div>\n'],
	['crlf', 'remark', '- <div id="foo" class="bar">baz</div>\n'],
	['crlf', 'remark', 'Before <span id="foo" class="bar">baz</span> After\n'],
] as const)(
	'respects `endOfLine` set to `%s` with the `%s` parser',
	async (endOfLine, parserName, input) => {
		const options = {
			endOfLine,
			parser: parserName,
			plugins: [pluginMarkdownHTML],
			singleAttributePerLine: true,
		};
		const separator = { cr: '\r', crlf: '\r\n' }[endOfLine];
		const expectedOutput = await format(input, {
			...options,
			endOfLine: 'lf',
		});

		const output = await format(input, options);

		expect(output).toBe(expectedOutput.replaceAll('\n', separator));
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('keeps bundled languages available inside embedded Markdown', async () => {
	const uppercase: Plugin = {
		languages: [{ name: 'uppercase', parsers: ['uppercase'] }],
		parsers: {
			uppercase: {
				astFormat: 'uppercase',
				locEnd: (value: string) => value.length,
				locStart: () => 0,
				parse: (text) => text,
			},
		},
		printers: {
			uppercase: {
				print: (path) => String(path.node).trim().toUpperCase(),
			},
		},
	};
	const bundle = {
		...pluginMarkdownHTML,
		languages: uppercase.languages,
		parsers: { ...pluginMarkdownHTML.parsers, ...uppercase.parsers },
		printers: { ...pluginMarkdownHTML.printers, ...uppercase.printers },
	};
	const input = '~~~~md\n```uppercase\nhello\n```\n~~~~\n';
	const expected = await format(input, {
		parser: 'markdown',
		plugins: [uppercase],
	});
	const options = { parser: 'markdown', plugins: [bundle] };

	expect(expected).toContain('\nHELLO\n');

	const output = await format(input, options);

	expect(output).toBe(expected);
	await expect(format(output, options)).resolves.toBe(output);
});

test('gives embedded formatters the effective `endOfLine` while checking the layout', async () => {
	const parse = vi.fn((_text: string, _options: ParserOptions) => ({
		type: 'foo',
	}));
	const fooPlugin: Plugin = {
		languages: [{ name: 'foo', parsers: ['foo'] }],
		parsers: {
			foo: {
				astFormat: 'foo',
				locEnd: () => 0,
				locStart: () => 0,
				parse,
			},
		},
		printers: { foo: { print: () => 'baz' } },
	};
	const options = {
		endOfLine: 'crlf' as const,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML, fooPlugin],
	};

	const output = await format(
		'<div   >qux</div>\n\n```foo\nquux\n```\n',
		options
	);

	expect(output).toBe('<div>qux</div>\r\n\r\n```foo\r\nbaz\r\n```\r\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(
		new Set(parse.mock.calls.map(([, { endOfLine }]) => endOfLine))
	).toStrictEqual(new Set(['crlf']));
});

test('formats block HTML in block quotes and list items', async () => {
	const input = `> <div id = "foo" class = "bar"><span>baz</span></div>

- qux

  <div id = "foo" class = "bar"><span>baz</span></div>
`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		singleAttributePerLine: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"> <div
		>   id="foo"
		>   class="bar"
		> >
		>   <span>baz</span>
		> </div>

		- qux

		  <div
		    id="foo"
		    class="bar"
		  >
		    <span>baz</span>
		  </div>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps inline HTML compact in headings and table cells', async () => {
	const input = `## Before <span id = "foo" class = "bar">baz</span> After

| Before <span id = "foo" class = "bar">baz</span> After |
| --- |
`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		singleAttributePerLine: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"## Before <span id="foo" class="bar">baz</span> After

		| Before <span id="foo" class="bar">baz</span> After |
		| -------------------------------------------------- |
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each(MARKDOWN_PARSER_NAMES)(
	'leaves malformed HTML and ignore directives in setext headings to plain Prettier in debug mode with the %s parser',
	async (parser) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input = `<section   >

Release <span>notes</br>
=======================

Install <!-- prettier-ignore --> <kbd   >S</kbd>
------------------------------------------------

<!-- prettier-ignore -->

Tips   <kbd   >Q</kbd>
======================

# Save <kbd   >S</kbd>

</section>
`;
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, baseline);
		const expectedOutput = plain
			.replace('<section   >', '<section>')
			.replace('# Save <kbd   >', '# Save <kbd>');

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(formatWithNotices(output, options)).resolves.toStrictEqual(
			{
				notices: [],
				output,
			}
		);
		expect(notices).toStrictEqual([]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'throws in debug mode when a setext heading leaves a pre element open with the %s parser',
	async (parser) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input =
			'Release <pre>notes</br>\n======================\n\nAfter <b   class="x">ok</b>.\n';
		const options = { parser, plugins: [pluginMarkdownHTML] };

		await expect(format(input, options)).rejects.toHaveProperty(
			'loc.start',
			{ column: 9, line: 1 }
		);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				depth: 'within the depth limit',
				input: 'Release <pre>notes</br>\n======================\n',
			},
			{
				depth: 'beyond the depth limit',
				input: quoteBeyondDepthLimit(
					'Release <pre>notes</br>\n======================\n'
				),
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'raises nothing for a setext heading opening `pre` $depth with `$parser`',
	async ({ input, parser }) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });

		await expect(format(input, options)).resolves.toBe(expectedOutput);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'preserves an ATX heading when formatting its inline tag introduces a newline with the %s parser',
	async (parser) => {
		const input =
			'# See <span onclick="const a = 1; const b = 2;">setup</span>\n';
		const baseline = { parser };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, baseline);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'preserves a table cell when its inline tag formats across lines with the `%s` parser',
	async (parserName) => {
		const input = `| Key | *<span onclick="const a = 1; const b = 2;">B</span>* |
| --- | --- |
| Go | <span onclick='alert( "ready" )'>Open</span> |
`;
		const baseline = { parser: parserName, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(
			input.replace(
				`onclick='alert( "ready" )'`,
				`onclick="alert('ready')"`
			),
			baseline
		);

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toHaveLength(1);
		expect(warn).toHaveBeenCalledTimes(1);
	}
);

test.each([
	{
		input: '<img id="foo" src="bar.png">\n',
		output: '<img id="foo" src="bar.png" />\n',
	},
	{
		input: '<a href="foo">\n<img id="bar" src="baz.png">\n</a>\n',
		output: `<a href="foo">
  <img
    id="bar"
    src="baz.png"
  />
</a>
`,
	},
	{
		input: '<a href="foo">\n\n</a>\n<img id="bar" src="baz.png">\n',
		output: `<a href="foo">

</a>
<img
  id="bar"
  src="baz.png"
/>
`,
	},
])(
	'formats HTML blocks that start with non-block tags without splitting their first line',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			printWidth: 20,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('keeps the first tag of a non-block HTML block on its own line', async () => {
	const input = '<span id="foo" class="bar">\nbaz\n</span>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 20,
	};

	const output = await format(input, options);

	expect(output).toBe('<span id="foo" class="bar">\n  baz\n</span>\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('preserves blank lines between nested HTML blocks', async () => {
	const input = `> <div id="foo">bar</div>
>
> <div id="baz">qux</div>
`;

	const output = await format(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(input);
});

test.each([
	{
		input: '<div>\n\nfoo\n\n</div>*bar*\n',
		output: '<div>\n\nfoo\n\n</div>\n*bar*\n',
	},
	{
		input: '<div>\n\nfoo\n\n</div>\n_bar_\n',
		output: '<div>\n\nfoo\n\n</div>\n_bar_\n',
	},
	{
		input: '<div>\n<section>\n\nfoo\n\n</section> </div> *bar*\n',
		output: '<div>\n  <section>\n\nfoo\n\n</section>\n</div>\n*bar*\n',
	},
	{
		input: '> <div>\n>\n> foo\n>\n> </div>*bar*\n',
		output: '> <div>\n>\n> foo\n>\n> </div>\n> *bar*\n',
	},
	{
		input: '- <div>\n\n  foo\n\n  </div>*bar*\n',
		output: '- <div>\n\n  foo\n\n  </div>\n  *bar*\n',
	},
])(
	'keeps text after closing tags inside its HTML block',
	async ({ input, output: expectedOutput }) => {
		for (const parserName of MARKDOWN_PARSER_NAMES) {
			const options = {
				parser: parserName,
				plugins: [pluginMarkdownHTML],
			};

			const output = await format(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
		}
	}
);

test.each([
	{
		input: '<div><b>foo</b></div> \n\nbar\n',
		output: '<div><b>foo</b></div>\n \n\nbar\n',
		place: 'after a closing tag',
	},
	{
		input: '<div> \n\nfoo\n\n</div>\n',
		output: '<div>\n   \n\nfoo\n\n</div>\n',
		place: 'after an opening tag',
	},
	{
		input: '<div>\n\nfoo\n\n</div> \n\nbar\n',
		output: '<div>\n\nfoo\n\n</div>\n \n\nbar\n',
		place: 'after the closing tag of a spanning element',
	},
	{
		input: '> <div><b>foo</b></div>　\n\nbar\n',
		output: '> <div><b>foo</b></div>\n> 　\n\nbar\n',
		place: 'after a tag in a block quote',
	},
	{
		input: '- foo\n\n  <div><b>bar</b></div>﻿\n\nbaz\n',
		output: '- foo\n\n  <div><b>bar</b></div>\n  ﻿\n\nbaz\n',
		place: 'after a tag in a list item',
	},
	{
		input: "<!-- foo --> \n<div  class='bar'>baz</div>\n\nqux\n",
		output: '<!-- foo --> \n<div class="bar">baz</div>\n\nqux\n',
		place: 'after a comment',
	},
])(
	'keeps non-ASCII whitespace $place',
	async ({ input, output: expectedOutput }) => {
		for (const parserName of MARKDOWN_PARSER_NAMES) {
			const options = {
				parser: parserName,
				plugins: [pluginMarkdownHTML],
			};

			const output = await format(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
		}
	}
);

test('leaves a `pre` block followed by non-ASCII whitespace to plain Prettier', async () => {
	const input = '<pre>foo</pre> \n\nbar\n';

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toHaveLength(1);
});

test.each([
	{
		input: '<div title="\n\n<div>"></div>\n',
		parserName: 'markdown',
		prefix: '',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		parserName: 'markdown',
		prefix: '  ',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		parserName: 'markdown',
		prefix: '> ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		parserName: 'markdown',
		prefix: '',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		parserName: 'markdown',
		prefix: '  ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		parserName: 'markdown',
		prefix: '> ',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		parserName: 'remark',
		prefix: '',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		parserName: 'remark',
		prefix: '  ',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		parserName: 'remark',
		prefix: '> ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		parserName: 'remark',
		prefix: '',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		parserName: 'remark',
		prefix: '  ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		parserName: 'remark',
		prefix: '> ',
	},
] as const)(
	'leaves HTML that blank lines split inside a tag or raw text to plain Prettier with the `$parserName` parser',
	async ({ input, parserName, prefix }) => {
		const content = input
			.trimEnd()
			.split('\n')
			.map((line) => (line ? `${prefix}${line}` : prefix.trimEnd()))
			.join('\n');
		const markdown = `${prefix === '  ' ? '- baz\n\n' : ''}${content}\n`;

		const { notices, output } = await formatWithNotices(markdown, {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(markdown, { parser: parserName }));
		expect(notices).toHaveLength(1);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'leaves attribute values that whitespace-only lines split to plain Prettier with the `%s` parser',
	async (parserName) => {
		const input = '<div title="\n  \n<div>"></div>\n';

		const { notices, output } = await formatWithNotices(input, {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, { parser: parserName }));
		expect(notices).toHaveLength(1);
	}
);

test.each([
	{
		embeddedLanguageFormatting: 'auto',
		input: '- foo\n\n  <script>\n  foo()\n\n  bar()\n  </script>\n',
		output: '- foo\n\n  <script>\n    foo();\n\n    bar();\n  </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '> - foo\n>\n>   <script>\n>   foo()\n>\n>   bar()\n>   </script>\n',
		output: '> - foo\n>\n>   <script>\n>     foo();\n>\n>     bar();\n>   </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '> <script>\n> foo()\n>\n> bar()\n> </script>\n',
		output: '> <script>\n>   foo();\n>\n>   bar();\n> </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '> > <script>\n> > foo()\n> >\n> > bar()\n> > </script>\n',
		output: '> > <script>\n> >   foo();\n> >\n> >   bar();\n> > </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '- foo\n\n  <script>\n  foo()\n\n  bar()\n  </script>\n',
		output: '- foo\n\n  <script>\n    foo()\n\n    bar()\n  </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '> - foo\n>\n>   <script>\n>   foo()\n>\n>   bar()\n>   </script>\n',
		output: '> - foo\n>\n>   <script>\n>     foo()\n>\n>     bar()\n>   </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '> <script>\n> foo()\n>\n> bar()\n> </script>\n',
		output: '> <script>\n>   foo()\n>\n>   bar()\n> </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '> > <script>\n> > foo()\n> >\n> > bar()\n> > </script>\n',
		output: '> > <script>\n> >   foo()\n> >\n> >   bar()\n> > </script>\n',
		parserName: 'markdown',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '- foo\n\n  <script>\n  foo()\n\n  bar()\n  </script>\n',
		output: '- foo\n\n  <script>\n    foo();\n\n    bar();\n  </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '> - foo\n>\n>   <script>\n>   foo()\n>\n>   bar()\n>   </script>\n',
		output: '> - foo\n>\n>   <script>\n>     foo();\n>\n>     bar();\n>   </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '> <script>\n> foo()\n>\n> bar()\n> </script>\n',
		output: '> <script>\n>   foo();\n>\n>   bar();\n> </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'auto',
		input: '> > <script>\n> > foo()\n> >\n> > bar()\n> > </script>\n',
		output: '> > <script>\n> >   foo();\n> >\n> >   bar();\n> > </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '- foo\n\n  <script>\n  foo()\n\n  bar()\n  </script>\n',
		output: '- foo\n\n  <script>\n    foo()\n\n    bar()\n  </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '> - foo\n>\n>   <script>\n>   foo()\n>\n>   bar()\n>   </script>\n',
		output: '> - foo\n>\n>   <script>\n>     foo()\n>\n>     bar()\n>   </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '> <script>\n> foo()\n>\n> bar()\n> </script>\n',
		output: '> <script>\n>   foo()\n>\n>   bar()\n> </script>\n',
		parserName: 'remark',
	},
	{
		embeddedLanguageFormatting: 'off',
		input: '> > <script>\n> > foo()\n> >\n> > bar()\n> > </script>\n',
		output: '> > <script>\n> >   foo()\n> >\n> >   bar()\n> > </script>\n',
		parserName: 'remark',
	},
] as const)(
	'prints empty HTML lines without trailing container whitespace when `embeddedLanguageFormatting` is `$embeddedLanguageFormatting` with the `$parserName` parser',
	async ({
		embeddedLanguageFormatting,
		input,
		output: expectedOutput,
		parserName,
	}) => {
		const options = {
			embeddedLanguageFormatting,
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'leaves tags that blank lines split across variable block quote prefixes to plain Prettier with the `%s` parser',
	async (parserName) => {
		const input = '> > <div title="\n> >\n>><div>"></div>\n';

		const { notices, output } = await formatWithNotices(input, {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, { parser: parserName }));
		expect(notices).toHaveLength(1);
	}
);

test('leaves elements around a tag split across HTML nodes to plain Prettier', async () => {
	const input = `<section>
<div title="

<aside>">

</div>
</section>

<p>foo</p>
`;

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toHaveLength(1);
});

test('leaves a root tag split across HTML nodes to plain Prettier', async () => {
	const input = `<div title="

<aside>">

</div>
`;

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toHaveLength(1);
});

test('leaves HTML blocks after tabs in list items to plain Prettier', async () => {
	const input = '- foo\n\t<details><span>\n\tbar\n';

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toHaveLength(1);
});

test('respects `bracketSameLine`', async () => {
	const input = '<div id="foo" class="bar" title="baz">qux</div>\n';
	const options = {
		bracketSameLine: false,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 20,
		singleAttributePerLine: true,
	};
	const bracketSameLineOptions = { ...options, bracketSameLine: true };

	const outputs = {
		false: await format(input, options),
		true: await format(input, bracketSameLineOptions),
	};

	expect(outputs).toMatchInlineSnapshot(`
		{
		  "false": "<div
		  id="foo"
		  class="bar"
		  title="baz"
		>
		  qux
		</div>
		",
		  "true": "<div
		  id="foo"
		  class="bar"
		  title="baz">
		  qux
		</div>
		",
		}
	`);
	await expect(format(outputs.false, options)).resolves.toBe(outputs.false);
	await expect(format(outputs.true, bracketSameLineOptions)).resolves.toBe(
		outputs.true
	);
});

test('respects `checkIgnorePragma`', async () => {
	const input = `<!-- @noformat -->

<div id = "foo" class = "bar">baz</div>
`;
	const options = {
		checkIgnorePragma: true,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<!-- @noformat -->

		<div id = "foo" class = "bar">baz</div>
		"
	`);
});

test.each([
	['markdown', ''],
	['markdown', '> '],
	['markdown', '- quux\n\n  '],
	['remark', ''],
	['remark', '> '],
	['remark', '- quux\n\n  '],
] as const)(
	'respects `cursorOffset` with the `%s` parser',
	async (parserName, prefix) => {
		const input = `${prefix}<div id = "foo" class = "bar"><span>baz|qux</span></div>\n`;
		const cursorOffset = input.indexOf('|');

		const { cursorOffset: formattedCursorOffset, formatted } =
			await formatWithCursor(input, {
				cursorOffset,
				parser: parserName,
				plugins: [pluginMarkdownHTML],
				singleAttributePerLine: true,
			});

		expect(formatted).not.toBe(input);
		expect(formatted[formattedCursorOffset]).toBe('|');
		expect(formattedCursorOffset).toBe(formatted.indexOf('|'));
	}
);

test('respects `embeddedLanguageFormatting`', async () => {
	const input = `<script>const foo={bar:1,baz:2}</script>

<style>.foo{display:block;color:red;}</style>
`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const autoOptions = {
		...options,
		embeddedLanguageFormatting: 'auto' as const,
	};
	const offOptions = {
		...options,
		embeddedLanguageFormatting: 'off' as const,
	};

	const outputs = {
		auto: await format(input, autoOptions),
		off: await format(input, offOptions),
	};

	expect(outputs).toMatchInlineSnapshot(`
		{
		  "auto": "<script>
		  const foo = { bar: 1, baz: 2 };
		</script>

		<style>
		  .foo {
		    display: block;
		    color: red;
		  }
		</style>
		",
		  "off": "<script>
		  const foo={bar:1,baz:2}
		</script>

		<style>
		  .foo{display:block;color:red;}
		</style>
		",
		}
	`);
	await expect(format(outputs.auto, autoOptions)).resolves.toBe(outputs.auto);
	await expect(format(outputs.off, offOptions)).resolves.toBe(outputs.off);
});

test.each([
	'<!-- prettier-ignore-start -->\n   - foo\n   <br>\n<!-- prettier-ignore-end -->\n',
	'<!-- prettier-ignore -->\n   - foo\n   <br>\n',
])(
	'keeps lazy lines in protected source where plain Prettier prints them',
	async (input) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{
		input: '<div><svg></div>\n\n<p   >foo</p>\n',
		output: '<div><svg></div>\n\n<p>foo</p>\n',
	},
	{
		input: '<div><math></div>\n\n<p   >foo</p>\n',
		output: '<div><math></div>\n\n<p>foo</p>\n',
	},
	{
		input: '<div><object><svg></div>\n\n<source>\n<circle></circle>\n',
		output: '<div><object><svg></div>\n\n<source />\n<circle></circle>\n',
	},
	{
		input: '<svg>\n\n</svg>\n\n<p   >foo</p>\n',
		output: '<svg>\n\n</svg>\n\n<p>foo</p>\n',
	},
	{
		input: 'foo <span><svg></span></svg> bar.\n\n<p   >baz</p>\n',
		output: 'foo <span><svg></span></svg> bar.\n\n<p>baz</p>\n',
	},
	{
		input: '<div><svg><title>foo</title></svg></div>\n\n<p   >bar</p>\n',
		output: '<div><svg><title>foo</title></svg></div>\n\n<p>bar</p>\n',
	},
])(
	'leaves the region containing SVG or MathML tags to plain Prettier',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices: actualNotices, output } = await formatWithNotices(
			input,
			options
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(actualNotices).toHaveLength(1);
	}
);

test('formats embedded code once in documents without HTML', async () => {
	const parse = vi.fn(() => ({ type: 'foo' }));
	const fooPlugin: Plugin = {
		languages: [{ name: 'foo', parsers: ['foo'] }],
		parsers: {
			foo: {
				astFormat: 'foo',
				locEnd: () => 0,
				locStart: () => 0,
				parse,
			},
		},
		printers: { foo: { print: () => 'bar' } },
	};

	const output = await format('```foo\nbaz\n```\n', {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML, fooPlugin],
	});

	expect(output).toBe('```foo\nbar\n```\n');
	expect(parse).toHaveBeenCalledTimes(1);
});

test.each([
	{
		input: '<div>foo</div>\n<x:y></x:y>\n\nbar\n\t```\n\n<div   >foo</div>\n',
	},
	{
		input: 'foo\n\t```\n\n<div   >bar</div>\n\nbaz\n\t```\n\n<div>bar</div>\n',
	},
])(
	'rejects the region whose fragment changes role among identical fragments',
	async ({ input }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices: actualNotices, output } = await formatWithNotices(
			input,
			options
		);

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		expect(actualNotices).toHaveLength(1);
	}
);

test.each([
	MARKER_CHARACTERS.slice(0, 26).join(''),
	MARKER_CHARACTERS.slice(0, -1).join(''),
])(
	'marks every fragment while the source leaves a marker character free',
	async (characters) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(
			`\`\`\`\n${characters}\n\`\`\`\n\n<div   >foo</div>\n\nbar <b   >baz</b> <i   >qux</i>\n`,
			options
		);

		expect(output).toBe(
			`\`\`\`\n${characters}\n\`\`\`\n\n<div>foo</div>\n\nbar <b>baz</b> <i>qux</i>\n`
		);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: '<!-- foo --><div>\n<!-- bar -->\n\n</div>\n',
			},
			{
				input: '- <!-- foo --><div>\n  <!-- bar -->\n\n  </div>\n',
			},
			{
				input: "<!-- foo --><div>\n<p data-x='bar'>baz</p>\n\n</div>\n",
			},
			{
				input: '<!-- foo --><div>\n</div>\n',
			},
			{
				input: '<!-- Comment 1 --><div   >foo</div>\n<!-- Comment 2 -->\n',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'rejects an HTML block that would continue into the next HTML block with the `$parser` parser in $input',
	async ({ input, parser }) => {
		const options = { parser, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, { parser });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toHaveLength(1);
		expect(secondNotices).toHaveLength(1);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'rejects only the nested HTML block that would continue into its neighbor with the `%s` parser',
	async (parser) => {
		const input =
			'<div>\n\n<!-- foo --><p   >bar</p>\n<p   >baz</p>\n\n</div>\n';
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const plain = await format(input, { parser });
		const expectedOutput = plain.replace('<p   >baz</p>', '<p>baz</p>');

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toHaveLength(1);
		expect(secondNotices).toHaveLength(1);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'preserves consecutive comments with the `%s` parser',
	async (parser) => {
		const input = '<!-- Comment 1 -->\n<!-- Comment 2 -->\n';
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(input);
		expect(notices).toStrictEqual([]);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: '<!-- Comment -->\n<div   >foo</div>\n\n<p   >bar</p>\n',
				output: '<!-- Comment -->\n<div>foo</div>\n\n<p>bar</p>\n',
			},
			{
				input: '<div></div><div>\n<!-- Comment -->\n\n</div>\n',
				output: '<div></div>\n<div>\n  <!-- Comment -->\n\n</div>\n',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'formats HTML around comments and leading elements with the `$parser` parser',
	async ({ input, output: expectedOutput, parser }) => {
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test.each([
	{
		input: '<div   >foo</div>\n\n```bar\nbaz\n```\n',
		output: `<div>foo</div>\n\n\`\`\`bar\n${MARKER_CHARACTERS[0]}\n\`\`\`\n`,
	},
	{
		input: '```bar\nbaz\n```\n\n<div   >foo</div>\n',
		output: `\`\`\`bar\n${MARKER_CHARACTERS[0]}\n\`\`\`\n\n<div>foo</div>\n`,
	},
])(
	'tells markers apart from marker characters that embedded formatters print',
	async ({ input, output }) => {
		const barPlugin: Plugin = {
			languages: [{ name: 'bar', parsers: ['bar'] }],
			parsers: {
				bar: {
					astFormat: 'bar',
					locEnd: () => 0,
					locStart: () => 0,
					parse: () => ({ type: 'bar' }),
				},
			},
			printers: { bar: { print: () => MARKER_CHARACTERS[0]! } },
		};
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML, barPlugin],
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test('reports a notice for each region that marker characters running out reject', async () => {
	const input = `\`\`\`\n\0${MARKER_CHARACTERS.join('')}\n\`\`\`\n\n<div   >foo</div>\n\nbar <b   >baz</b>\n`;

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toHaveLength(2);
});

test('reports plain Prettier’s error before marker characters run out when `PRETTIER_DEBUG` is set', async () => {
	const input = `\`\`\`\n${MARKER_CHARACTERS.join('')}\n\`\`\`\n\n<div>foo</div>\n\n\`\`\`js\nconst =\n\`\`\`\n`;

	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const baseline = { parser: 'markdown' };
	const options = { ...baseline, plugins: [pluginMarkdownHTML] };

	let expectedError: unknown;

	try {
		await format(input, baseline);
	} catch (error: unknown) {
		expectedError = error;
	}

	let result: unknown;

	try {
		await format(input, options);
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(expectedError, Error);
	assert.instanceOf(result, Error);

	expect(result.message).toBe(expectedError.message);
});

test('reports plain Prettier’s error for fenced code in a span preserved after an empty list marker when `PRETTIER_DEBUG` is set', async () => {
	const input =
		'    npm install\n-\n  ```js\n  const a=\n  ```\n  <div>Docs</div>\n';

	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const baseline = { parser: 'markdown' };
	const options = { ...baseline, plugins: [pluginMarkdownHTML] };

	let expectedError: unknown;

	try {
		await format(input, baseline);
	} catch (error: unknown) {
		expectedError = error;
	}

	let result: unknown;

	try {
		await format(input, options);
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(expectedError, Error);
	assert.instanceOf(result, Error);

	expect(result.message).toBe(expectedError.message);
});

test('formats the table cells before a cell that leaves `pre` open', async () => {
	const input =
		'| foo | bar |\n| --- | --- |\n| <KBD   >baz</KBD> | qux <pre> |\n\n<p   >quux</p>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		'| foo            | bar       |\n| -------------- | --------- |\n| <kbd>baz</kbd> | qux <pre> |\n\n<p   >quux</p>\n'
	);
	expect(notices).toHaveLength(1);
});

test.each([
	{
		input: '- <div   >foo</div>\n\n- [bar]: baz\n\n  "qux"\n- <span   >quux</span>\n',
		kind: 'loose',
		output: '- <div>foo</div>\n\n- [bar]: baz\n\n  "qux"\n\n- <span>quux</span>\n',
	},
	{
		input: '- [foo]: bar\n\n  "baz"\n- <span   >qux</span>\n',
		kind: 'tight',
		output: '- [foo]: bar\n\n  "baz"\n\n- <span>qux</span>\n',
	},
])(
	'keeps the blank line after a link reference definition in $kind lists',
	async ({ input, output }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test('restores plain Prettier’s blank line after a link reference definition when a later layout check rejects the region', async () => {
	const input =
		'<div>\n\n[guide]: /guide\n</x-callout> <br>\n\n<pre>Example</pre><b>Text</b></div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const output = await format(input, { parser: 'markdown' });

	expect(output).toContain('[guide]: /guide\n\n</x-callout> <br>');

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input, options);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(actualNotices).toHaveLength(1);
	expect(secondNotices).toHaveLength(1);
});

test.each([
	{
		input: '<script type="text/markdown">\n*   foo\n\n<div   >bar</div>\n</script>\n',
		parser: 'html',
	},
	{
		input: '```md\n*   foo\n\n<div   >bar</div>\n```\n',
		parser: 'mdx',
	},
])(
	'leaves Markdown embedded in `$parser` to plain Prettier',
	async ({ input, parser }) => {
		const options = { parser, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, { parser });

		const { notices, output } = await formatWithNotices(input, options);

		expect(expectedOutput).toContain('- foo');
		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('leaves Markdown embedded in code blocks to plain Prettier', async () => {
	const input =
		'<p   align="center">foo</p>\n\n```markdown\n<script>alert(3)</script>\n\n<div   >\n\nbar\n```\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		'<p align="center">foo</p>\n\n```markdown\n<script>alert(3)</script>\n\n<div   >\n\nbar\n```\n'
	);
	expect(notices).toStrictEqual([]);
});

test('respects `htmlWhitespaceSensitivity`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		htmlWhitespaceSensitivity: 'strict' as const,
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `insertPragma`', async () => {
	const input = '<div id = "foo" class = "bar">baz</div>\n';
	const options = {
		insertPragma: true,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<!-- @format -->

		<div id="foo" class="bar">baz</div>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `prettier-ignore` comments before HTML blocks', async () => {
	const input = `<!-- prettier-ignore -->
<div id = "foo" class = "bar">baz</div>
`;

	const output = await format(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toMatchInlineSnapshot(`
		"<!-- prettier-ignore -->
		<div id = "foo" class = "bar">baz</div>
		"
	`);
});

test('drops trailing whitespace of ignored HTML in list items as plain Prettier does', async () => {
	const input =
		'-   <!-- prettier-ignore -->\n    <div>foo</div>  \n\n    bar\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		input: '<!-- prettier-ignore-start -->\n[foo]: #bar\n<!-- prettier-ignore-end -->\n',
		output: '<!-- prettier-ignore-start -->\n[foo]: #bar\n<!-- prettier-ignore-end -->\n',
	},
	{
		input: "<!-- prettier-ignore-start -->\n| foo | bar |\n|--|--|\n<!-- prettier-ignore-end -->\n\nbaz <b   class='qux'>quux</b>\n",
		output: '<!-- prettier-ignore-start -->\n| foo | bar |\n|--|--|\n<!-- prettier-ignore-end -->\n\nbaz <b class="qux">quux</b>\n',
	},
	{
		input: '<!-- prettier-ignore-start -->\n<div   >foo</div>\n\n<!-- prettier-ignore-end -->\n',
		output: '<!-- prettier-ignore-start -->\n<div   >foo</div>\n\n<!-- prettier-ignore-end -->\n',
	},
	{
		input: '- <!-- prettier-ignore-start -->\n  <div   >foo</div>\n\n  <!-- prettier-ignore-end -->\n',
		output: '- <!-- prettier-ignore-start -->\n  <div>foo</div>\n\n  <!-- prettier-ignore-end -->\n',
	},
	{
		input: '> <!-- prettier-ignore-start -->\n> <div   >foo</div>\n>\n> <!-- prettier-ignore-end -->\n',
		output: '> <!-- prettier-ignore-start -->\n> <div>foo</div>\n>\n> <!-- prettier-ignore-end -->\n',
	},
])(
	'reports nothing for the comments of ignored ranges',
	async ({ input, output }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('formats ignored ranges without errors when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input =
		'<!-- prettier-ignore-start -->\n<div   >foo</div>\n\n<!-- prettier-ignore-end -->\n';

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).resolves.toBe(input);
});

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				context: 'an HTML block',
				region: '<!-- prettier-ignore --><p   >foo</p>\n',
			},
			{
				context: 'an HTML element spanning Markdown',
				region: "<div>\n<!-- prettier-ignore --><section>\n\nSee <a href='foo.md'>foo</a>.\n\n</section>\n</div>\n",
			},
			{
				context: 'broken HTML',
				region: '<div></span><!-- prettier-ignore --><p   >foo</p></div>\n',
			},
			{
				context: 'an inline paragraph',
				region: "See <a href='foo.md'>foo</a> <!-- prettier-ignore --> </br> bar.\n",
			},
			{
				context: 'a heading',
				region: '# foo <!-- prettier-ignore --><b   >bar</b>\n',
			},
			{
				context: 'a table cell',
				region: '| foo <!-- prettier-ignore --><b   >bar</b> |\n| --- |\n| baz |\n',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'leaves $context with an embedded ignore comment to plain Prettier with the $parser parser',
	async ({ parser, region }) => {
		const input = `${region}\nRead <a href='guide.md'>the guide</a>.</br>\n`;
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plainOutput = await format(input, baseline);
		const expectedOutput = plainOutput.replace(
			"<a href='guide.md'>the guide</a>.</br>",
			'<a href="guide.md">the guide</a>.<br />'
		);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const secondPass = await formatWithNotices(output, options);

		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([]);
		expect(secondPass.notices).toStrictEqual([]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'ignores broken HTML silently in debug mode with the %s parser',
	async (parser) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input =
			'<ul>\n<!-- prettier-ignore -->\n<li>foo\n<li>bar</br></span></li>\n</ul>\n';
		const baseline = { parser, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, baseline);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	}
);

test('formats enclosing HTML and sibling regions around an embedded ignore comment', async () => {
	const input =
		'<section   >\n\n<p><!-- prettier-ignore -->foo</br></p>\n\n<p   >bar</br></p>\n\n</section>\n';
	const expectedOutput =
		'<section>\n\n<p><!-- prettier-ignore -->foo</br></p>\n\n<p>bar<br /></p>\n\n</section>\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);

	const secondPass = await formatWithNotices(output, options);

	expect(secondPass.output).toBe(output);
	expect(notices).toStrictEqual([]);
	expect(secondPass.notices).toStrictEqual([]);
});

test.each([
	{
		context: 'an attribute value',
		input: "<div title='<!-- prettier-ignore -->'>foo</br></div>\n",
		output: '<div title="<!-- prettier-ignore -->">foo<br /></div>\n',
	},
	{
		context: 'raw text',
		input: '<script>const foo="<!-- prettier-ignore -->";</script>\n',
		output: '<script>\n  const foo = "<!-- prettier-ignore -->";\n</script>\n',
	},
])(
	'formats HTML with an ignore lookalike in $context',
	async ({ input, output: expectedOutput }) => {
		const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{
		input: '<!-- prettier-ignore -->\nfoo <b   >bar</b> baz\n',
		output: '<!-- prettier-ignore -->\nfoo <b   >bar</b> baz\n',
	},
	{
		input: 'foo <b   >bar</b> baz\n',
		output: 'foo <b>bar</b> baz\n',
	},
	{
		input: '<!-- prettier-ignore -->\n<span></span><p   >foo</p>\n',
		output: '<!-- prettier-ignore -->\n<span></span><p   >foo</p>\n',
	},
	{
		input: '<span></span><p   >foo</p>\n',
		output: '<span></span><p>foo</p>\n',
	},
	{
		input: '<!-- prettier-ignore -->\n# foo <b   >bar</b>\n',
		output: '<!-- prettier-ignore -->\n# foo <b   >bar</b>\n',
	},
	{
		input: '# foo <b   >bar</b>\n',
		output: '# foo <b>bar</b>\n',
	},
	{
		input: '<!-- prettier-ignore -->\n| foo <b   >bar</b> |\n| --- |\n| baz |\n',
		output: '<!-- prettier-ignore -->\n| foo <b   >bar</b> |\n| --- |\n| baz |\n',
	},
	{
		input: '| foo <b   >bar</b> |\n| --- |\n| baz |\n',
		output: '| foo <b>bar</b> |\n| -------------- |\n| baz            |\n',
	},
])(
	'formats a paragraph, heading, or table whose inline ignore comment moves above it or goes',
	async ({ input, output }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test('checks separators for many rejected closing tags without reparsing the whole document per tag', async () => {
	const padding = Array.from(
		{ length: 40 },
		(_, index) =>
			`Paragraph ${index} with ordinary prose and **bold** text.`
	).join('\n\n');
	const keptQuote = [
		'> text',
		...Array.from({ length: 20 }, () => '> </section>\n> *text*'),
		'> <!-- prettier-ignore-start -->',
	].join('\n');
	const plainQuote = [
		'text',
		...Array.from({ length: 20 }, () => '> - &</aside>amp;'),
	].join('\n');
	const input = `${padding}\n\n${keptQuote}\n\n${plainQuote}\n\n${padding}\n`;
	const expectedOutput = `${padding}\n\n${keptQuote}\n\ntext\n\n${Array.from({ length: 20 }, () => '> - &</aside>amp;').join('\n')}\n\n${padding}\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const parse = vi.spyOn(markdownParsers.markdown, 'parse');

	onTestFinished(() => {
		parse.mockRestore();
	});

	const first = await formatWithNotices(input, options);
	const fullDocumentParses = parse.mock.calls.filter(
		([text]) => text.length > padding.length
	).length;
	const parsedBytes = parse.mock.calls.reduce(
		(total, [text]) => total + text.length,
		0
	);

	expect(first.output).toBe(expectedOutput);
	expect(fullDocumentParses).toBeLessThanOrEqual(8);
	expect(parsedBytes).toBeLessThan(12 * input.length);

	const second = await formatWithNotices(first.output, options);

	expect(second.output).toBe(expectedOutput);
});

test(
	'formats a large document of sibling paragraphs without changing their text',
	{ timeout: 30_000 },
	async () => {
		const input = `${Array.from(
			{ length: 130_000 },
			(_, index) => `Paragraph ${index}.`
		).join('\n\n')}\n`;

		const output = await format(input, {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(input);
	}
);

test('formats an HTML block in a list item nested 40 levels deep', async () => {
	const items = Array.from(
		{ length: 40 },
		(_, index) => `${'  '.repeat(index)}- item`
	).join('\n');
	const indentation = '  '.repeat(40);
	const input = `${items}\n${indentation}<div   class="note">text</div>\n`;
	const expectedOutput = `${items}\n${[
		'<div',
		'  class="note"',
		'>',
		'  text',
		'</div>',
	]
		.map((line) => `${indentation}${line}`)
		.join('\n')}\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test('formats inline HTML on an indented continuation line of a genuine paragraph after indented code', async () => {
	const input = "    npm install\ntext\n    <img src='icon.png' alt=''>\n";
	const output = '    npm install\n\ntext\n<img src="icon.png" alt="" />\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output: formatted } = await formatWithNotices(
		input,
		options
	);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(notices).toStrictEqual([]);
	expect(secondNotices).toStrictEqual([]);
});

test('formats an indented continuation line in a block quote paragraph that does not start with an empty list item', async () => {
	const input = "Install:\n> text\n    <img src=x alt=''>\n";
	const output = 'Install:\n\n> text\n> <img src="x" alt="" />\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output: formatted } = await formatWithNotices(
		input,
		options
	);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(notices).toStrictEqual([]);
	expect(secondNotices).toStrictEqual([]);
});

test.each([
	"    npm install\n-\n<span class='tip'>Install</span> it\n",
	"    npm install\n-\nRun <img src='icon.png'>\n",
])(
	'formats inline HTML after the reference renderer’s empty list item when it starts no block in %j',
	async (input) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const { notices: actualNotices, output: formatted } =
			await formatWithNotices(input, options);

		expect(actualNotices).toStrictEqual([]);
		expect(formatted).not.toContain("'");

		const { notices, output } = await formatWithNotices(formatted, options);

		expect(output).toBe(formatted);
		expect(notices).toHaveLength(actualNotices.length);
	}
);

test.each([
	{
		input: "Learn <b class='tip'>Prettier</b>\n      -\n",
		options: {},
		output: 'Learn <b class="tip">Prettier</b>\n\\-\n',
	},
	{
		input: "- [ ] Learn <b class='tip'>Prettier</b>  \n        -\n",
		options: {},
		output: '- [ ] Learn <b class="tip">Prettier</b>  \n      -\n',
	},
])(
	'lays out the inline HTML of a paragraph that plain Prettier keeps a paragraph in $input',
	async ({ input, options: rowOptions, output }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			...rowOptions,
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test.each([
	{
		blocks: ['paragraph'],
		input: 'Learn <b class=tip>Prettier</b> abcd ===\n',
		options: { printWidth: 40, proseWrap: 'always' as const },
		output: 'Learn <b class=tip>Prettier</b> abcd ===\n',
		secondOutput: 'Learn <b class=tip>Prettier</b> abcd ===\n',
	},
	{
		blocks: ['paragraph'],
		input: '<b class=tip> foo</b> ===\n',
		options: { printWidth: 25, proseWrap: 'always' as const },
		output: '<b class=tip> foo</b> ===\n',
		secondOutput: '<b class=tip> foo</b> ===\n',
	},
	{
		blocks: ['paragraph', 'list'],
		input: "Learn <b class='tip'>Prettier</b>  \n      - item\n",
		options: {},
		output: "Learn <b class='tip'>Prettier</b>  \n- item\n",
		secondOutput: 'Learn <b class="tip">Prettier</b>\n\n- item\n',
	},
])(
	'rejects a paragraph whose formatted HTML would print it as more or other than one paragraph, and formats only the blocks that plain Prettier splits it into on the next pass, in $input',
	async ({ blocks, input, options: rowOptions, output, secondOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			...rowOptions,
		};
		const plainOptions = { parser: 'markdown' as const, ...rowOptions };
		const plainRoot = (await markdownParsers.markdown.parse(
			output,
			{} as ParserOptions
		)) as AST.Node;

		await expect(format(input, plainOptions)).resolves.toBe(output);
		expect(plainRoot.children!.map(({ type }) => type)).toStrictEqual(
			blocks
		);

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: nextOutput } =
			await formatWithNotices(formatted, options);

		expect(nextOutput).toBe(secondOutput);

		expect(notices).toHaveLength(1);
		expect(secondNotices).toHaveLength(blocks.length > 1 ? 0 : 1);
	}
);

test('keeps a genuine title on the line after a titleless link reference definition untouched', async () => {
	const input = '[ref]: /\n"foo <b class=\'tip\'>bar</b>"  \n      -\n';
	const output = '[ref]: / "foo <b class=\'tip\'>bar</b>"\n\n-\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output: formatted } = await formatWithNotices(
		input,
		options
	);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(notices).toStrictEqual([]);
	expect(secondNotices).toStrictEqual([]);
});

test('rejects a quoted paragraph after a titled link reference definition when formatting widens it into a setext heading', async () => {
	const input = '[ref]: / "title"\n"foo <b class=tip>bar</b>" ===\n';
	const output = '[ref]: / "title"\n\n"foo\n<b class=tip>bar</b>" ===\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 25,
		proseWrap: 'always' as const,
	};

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input, options);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(actualNotices).toHaveLength(1);
	expect(secondNotices).toHaveLength(1);
});

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		(
			[
				{
					context: 'a paragraph',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
					printWidth: 32,
				},
				{
					context: 'a paragraph with a Windows path',
					input: 'Open <code   class="path"   >Explorer</code> at C:\\Users\\ and pick the folder you want to share.\n',
					printWidth: 52,
				},
				{
					context: 'a paragraph with a backslash in emphasis',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> *and \\ together* to split the editor into two side-by-side panes.\n',
					printWidth: 42,
				},
				{
					context: 'a quoted paragraph',
					input: '> Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
					printWidth: 34,
				},
				{
					context: 'a list item paragraph',
					input: '- Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
					printWidth: 34,
				},
				{
					context: 'a paragraph with a void tag',
					input: 'Press <img src="ctrl.svg" alt="Ctrl"> + \\ to split the editor into two side-by-side panes.\n',
					printWidth: 38,
				},
				{
					context: 'a paragraph with a hard line break',
					input: 'Open the <b   >Edit</b> menu.\\\nPress <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
					printWidth: 37,
				},
			] as const
		).map((row) => ({ ...row, parser }))
	)
)(
	'rejects $context when wrapping adds a hard line break with the `$parser` parser',
	async ({ input, parser, printWidth }) => {
		const options = {
			parser,
			plugins: [pluginMarkdownHTML],
			printWidth,
			proseWrap: 'always' as const,
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, { ...options, plugins: [] }));
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toHaveLength(1);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		(
			[
				{
					context: 'that already has a hard line break',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> + C to copy.\\\nUse the <b   >Edit</b> menu for more options.\n',
					options: { proseWrap: 'always' },
					output: 'Press <kbd class="key">Ctrl</kbd> + C to copy.\\\nUse the <b>Edit</b> menu for more options.\n',
				},
				{
					context: 'that wraps after an escaped backslash',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> + \\\\ to split the editor into two side-by-side panes.\n',
					options: { printWidth: 33, proseWrap: 'always' },
					output: 'Press\n<kbd class="key">Ctrl</kbd> + \\\\\nto split the editor into two\nside-by-side panes.\n',
				},
				{
					context: 'that wraps after a backslash in a code span',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> + `\\` to split the editor into two side-by-side panes.\n',
					options: { printWidth: 34, proseWrap: 'always' },
					output: 'Press\n<kbd class="key">Ctrl</kbd> + `\\`\nto split the editor into two\nside-by-side panes.\n',
				},
				{
					context: 'when `proseWrap` is `never`',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
					options: { printWidth: 32, proseWrap: 'never' },
					output: 'Press <kbd class="key">Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
				},
				{
					context: 'when `proseWrap` is `preserve`',
					input: 'Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
					options: { printWidth: 32, proseWrap: 'preserve' },
					output: 'Press <kbd class="key">Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n',
				},
			] as const
		).map((row) => ({ ...row, parser }))
	)
)(
	'formats a paragraph $context with the `$parser` parser',
	async ({ input, options: overrides, output: expectedOutput, parser }) => {
		const options = {
			...overrides,
			parser,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual([]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'formats other regions when plain Prettier adds a hard break with the `%s` parser',
	async (parser) => {
		const input =
			'> Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n\nOpen the <b   >View</b> menu to close a pane.\n';
		const options = {
			parser,
			plugins: [pluginMarkdownHTML],
			printWidth: 39,
			proseWrap: 'always' as const,
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(
			'> Press\n> <kbd   class="key"   >Ctrl</kbd> + \\\n> to split the editor into two\n> side-by-side panes.\n\nOpen the <b>View</b> menu to close a\npane.\n'
		);
		expect(notices).toHaveLength(1);

		// The next pass reads the hard line break in its source and may accept
		// the rejected paragraph.
		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(
			'> Press <kbd class="key">Ctrl</kbd> + \\\n> to split the editor into two\n> side-by-side panes.\n\nOpen the <b>View</b> menu to close a\npane.\n'
		);
		await expect(format(secondOutput, options)).resolves.toBe(secondOutput);

		expect(secondNotices).toStrictEqual([]);
	}
);

test.each<{
	input: string;
	noticeCount: number;
	options?: Record<string, unknown>;
	output: string;
	parser: 'markdown' | 'remark';
	secondNoticeCount: number;
}>(
	MARKDOWN_PARSER_NAMES.flatMap((parser) => {
		return [
			{
				input: '- foo\n \t<pre>\n   a\n    b <x\n  </pre>\n\nafter\n',
				noticeCount: 1,
				output: '- foo\n    <pre>\n   a\n    b <x\n  </pre>\n\nafter\n',
				parser,
				secondNoticeCount: 1,
			},
			{
				input: "- [ ]  <div class='note'>Docs</div>\n",
				noticeCount: 0,
				output: '- [ ] <div class="note">Docs</div>\n',
				parser,
				secondNoticeCount: 0,
			},
			{
				input: '  1.\tk  \n    <b>x</b>\n',
				noticeCount: 0,
				output: '1. k  \n   <b>x</b>\n',
				parser,
				secondNoticeCount: 0,
			},
			{
				input: '<script>a</scripts>b</script>\n',
				noticeCount: 0,
				output: '<script>\n  a</scripts>b\n</script>\n',
				parser,
				secondNoticeCount: 0,
			},
			{
				input: '>\n    l\n- <hr>\n',
				noticeCount: 0,
				output: '>\n\n    l\n\n- <hr />\n',
				parser,
				secondNoticeCount: 0,
			},
		];
	})
)(
	'keeps the Markdown around HTML reading as in the source with $parser in $input ($options)',
	async ({
		input,
		noticeCount,
		options: rowOptions,
		output,
		parser,
		secondNoticeCount,
	}) => {
		const options = {
			parser,
			plugins: [pluginMarkdownHTML],
			...rowOptions,
		};

		const { notices: actualNotices, output: formatted } =
			await formatWithNotices(input, options);

		expect(formatted).toBe(output);

		const { notices: nextNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(actualNotices).toHaveLength(noticeCount);
		expect(nextNotices).toHaveLength(secondNoticeCount);
	}
);

test.each([
	{
		input: '1. -\n      <div>Install</div>\n',
		output: '1. - <div>Install</div>\n',
	},
	{
		input: 'Steps:\n1. - item\n\n     <div>Install</div>\n',
		output: 'Steps:\n\n1. - item\n\n     <div>Install</div>\n',
	},
	{
		input: 'Steps:\n1. -\n   <div>Install</div>\n',
		output: 'Steps:\n\n1. -\n   <div>Install</div>\n',
	},
])(
	'formats an HTML block alongside a nested list when both parsers agree on its container in $input',
	async ({ input, output }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test.each([
	'-   foo\n\n    <!-- prettier-ignore -->\n    bar   *baz*\n\n    <div>qux</div>\n',
	'>foo\n>\n><!-- prettier-ignore -->\n>bar   *baz*\n>\n><div>qux</div>\n',
])(
	'prints an ignored paragraph in a container whose prefix changes as plain Prettier does',
	async (input) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	{
		context: 'after a hard line break in a list item',
		input: '- a\n\n  Text  \n  \t<!-- c --> after\n',
	},
	{
		context: 'as the first block after a list item’s blank line',
		input: '- a\n\n  \t<!-- c --> after\n',
	},
	{
		context: 'after a hard line break in a block quote',
		input: '> Text  \n> \t<!-- c --> after\n',
	},
	{
		context: 'with a tab that starts partway through a tab stop',
		input: '- a\n\n   \t<!-- c --> after\n',
	},
	{
		context: 'on a later line of a list item’s HTML',
		input: '- <!-- a -->\n  \t<!-- b --> after\n',
	},
	{
		context: 'on a later line of a block quote’s HTML',
		input: '> <!-- a -->\n> \t<!-- b --> after\n',
	},
])(
	'rejects a tab-indented HTML block that formatting would split, as with spaces covering the same columns, $context',
	async ({ input }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toHaveLength(1);
		expect(secondNotices).toHaveLength(1);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: '- [ ] [ref]: <div   >foo</div> bar\n  baz\n\nSee [ref].\n',
				output: '- [ ] [ref]:\n      <div>foo</div>\n      bar baz\n\nSee [ref].\n',
				printWidth: 20,
				proseWrap: 'always' as const,
			},
			{
				input: '- [ ] foo\\\n      <p   >bar</p> baz\n',
				output: '- [ ] foo\\\n      <p>bar</p> baz\n',
			},
			{
				input: '- [ ] foo\\\n  \t\t<p   >bar</p> baz\n',
				output: '- [ ] foo\\\n      <p>bar</p> baz\n',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'formats block-shaped inline HTML on a task item’s indented continuation line with the `$parser` parser ($input)',
	async ({ input, output, parser, printWidth, proseWrap }) => {
		const options = {
			parser,
			plugins: [pluginMarkdownHTML],
			...(printWidth === undefined ? {} : { printWidth }),
			...(proseWrap === undefined ? {} : { proseWrap }),
		};

		const { notices, output: formatted } = await formatWithNotices(
			input,
			options
		);

		expect(formatted).toBe(output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(formatted, options);

		expect(secondOutput).toBe(formatted);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		(
			[
				{
					context: 'a meta tag after a hard break',
					input: "Intro text  \n<meta name='foo' content='bar'>\n",
					output: 'Intro text  \n<meta name="foo" content="bar" />\n',
					overrides: { proseWrap: 'preserve' },
				},
				{
					context: 'an hgroup tag after a hard break',
					input: "Intro text  \n<hgroup  id='foo'>bar</hgroup>\n",
					output: 'Intro text  \n<hgroup id="foo">bar</hgroup>\n',
					overrides: { proseWrap: 'preserve' },
				},
				{
					context: 'a meta tag after a preserved soft break',
					input: "Intro text\n<meta name='foo' content='bar'>\n",
					output: 'Intro text\n<meta name="foo" content="bar" />\n',
					overrides: { proseWrap: 'preserve' },
				},
				{
					context:
						'an hgroup tag after a preserved soft break in a quote',
					input: "> Intro text\n> <hgroup  id='foo'>bar</hgroup>\n",
					output: '> Intro text\n> <hgroup id="foo">bar</hgroup>\n',
					overrides: { proseWrap: 'preserve' },
				},
				{
					context:
						'a multiline meta tag at a line break chosen by Prettier',
					input: 'Before <meta id = "foo" class = "bar"> After\n',
					output: 'Before\n<meta id="foo" class="bar" />\nAfter\n',
					overrides: {
						printWidth: 10,
						proseWrap: 'always',
						tabWidth: 2,
					},
				},
				{
					context: 'an hgroup tag at a line break chosen by Prettier',
					input: "A considerably longer introduction <hgroup  id='foo'>bar</hgroup>\n",
					output: 'A considerably longer introduction\n<hgroup id="foo">bar</hgroup>\n',
					overrides: { printWidth: 34, proseWrap: 'always' },
				},
				{
					context: 'a search tag after a hard break in a task item',
					input: "- [ ] Intro text  \n  \t  <search  id='foo'>bar</search>\n",
					output: '- [ ] Intro text  \n      <search id="foo">bar</search>\n',
					overrides: { proseWrap: 'preserve' },
				},
			] as const
		).map((row) => ({ ...row, parser }))
	)
)(
	'formats $context with the `$parser` parser',
	async ({ input, output: expectedOutput, overrides, parser }) => {
		const options = {
			parser,
			plugins: [pluginMarkdownHTML],
			printWidth: 80,
			tabWidth: 4,
			...overrides,
		};
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(warn.mock.calls).toStrictEqual([]);
	}
);

test.each([
	{
		input: '- foo\n\n  bar\\\n  \t<p>baz</p> qux\n',
		tabWidth: 2,
		twin: '- foo\n\n  bar\\\n    <p>baz</p> qux\n',
	},
	{
		input: '- foo\n\n  \t<div   >bar</div>\n',
		tabWidth: 4,
		twin: '- foo\n\n    <div   >bar</div>\n',
	},
	{
		input: '1. foo\n\n   \t<div   >bar</div>\n',
		tabWidth: 4,
		twin: '1. foo\n\n    <div   >bar</div>\n',
	},
	{
		input: '> foo\n>\n>\t<div   >bar</div>\n',
		tabWidth: 4,
		twin: '> foo\n>\n>   <div   >bar</div>\n',
	},
])(
	'formats an HTML block indented with a tab in a container like the block indented with spaces covering the same columns, with `tabWidth` set to $tabWidth',
	async ({ input, tabWidth, twin }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			tabWidth,
		};
		const expectedResult = await formatWithNotices(twin, options);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedResult.output);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toHaveLength(expectedResult.notices.length);
		expect(secondNotices).toHaveLength(expectedResult.notices.length);
	}
);

test.each([
	{
		input: '-   foo\n\n    <!-- prettier-ignore -->\n    bar <b   >baz</b>\n===\n',
		output: '- foo\n\n  <!-- prettier-ignore -->\n    bar <b   >baz</b>\n===\n',
		tabWidth: 4,
	},
	{
		input: '- foo\n\n  <!-- prettier-ignore -->\n  bar <b   >baz</b>\n===\n',
		output: '- foo\n\n  <!-- prettier-ignore -->\n  bar <b   >baz</b>\n===\n',
		tabWidth: 2,
	},
	{
		input: '>foo\n>\n><!-- prettier-ignore -->\n>bar <b   >baz</b>\n===\n',
		output: '> foo\n>\n> <!-- prettier-ignore -->\n> bar <b   >baz</b>\n===\n',
		tabWidth: 2,
	},
	{
		input: '- foo\n\n  <!-- prettier-ignore -->\n  bar <b   >baz</b>\nqux\n',
		output: '- foo\n\n  <!-- prettier-ignore -->\n    bar <b   >baz</b>\nqux\n',
		tabWidth: 4,
	},
])(
	'keeps the lines of an ignored block whose container prefixes change that lack those prefixes at their own start, with `tabWidth` set to $tabWidth',
	async ({ input, output: expectedOutput, tabWidth }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			tabWidth,
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual([]);
		expect(secondNotices).toStrictEqual([]);
	}
);

test('keeps plain Prettier’s indentation for a rejected HTML block that stays in its container', async () => {
	const input = '- bar\n\n </div>\n- [ ] task\n';

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(input);
	expect(notices).toHaveLength(1);
});

test.each([
	{
		indentation: '  ',
		input: `- [ ] Copyright <year> holder ${'y'.repeat(50)}\n  ${'x'.repeat(72)} zz\n\n  <div><p>x</p></div>\n`,
		notices: [[expect.stringContaining('(1:17)')]],
		place: 'in a task list item',
	},
	{
		indentation: '  ',
		input: `- [ ] Copyright <!-- prettier-ignore --> <b >holder</b> ${'y'.repeat(50)}\n  ${'x'.repeat(72)} zz\n\n  <div><p>x</p></div>\n`,
		notices: [],
		place: 'after an embedded ignore comment',
	},
	{
		indentation: '   ',
		input: `1. [ ] Copyright <year> holder ${'y'.repeat(50)}\n   ${'x'.repeat(72)} zz\n\n   <div><p>x</p></div>\n`,
		notices: [[expect.stringContaining('(1:18)')]],
		place: 'in an ordered list',
	},
	{
		indentation: '  ',
		input: `> - [ ] Copyright <year> holder ${'y'.repeat(50)}\n>   ${'x'.repeat(72)} zz\n>\n>   <div><p>x</p></div>\n`,
		notices: [[expect.stringContaining('(1:19)')]],
		place: 'in a block quote',
	},
])(
	'keeps plain Prettier’s wrapping for a paragraph before HTML $place',
	async ({ indentation, input, notices: expectedNotices }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			proseWrap: 'always' as const,
			tabWidth: 4,
		};
		const plainOutput = await format(input, {
			...options,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(input, options);

		// Plain Prettier moves the HTML block out of the list item.
		expect(output).toBe(
			plainOutput.replace('<div>', `${indentation}<div>`)
		);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
	}
);

test('keeps the list item’s alignment for an ordinary paragraph before HTML', async () => {
	const input = `- [ ] Copyright holder ${'y'.repeat(50)}\n  ${'x'.repeat(72)} zz\n\n  <div><p>x</p></div>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		proseWrap: 'always' as const,
		tabWidth: 4,
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		`- [ ] Copyright holder ${'y'.repeat(50)}\n      ${'x'.repeat(72)}\n      zz\n\n  <div><p>x</p></div>\n`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('aligns a rejected paragraph and the HTML block after it as plain Prettier does', async () => {
	const input = `- Copyright <year> holder ${'y'.repeat(50)}\n  ${'x'.repeat(74)} zz\n\n  <div><p>x</p></div>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		proseWrap: 'always' as const,
		tabWidth: 4,
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(await format(input, { ...options, plugins: [] }));
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: 'Some text\n    <hr>\n    ---\n',
				secondOutput: 'Some text\n<hr />\n\\---\n',
			},
			{
				input: '  1) bar\n    <p   >x</p>\n',
				secondOutput: '1. bar\n   <p>x</p>\n',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'preserves a paragraph whose printed continuation becomes an HTML block with the `$parser` parser',
	async ({ input, parser, secondOutput }) => {
		const options = { parser, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, { parser });

		const { notices, output } = await formatWithNotices(input, options);
		const second = await formatWithNotices(output, options);

		expect(output).toBe(plain);
		expect(second).toStrictEqual({ notices: [], output: secondOutput });
		expect(notices).toHaveLength(1);
	}
);

test('rejects an unclosed tag on a lazy continuation line only for its tag matching', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(
		'  1) bar\n    <span>\n- [ ] task\n',
		options
	);

	expect(output).toBe('1. bar\n   <span>\n\n- [ ] task\n');

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, options);

	expect(secondOutput).toBe(output);

	expect(notices).toHaveLength(1);
	expect(secondNotices).toHaveLength(1);
});

test.each([
	'- foo\n\n  <!-- prettier-ignore -->\n  * bar   baz\n',
	'1. foo\n\n   <!-- prettier-ignore -->\n   - bar   baz\n',
	'- foo\n  <!-- prettier-ignore -->\n  * bar   baz\n',
	'> <!-- prettier-ignore -->\n> * foo   bar\n',
	'<!-- prettier-ignore -->\n* foo   bar\n',
	'- foo\n\n  - bar\n\n    <!-- prettier-ignore -->\n    * baz   qux\n',
	'- foo\n\n  <!--prettier-ignore-->\n  * bar   baz\n',
])(
	'prints a Markdown ignore directive and the list it protects as plain Prettier does',
	async (input) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('keeps plain Prettier’s indentation for indented code after a nested list without an HTML block before it in its list item', async () => {
	const input =
		'<p>Run the formatter:</p>\n\n- - Install Prettier\n\n  Then:\n\n      *b*\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		tabWidth: 4,
	};
	const plainOptions = { parser: 'markdown' as const, tabWidth: 4 };

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(await format(input, plainOptions));

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, options);

	expect(secondOutput).toBe(await format(output, plainOptions));

	expect(notices).toStrictEqual([]);
	expect(secondNotices).toStrictEqual([]);
});

test.each([
	['markdown', '<!-- prettier-ignore -->\n\n<div>\n\n<p>foo</p>\n</div>\n'],
	[
		'markdown',
		'> <!-- prettier-ignore -->\n>\n> <div>\n>\n> <p>foo</p>\n> </div>\n',
	],
	[
		'markdown',
		'- <!-- prettier-ignore -->\n\n  <div>\n\n  <p>foo</p>\n  </div>\n',
	],
	['remark', '<!-- prettier-ignore -->\n\n<div>\n\n<p>foo</p>\n</div>\n'],
	[
		'remark',
		'> <!-- prettier-ignore -->\n>\n> <div>\n>\n> <p>foo</p>\n> </div>\n',
	],
	[
		'remark',
		'- <!-- prettier-ignore -->\n\n  <div>\n\n  <p>foo</p>\n  </div>\n',
	],
] as const)(
	'preserves ignored HTML groups with the `%s` parser',
	async (parserName, input) => {
		const options = {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);
		const expectedOutput = await format(input, { parser: parserName });

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('respects `printWidth`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: Number.POSITIVE_INFINITY,
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `rangeStart` and `rangeEnd`', async () => {
	const input = `<div id = "before" class = "foo">before</div>

<div id = "selected" class = "bar">selected</div>

<div id = "after" class = "baz">after</div>
`;

	const selectedInput = '<div id = "selected" class = "bar">selected</div>';

	const rangeStart = input.indexOf(selectedInput);
	const rangeEnd = rangeStart + selectedInput.length;

	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const fullRangeOptions = {
		...options,
		rangeEnd: input.length,
		rangeStart: 0,
	};

	const [expectedFullOutput, fullRangeOutput] = await Promise.all([
		format(input, options),
		format(input, fullRangeOptions),
	]);

	const [expectedPartialOutput, partialRangeOutput] = await Promise.all([
		format(input, { parser: 'markdown', rangeEnd, rangeStart }),
		format(input, { ...options, rangeEnd, rangeStart }),
	]);

	expect(fullRangeOutput).toBe(expectedFullOutput);
	expect(partialRangeOutput).toBe(expectedPartialOutput);
});

test('respects `requirePragma`', async () => {
	const input = `<!-- @format -->

<div id = "foo" class = "bar">baz</div>
`;
	const unformattedInput = '<div id = "foo" class = "bar">baz</div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		requirePragma: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<!-- @format -->

		<div id="foo" class="bar">baz</div>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
	await expect(format(unformattedInput, options)).resolves.toBe(
		unformattedInput
	);
});

test('respects `singleAttributePerLine`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		singleAttributePerLine: false,
	};
	const singleAttributePerLineOptions = {
		...options,
		singleAttributePerLine: true,
	};

	const outputs = {
		false: await format(TEST_MARKDOWN, options),
		true: await format(TEST_MARKDOWN, singleAttributePerLineOptions),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.false, options)).resolves.toBe(outputs.false);
	await expect(
		format(outputs.true, singleAttributePerLineOptions)
	).resolves.toBe(outputs.true);
});

test('respects `tabWidth`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		tabWidth: 4,
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `useTabs`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		useTabs: true,
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('supports `htmlFragmentBracketSameLine`', async () => {
	const input = `<div id="foo" class="bar" title="baz">qux</div>

\`\`\`html
<section id="foo" class="bar" title="baz">qux</section>
\`\`\`
`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 20,
		singleAttributePerLine: true,
	};
	const bracketSameLineOptions = {
		...options,
		bracketSameLine: true,
		htmlFragmentBracketSameLine: false,
	};
	const htmlFragmentBracketSameLineOptions = {
		...options,
		bracketSameLine: false,
		htmlFragmentBracketSameLine: true,
	};

	const outputs = {
		false: await format(input, bracketSameLineOptions),
		true: await format(input, htmlFragmentBracketSameLineOptions),
	};

	expect(outputs).toMatchInlineSnapshot(`
		{
		  "false": "<div
		  id="foo"
		  class="bar"
		  title="baz"
		>
		  qux
		</div>

		\`\`\`html
		<section
		  id="foo"
		  class="bar"
		  title="baz">
		  qux
		</section>
		\`\`\`
		",
		  "true": "<div
		  id="foo"
		  class="bar"
		  title="baz">
		  qux
		</div>

		\`\`\`html
		<section
		  id="foo"
		  class="bar"
		  title="baz"
		>
		  qux
		</section>
		\`\`\`
		",
		}
	`);
	await expect(format(outputs.false, bracketSameLineOptions)).resolves.toBe(
		outputs.false
	);
	await expect(
		format(outputs.true, htmlFragmentBracketSameLineOptions)
	).resolves.toBe(outputs.true);
});

test('supports `htmlFragmentEmbeddedLanguageFormatting`', async () => {
	const input = `<script>const foo={bar:1,baz:2}</script>

\`\`\`js
const foo={bar:1,baz:2}
\`\`\`
`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const autoOptions = {
		...options,
		embeddedLanguageFormatting: 'off' as const,
		htmlFragmentEmbeddedLanguageFormatting: 'auto' as const,
	};
	const offOptions = {
		...options,
		embeddedLanguageFormatting: 'auto' as const,
		htmlFragmentEmbeddedLanguageFormatting: 'off' as const,
	};

	const outputs = {
		auto: await format(input, autoOptions),
		off: await format(input, offOptions),
	};

	expect(outputs).toMatchInlineSnapshot(`
		{
		  "auto": "<script>
		  const foo = { bar: 1, baz: 2 };
		</script>

		\`\`\`js
		const foo={bar:1,baz:2}
		\`\`\`
		",
		  "off": "<script>
		  const foo={bar:1,baz:2}
		</script>

		\`\`\`js
		const foo = { bar: 1, baz: 2 };
		\`\`\`
		",
		}
	`);
	await expect(format(outputs.auto, autoOptions)).resolves.toBe(outputs.auto);
	await expect(format(outputs.off, offOptions)).resolves.toBe(outputs.off);
});

test('supports `htmlFragmentPrintWidth`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		htmlFragmentPrintWidth: 80,
		printWidth: 40,
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('supports `htmlFragmentSingleAttributePerLine`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const htmlFragmentSingleAttributePerLineOptions = {
		...options,
		htmlFragmentSingleAttributePerLine: true,
		singleAttributePerLine: false,
	};
	const singleAttributePerLineOptions = {
		...options,
		htmlFragmentSingleAttributePerLine: false,
		singleAttributePerLine: true,
	};

	const outputs = {
		false: await format(TEST_MARKDOWN, singleAttributePerLineOptions),
		true: await format(
			TEST_MARKDOWN,
			htmlFragmentSingleAttributePerLineOptions
		),
	};

	expect(outputs).toMatchSnapshot();
	await expect(
		format(outputs.false, singleAttributePerLineOptions)
	).resolves.toBe(outputs.false);
	await expect(
		format(outputs.true, htmlFragmentSingleAttributePerLineOptions)
	).resolves.toBe(outputs.true);
});

test('keeps inline tags whole with one attribute per line enabled', async () => {
	const input = `See <select class='foo' id='bar'><option>Pick</option></select> here.

See <ul class='foo' id='bar'><li>Item</li></ul> here.
`;
	const options = {
		bracketSameLine: false,
		htmlFragmentSingleAttributePerLine: true,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		tabWidth: 4,
	};
	const expectedOutput = input.replaceAll("'", '"');

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test('supports `htmlFragmentWhitespaceSensitivity`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		htmlFragmentWhitespaceSensitivity: 'css' as const,
		htmlWhitespaceSensitivity: 'strict' as const,
	};

	const output = await format(TEST_MARKDOWN, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test.each(['parser', 'printer'] as const)(
	'reports a configured HTML %s failure during inline layout',
	async (hook) => {
		const input =
			'Read the examples and review the basics: <span   class="example" title="Open guide">guide</span> now.\n';
		const failingHTML =
			'<span   class="example" title="Open guide"></span>';
		const error = new Error('Cannot lay out the opening tag');
		const { html: parser } = pluginHTML.parsers;
		const { html: printer } = pluginHTML.printers;
		const plugin: Plugin = {
			parsers: {
				html: {
					...parser,
					parse(text, options) {
						if (
							hook === 'parser' &&
							text === failingHTML &&
							options.printWidth === Number.POSITIVE_INFINITY
						) {
							throw error;
						}

						return parser.parse(text, options);
					},
				},
			},
			printers: {
				html: {
					...printer,
					print(path, options, print, args) {
						if (
							hook === 'printer' &&
							path.isRoot &&
							options.originalText === failingHTML &&
							options.printWidth === Number.POSITIVE_INFINITY
						) {
							throw error;
						}

						return printer.print(path, options, print, args);
					},
				},
			},
		};
		const options = {
			htmlFragmentPrintWidth: 64,
			htmlFragmentWhitespaceSensitivity: 'ignore' as const,
			htmlWhitespaceSensitivity: 'strict' as const,
			parser: 'markdown' as const,
			plugins: [plugin, pluginMarkdownHTML],
			printWidth: 80,
		};

		const expectedOutput = await format(input, {
			...options,
			plugins: [plugin],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);

		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		let result: unknown;

		try {
			await format(input, options);
		} catch (caughtError: unknown) {
			result = caughtError;
		}

		assert.instanceOf(result, Error);

		expect(result.cause).toBe(error);
		expect(result).toHaveProperty('loc.start', { column: 42, line: 1 });
	}
);

test.each(
	(['parser', 'printer'] as const).flatMap((hook) => [
		{
			column: 55,
			failingHTML: '<a></a>',
			hook,
			input: 'See <a  href="foo">first</a> and <a  href="bar">second</a>.\n',
			occurrence: 2,
			stage: 'formatting a repeated closing tag',
		},
	])
)(
	'reports a configured HTML $hook failure while $stage',
	async ({ column, failingHTML, hook, input, occurrence }) => {
		const { html: parser } = pluginHTML.parsers;
		const { html: printer } = pluginHTML.printers;
		const error = new Error('Cannot format this HTML fragment');
		let matchingCallCount = 0;

		const failOnMatch = (text: string) => {
			if (text === failingHTML && ++matchingCallCount === occurrence) {
				throw error;
			}
		};

		const plugin: Plugin =
			hook === 'parser'
				? {
						parsers: {
							html: {
								...parser,
								parse(text, options) {
									failOnMatch(text);
									return parser.parse(text, options);
								},
							},
						},
					}
				: {
						parsers: { html: parser },
						printers: {
							html: {
								...printer,
								print(path, options, print, args) {
									if (path.isRoot) {
										failOnMatch(options.originalText);
									}
									return printer.print(
										path,
										options,
										print,
										args
									);
								},
							},
						},
					};
		const options = {
			parser: 'markdown' as const,
			plugins: [plugin, pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, {
			...options,
			plugins: [plugin],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);

		matchingCallCount = 0;
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		let result: unknown;

		try {
			await format(input, options);
		} catch (caughtError: unknown) {
			result = caughtError;
		}

		assert.instanceOf(result, Error);

		expect(result.cause).toBe(error);
		expect(result).toHaveProperty('loc.start', { column, line: 1 });
	}
);

test.each([
	{
		attribute: 'onclick',
		input: 'See <img onclick="alert( 1 )" src="foo.png"> now.\n',
		parser: babelParsers.babel,
		parserName: 'babel',
	},
	{
		attribute: 'style',
		input: 'See <img style="color:red" src="foo.png"> now.\n',
		parser: cssParsers.css,
		parserName: 'css',
	},
])(
	'reports a configured embedded parser failure when formatting an image with `$attribute`',
	async ({ input, parser, parserName }) => {
		const error = new Error('Cannot format the embedded attribute');
		const plugin: Plugin = {
			parsers: {
				[parserName]: {
					...parser,
					parse(text, options) {
						if (options.printWidth === Number.POSITIVE_INFINITY) {
							throw error;
						}

						return parser.parse(text, options);
					},
				},
			},
		};
		const options = {
			parser: 'markdown' as const,
			plugins: [plugin, pluginMarkdownHTML],
		};

		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		let result: unknown;

		try {
			await format(input, options);
		} catch (caughtError: unknown) {
			result = caughtError;
		}

		assert.instanceOf(result, Error);

		expect(result.cause).toBe(error);
		expect(result.message).toContain(error.message);
		expect(result).toHaveProperty('loc.start', {
			column: 5,
			line: 1,
		});
	}
);

test('skips image content checks and reuses closing tags for repeated linked badges', async () => {
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});

	const image = '<img src="foo.png" />';
	const badge = '<a href="/foo"><img  src="foo.png"></a>';
	const input = `Badges: ${badge} ${badge} ${badge}\n`;
	const formattedBadge = `<a href="/foo">${image}</a>`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 160,
		tabWidth: 4,
	};

	const output = await format(input, options);
	const closingTagCalls = parse.mock.calls.filter(
		([text]) => text === '<a></a>'
	);
	const contentCheckInputs = parse.mock.calls
		.filter(
			([text, htmlOptions]) =>
				htmlOptions.printWidth === Number.POSITIVE_INFINITY &&
				htmlOptions.htmlWhitespaceSensitivity === 'strict' &&
				(text === image || text === `${image}x`)
		)
		.map(([text]) => text);

	expect(output).toBe(
		`Badges: ${formattedBadge} ${formattedBadge} ${formattedBadge}\n`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(closingTagCalls).toHaveLength(1);
	expect(contentCheckInputs).toStrictEqual([]);
});

test('formats newline-only files as empty', async () => {
	const input = '\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toBe('');
	await expect(format(output, options)).resolves.toBe(output);
});

test('reports rejected regions with and without a file path', async () => {
	const input = '<div><p></div></p>';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const resultWithSource = await formatWithNotices(input, {
		filepath: 'foo/bar.md',
		...options,
	});
	const resultWithoutSource = await formatWithNotices(input, options);

	expect(resultWithSource.output).toBe('<div><p></div></p>\n');
	expect(resultWithSource.notices).toStrictEqual([
		[expect.stringContaining('foo/bar.md')],
	]);
	expect(resultWithoutSource.output).toBe(resultWithSource.output);
	expect(resultWithoutSource.notices).toHaveLength(1);
});

test.each(NESTING_CASES)(
	'formats HTML in a syntax tree 100 levels deep through $nesting',
	async ({ nest }) => {
		const input = `<div   class="foo">bar</div>\n\n${nest(100)}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const plainOutput = await format(input, { parser: 'markdown' });
		const expectedOutput = plainOutput.replace(
			'<div   class="foo">',
			'<div class="foo">'
		);
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each(NESTING_CASES)(
	'leaves HTML to plain Prettier 101 levels deep through $nesting',
	async ({ nest }) => {
		const input = `<div   class="foo">bar</div>\n\n${nest(101)}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{ content: 'no HTML', head: '' },
			{ content: 'literal markup', head: '`<b   >foo</b>`\n\n' },
			{
				content: 'protected HTML',
				head: '<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\n',
			},
			{
				content: 'an ignore directive before Markdown',
				head: '<!-- prettier-ignore -->\nRead *this*.\n\n',
			},
			{
				content: 'HTML after an inline ignore comment',
				head: 'Press <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n',
			},
			{
				content: 'a range comment in a paragraph',
				head: 'Read <!-- prettier-ignore-end --> here.\n\n',
			},
			{
				content:
					'protected HTML beside HTML after an inline ignore comment',
				head: '<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\nPress <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n',
			},
			{
				content: 'split HTML with an ignore comment',
				head: "<div class='download'><!-- prettier-ignore -->\n\nRead *this*.\n\n</div>\n\n",
			},
			{
				content: 'HTML nested in a region with an ignore comment',
				head: '<div><!-- prettier-ignore -->\n\n<p   class="foo">bar</p>\n\n> Press <kbd   >S</kbd> to save.\n\n</div>\n\n',
			},
			{
				content: 'split HTML in one ignored range',
				head: "<!-- prettier-ignore-start -->\n<div class='download'>\n\nRead *this*.\n\n</div>\n\n<!-- prettier-ignore-end -->\n\n",
			},
			{
				content: 'more than 100 open elements in one ignored range',
				head: `<!-- prettier-ignore-start -->\n${'<div>\n\n'.repeat(101)}${'</div>\n\n'.repeat(101)}<!-- prettier-ignore-end -->\n\n`,
			},
			{
				content: 'more than 100 open elements with an ignore comment',
				head: `<div><!-- prettier-ignore -->\n\n${'<div>\n\n'.repeat(100)}${'</div>\n\n'.repeat(101)}`,
			},
			{
				// The outer `div` holds no ignore comment of its own. The
				// fallback region covers the comment in the next `div`.
				content:
					'more than 100 open elements with an ignore comment in an inner element',
				head: `<div>\n\n<div><!-- prettier-ignore -->\n\n${'<div>\n\n'.repeat(100)}${'</div>\n\n'.repeat(102)}`,
			},
			{
				content: 'a range around an unclosed `div`',
				head: '<!-- prettier-ignore-start -->\n<div>\n\n<!-- prettier-ignore-end -->\n\nPlain prose.\n\n',
			},
			{
				// Prettier rejects `</br>`. Before correction, the later `</p>`
				// closes a different paragraph in the same block. The block
				// quote stays inside the paragraph with the ignore comment.
				content: 'HTML that corrections join to ignore comments',
				head: [
					'<div>',
					'',
					'<p>Draft<!-- prettier-ignore -->',
					'',
					'</div>',
					'',
					'<p>Line</br><p>Line</br><div></div>',
					'',
					'</p>',
					'',
					'> <div>',
					'>',
					'> <p>Draft<!-- prettier-ignore -->',
					'>',
					'> </div>',
					'>',
					'> <p>Line</br><p>Line</br><div></div>',
					'>',
					'> </p>',
					'',
					'',
				].join('\n'),
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'reports nothing beyond the depth limit for $content with the `$parser` parser',
	async ({ head, parser }) => {
		const input = `${head}${nestInBlockQuotes(101)}`;
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([]);
		expect(secondPass.notices).toStrictEqual([]);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				content: 'protected HTML beside independent HTML',
				head: '<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\nSee <a   href="#baz">baz</a>.\n\nPress <kbd   >S</kbd>.\n\n',
			},
			{
				content: 'split HTML with a directive before its opening block',
				head: "<!-- prettier-ignore -->\n<div class='download'>\n\nRead *this*.\n\n</div>\n\n",
			},
			{
				content: 'split HTML with a directive before each block',
				head: "<!-- prettier-ignore -->\n<div class='download'>\n\nRead *this*.\n\n<!-- prettier-ignore -->\n</div>\n\n",
			},
			{
				content: 'split HTML with an ignored range around each block',
				head: "<!-- prettier-ignore-start -->\n<div class='download'>\n\n<!-- prettier-ignore-end -->\n\nRead *this*.\n\n<!-- prettier-ignore-start -->\n</div>\n\n<!-- prettier-ignore-end -->\n\n",
			},
			{
				content: 'HTML around a nested region with an ignore comment',
				head: '<div   class="foo">\n\n<p><!-- prettier-ignore --><kbd   >S</kbd></p>\n\n</div>\n\n',
			},
			{
				content: 'HTML around a block quote with an ignore comment',
				head: '<div   class="foo">\n\n> Press <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n</div>\n\n',
			},
			{
				content: 'ignore comment text in an attribute',
				head: '<div title="<!-- prettier-ignore -->">bar</div>\n\n',
			},
			{
				content: 'ignore comment text in a script',
				head: '<script>\n<!-- prettier-ignore -->\n</script>\n\n',
			},
			{
				content: 'a range comment embedded in HTML',
				head: '<div><!-- prettier-ignore-start --><kbd   >S</kbd></div>\n\n',
			},
			{
				content: 'raw text that a paragraph leaves open',
				head: 'Run <script>\n\nfoo\n\n',
			},
			{
				content: 'more than 100 open elements',
				head: `${'<div>\n\n'.repeat(101)}${'</div>\n\n'.repeat(101)}`,
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'reports skipped HTML once beyond the depth limit for $content with the `$parser` parser',
	async ({ head, parser }) => {
		const input = `${head}${nestInBlockQuotes(101)}`;
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });
		const expectedNotices = [
			[
				expect.stringContaining(
					'The Markdown syntax tree is more than 100 levels deep.'
				),
			],
		];
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
		expect(secondPass.notices).toStrictEqual(expectedNotices);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) => [
		...[
			{
				input: `<div><!-- prettier-ignore -->${LATER_HTML}`,
				shape: 'HTML after an ignored unclosed `div`',
			},
			{
				input: '<div>\n\n<section><!-- prettier-ignore -->\n\nPlain prose.\n',
				shape: 'an unclosed `div` around an ignored `section`',
			},
			{
				input: `<div   class="a">\n\n<section   class="b"><!-- prettier-ignore -->${LATER_HTML}`,
				shape: 'HTML after a `div` and an ignored `section`',
			},
			{
				input: `<div><!-- prettier-ignore -->\n\n<section>${LATER_HTML}`,
				shape: 'HTML after an ignored `div` and a `section`',
			},
			{
				input: `<div><!-- prettier-ignore --></div><!-- open${LATER_HTML}`,
				shape: 'HTML after an unfinished comment',
			},
			{
				input: '> <div><!-- prettier-ignore -->\n>\n> Para <b   class="x">ok</b>.\n\nAfter <i   class="z">x</i>.\n',
				shape: 'an ignored unclosed `div` in a block quote',
			},
			{
				input: '<div>\n\nPlain prose.\n',
				shape: 'prose after an unclosed `div`',
			},
			{
				input: '<div>\n\n<p   class="y"><!-- prettier-ignore -->x</p>\n',
				shape: 'ignored HTML after an unclosed `div`',
			},
			{
				input: `<!-- prettier-ignore -->\n<div>${LATER_HTML}`,
				shape: 'HTML after a directive-protected `div`',
			},
			{
				input: `<div>\n\n<span><!-- prettier-ignore --></span>${LATER_HTML}`,
				shape: 'HTML after a `div` and an ignored `span`',
			},
			{
				input: `Para <!-- prettier-ignore --> with <pre>${LATER_HTML}`,
				shape: 'HTML after an ignored paragraph opening `pre`',
			},
			{
				input: 'Para with <pre>\n',
				shape: 'a paragraph opening `pre`',
			},
			{
				input: 'Para with <pre>x</pre> and <b   class="x">ok</b>.\n',
				shape: 'a paragraph with a closed `pre`',
			},
			{
				input: '<div   >\n\n<!-- prettier-ignore -->\n<p   >foo\n',
				shape: 'a directive-protected `p` after a `div`',
			},
			{
				input: `<div><!-- prettier-ignore --></div>${LATER_HTML}`,
				shape: 'HTML after an ignored closed `div`',
			},
			{
				input: `</div><!-- prettier-ignore -->${LATER_HTML}`,
				shape: 'HTML after an ignored stray closing tag',
			},
			{
				input: '<section>\n\n<div><!-- prettier-ignore -->\n\n</section>\n\nPara <b   class="x">ok</b>.\n',
				shape: 'HTML after an ignored `div` in a `section`',
			},
			{
				input: '<span><!-- prettier-ignore -->\n\nPara with <pre>\n\n</span>\n',
				shape: 'a paragraph opening `pre` in an ignored `span`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n\nAfter <b   class="x">ok</b>.\n',
				shape: 'HTML after an ignored `div` holding `pre`',
			},
			{
				input: '<div>\n\nPara <!-- prettier-ignore --> with <pre>\n\n</div>\n',
				shape: 'an ignored paragraph opening `pre` in a `div`',
			},
			{
				input: '<!-- prettier-ignore-start -->\n<div>\n<!-- prettier-ignore-end -->\n\nPlain prose.\n',
				shape: 'a range that ends inside an unclosed `div`',
			},
			{
				input: '<!-- prettier-ignore-start -->\n<div>\n\n<!-- prettier-ignore-end -->\n\nPlain prose.\n',
				shape: 'a range around an unclosed `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<!-- prettier-ignore-start -->\n<p   class="y">x</p>\n\nPara <b   class="x">ok</b>.\n\n<!-- prettier-ignore-end -->\n',
				shape: 'an ignored range after an ignored `div`',
			},
			{
				input: 'Release <pre>notes</br>\n======================\n\nAfter <b   class="x">ok</b>.\n',
				shape: 'HTML after a setext heading opening `pre`',
			},
			{
				input: 'Release <!-- prettier-ignore --> <pre>notes</br>\n======================\n\nAfter <b   class="x">ok</b>.\n',
				shape: 'HTML after an ignored setext heading',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<p   class="y">x</p>\n',
				shape: 'HTML in a block that an unfinished comment reaches',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<svg>\n',
				shape: 'an unclosed `svg` after an ignored `div`',
			},
		].map((row) => ({
			...row,
			expectedNotices: [
				[
					expect.stringContaining(
						'The Markdown syntax tree is more than 100 levels deep.'
					),
				],
			],
			notice: 'one notice',
			parser,
		})),
		...[
			{
				input: 'Para <!-- prettier-ignore --> with <pre>\n',
				shape: 'an ignored paragraph opening `pre`',
			},
			{
				input: 'Para <!-- prettier-ignore --> with <pre>\n\nPlain prose.\n',
				shape: 'prose after an ignored paragraph opening `pre`',
			},
			{
				input: 'Para with <pre><!-- prettier-ignore -->\n',
				shape: 'a paragraph with an ignored `pre`',
			},
			{
				input: 'Para with <pre><!-- prettier-ignore -->\n\nPlain prose.\n',
				shape: 'prose after a paragraph with an ignored `pre`',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n\nPlain prose.\n',
				shape: 'prose after a directive-protected `div`',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n\n<!-- prettier-ignore -->\n<p   class="y">later</p>\n',
				shape: 'protected HTML after a protected `div`',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n\n<p   class="y"><!-- prettier-ignore -->x</p>\n',
				shape: 'ignored HTML after a protected `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n',
				shape: 'an ignored unclosed `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\nPlain prose.\n',
				shape: 'prose after an ignored unclosed `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<p   class="y"><!-- prettier-ignore -->x</p>\n',
				shape: 'ignored HTML after an ignored `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<!-- prettier-ignore -->\n<p   class="y">x</p>\n',
				shape: 'protected HTML after an ignored `div`',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n',
				shape: 'a directive-protected unclosed `div`',
			},
			{
				input: `<div><!-- prettier-ignore -->${LATER_HTML}\n</div>\n`,
				shape: 'HTML in an ignored paired `div`',
			},
			{
				input: 'Para <!-- prettier-ignore --> with <pre>x</pre> and <b   class="x">ok</b>.\n',
				shape: 'a paragraph with an ignored closed `pre`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<section><!-- prettier-ignore -->\n\nPara <b   class="x">ok</b>.\n\n</section>\n',
				shape: 'an ignored `section` in an ignored `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n',
				shape: 'an ignored `div` holding `pre`',
			},
			{
				input: 'Release <pre>notes</br>\n======================\n',
				shape: 'a setext heading opening `pre`',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore -->\n',
				shape: 'a directive after an unfinished comment',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-start -->\n',
				shape: 'a range start after an unfinished comment',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-end -->\n',
				shape: 'a range end after an unfinished comment',
			},
		].map((row) => ({
			...row,
			expectedNotices: [],
			notice: 'no notice',
			parser,
		})),
	])
)(
	'gives $notice for $shape beyond the depth limit with the `$parser` parser',
	async ({ expectedNotices, input, parser }) => {
		const quotedInput = quoteBeyondDepthLimit(input);
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(quotedInput, { parser });
		const { notices, output } = await formatWithNotices(
			quotedInput,
			options
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore -->\n',
				shape: 'a directive after an unfinished comment',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-start -->\n',
				shape: 'a range start after an unfinished comment',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-end -->\n',
				shape: 'a range end after an unfinished comment',
			},
		].flatMap(({ input, shape }) => [
			{ depth: 'within the depth limit', input, parser, shape },
			{
				depth: 'beyond the depth limit',
				input: quoteBeyondDepthLimit(input),
				parser,
				shape,
			},
		])
	)
)(
	'raises nothing for $shape $depth in debug mode with `$parser`',
	async ({ input, parser }) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });

		await expect(format(input, options)).resolves.toBe(expectedOutput);
	}
);

test.each(['auto', 'off'] as const)(
	'prints front matter beyond the depth limit with `%s` embedded formatting',
	async (embeddedLanguageFormatting) => {
		const input = `---\ntitle:   foo\n---\n\n<div   class="bar">baz</div>\n\n${nestInBlockQuotes(101)}`;
		const baseline = {
			embeddedLanguageFormatting,
			parser: 'markdown' as const,
		};
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, baseline);
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	}
);

test('reports nothing for embedded Markdown beyond the depth limit', async () => {
	const input = `<div   class="foo">bar</div>\n\n\`\`\`md\n${nestInBlockQuotes(101)}\`\`\`\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const plainOutput = await format(input, { parser: 'markdown' });
	const expectedOutput = plainOutput.replace(
		'<div   class="foo">',
		'<div class="foo">'
	);
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('reports nothing beyond the depth limit for a partial range', async () => {
	const input = `<div   class="foo">bar</div>\n\n${nestInBlockQuotes(101)}`;
	const range = { rangeEnd: 10, rangeStart: 0 };
	const options = {
		...range,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, {
		...range,
		parser: 'markdown',
	});
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	expect(notices).toStrictEqual([]);
});

test('throws for HTML beyond the depth limit when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = `<div   class="foo">bar</div>\n\n${nestInBlockQuotes(101)}`;

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).rejects.toThrowErrorMatchingInlineSnapshot(
		`[Error: [prettier-plugin-markdown-html] \`PRETTIER_DEBUG\` stopped formatting (3:197). The Markdown syntax tree is more than 100 levels deep.]`
	);
});

test.each(MARKDOWN_PARSER_NAMES)(
	'prints ignored HTML beyond the depth limit when `PRETTIER_DEBUG` is set with the `%s` parser',
	async (parser) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input = `<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\nPress <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n${nestInBlockQuotes(101)}`;
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('reports plain Prettier’s error beyond the depth limit when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = `<div   class="foo">bar</div>\n\n\`\`\`js\nconst =\n\`\`\`\n\n${nestInBlockQuotes(101)}`;
	const baseline = { parser: 'markdown' };
	const options = { ...baseline, plugins: [pluginMarkdownHTML] };

	let expectedError: unknown;

	try {
		await format(input, baseline);
	} catch (error: unknown) {
		expectedError = error;
	}

	let result: unknown;

	try {
		await format(input, options);
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(expectedError, Error);
	assert.instanceOf(result, Error);

	expect(result.message).toBe(expectedError.message);
});

test('reports nothing beyond the depth limit when Prettier’s printer fails', async () => {
	const error = new Error('foo');
	const print = vi
		.spyOn(markdownPrinters.mdast, 'print')
		.mockImplementation(() => {
			throw error;
		});
	onTestFinished(() => {
		print.mockRestore();
	});
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	// A fresh plugin copies the failing print function into its printer.
	vi.resetModules();
	const plugin: Plugin = await import('./index.ts');
	const input = `<div   class="foo">bar</div>\n\n${nestInBlockQuotes(101)}`;

	await expect(
		format(input, { parser: 'markdown', plugins: [plugin] })
	).rejects.toBe(error);
	expect(warn).not.toHaveBeenCalled();
});

test('prints without formatted HTML using plain Prettier’s frames per level', async () => {
	// V8 limits how many frames a stack trace lists.
	const v8Error = Error as ErrorConstructor & { stackTraceLimit: number };
	const { stackTraceLimit } = v8Error;
	v8Error.stackTraceLimit = Number.POSITIVE_INFINITY;
	onTestFinished(() => {
		v8Error.stackTraceLimit = stackTraceLimit;
	});
	const { print: nativePrint } = markdownPrinters.mdast;
	let frameCount = 0;
	const print = vi
		.spyOn(markdownPrinters.mdast, 'print')
		.mockImplementation(function (this: unknown, ...params) {
			frameCount = Math.max(
				frameCount,
				new Error('foo').stack!.split('\n').length
			);

			return nativePrint.apply(this, params);
		});
	onTestFinished(() => {
		print.mockRestore();
	});

	// Reload the plugin so its printer picks up the spy.
	vi.resetModules();
	const plugin: Plugin = await import('./index.ts');
	const nativePlugin: Plugin = {
		parsers: {
			markdown: { ...markdownParsers.markdown, astFormat: 'foo' },
		},
		printers: { foo: { ...markdownPrinters.mdast } },
	};

	const countFrames = async (input: string, countedPlugin: Plugin) => {
		frameCount = 0;
		await format(input, { parser: 'markdown', plugins: [countedPlugin] });

		return frameCount;
	};

	const html = '<div   class="foo">bar</div>\n\n';
	const nativeGrowth =
		(await countFrames(nestInBlockQuotes(111), nativePlugin)) -
		(await countFrames(nestInBlockQuotes(101), nativePlugin));
	const growthWithinLimit =
		(await countFrames(nestInBlockQuotes(100), plugin)) -
		(await countFrames(nestInBlockQuotes(90), plugin));
	const growthBeyondLimit =
		(await countFrames(`${html}${nestInBlockQuotes(111)}`, plugin)) -
		(await countFrames(`${html}${nestInBlockQuotes(101)}`, plugin));

	expect(growthWithinLimit).toBe(nativeGrowth);
	expect(growthBeyondLimit).toBe(nativeGrowth);
});

test('formats block quotes 300 levels deep as plain Prettier does', async () => {
	const input = `${'> '.repeat(300)}<b   >hello</b>\n`;

	const expectedOutput = await format(input, { parser: 'markdown' });
	const output = await format(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(expectedOutput);
});

/**
 * Nests `div` elements in separate HTML blocks around the content. The marker
 * starts a block quote or list item, and the prefix continues it.
 */
function nestInHTMLBlocks(
	count: number,
	{
		attributes = '',
		content = 'foo',
		isClosed = true,
		marker = '',
		prefix = marker,
	}: {
		attributes?: string;
		content?: string;
		isClosed?: boolean;
		marker?: string;
		prefix?: string;
	} = {}
): string {
	const lines = [
		...Array.from({ length: count }, () => `<div${attributes}>`),
		content,
		...Array.from({ length: isClosed ? count : 0 }, () => '</div>'),
	];

	return lines
		.map(
			(line, index) =>
				`${index === 0 ? marker : prefix}${line}\n${prefix.trimEnd()}\n`
		)
		.join('');
}

/**
 * Returns the text from the start marker up to but excluding the end marker.
 */
function sliceBetween(text: string, start: string, end: string): string {
	return text.slice(text.indexOf(start), text.indexOf(end));
}

function openParagraphsInDiv(count: number, closingTag: string): string {
	return `<div   class="foo">\n${'<p>Item\n'.repeat(count)}<p>Line${closingTag}</p>\n\nText\n\n</div>\n\nOther <b   >bold</b>.\n`;
}

test('formats HTML blocks with 100 elements open at once', async () => {
	const input = nestInHTMLBlocks(100, { attributes: "   class='foo'" });
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toContain('<div class="foo">');
	expect(output).not.toContain("'foo'");
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		closing: 'without closing tags',
		count: 100,
		isClosed: false,
		position: '1:1',
	},
	{
		closing: 'without closing tags',
		count: 101,
		isClosed: false,
		position: '201:1',
	},
	{
		closing: 'with closing tags',
		count: 101,
		isClosed: true,
		position: '201:1',
	},
	{
		closing: 'with closing tags',
		count: 3000,
		isClosed: true,
		position: '201:1',
	},
	{
		closing: 'without closing tags',
		count: 3000,
		isClosed: false,
		position: '201:1',
	},
])(
	'leaves $count elements open to plain Prettier $closing',
	async ({ count, isClosed, position }) => {
		const input = nestInHTMLBlocks(count, {
			attributes: "   class='foo'",
			isClosed,
		});
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([
			[expect.stringContaining(`(${position})`)],
		]);
		expect(secondPass.notices).toHaveLength(1);
	}
);

test.each([
	{
		elements: 'elements that a later tag closes in their HTML block',
		input: `<ul   class='foo'>\n${'<li>bar\n'.repeat(149)}<li>bar</li>\n\nbaz\n\n</ul>\n`,
	},
	{
		elements: 'sibling elements',
		input: "<div   class='foo'>\n\nbar\n\n</div>\n\n".repeat(150),
	},
	{
		elements: 'void elements',
		input: `<div   class='foo'>\n\n${"<img   src='bar'>\n\n".repeat(150)}</div>\n`,
	},
])(
	'formats more than 100 $elements in a Markdown container',
	async ({ input }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toContain('class="foo"');
		expect(output).not.toContain("'");
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{ container: 'block quote', marker: '> ', position: '85:3', prefix: '> ' },
	{ container: 'list item', marker: '- ', position: '85:3', prefix: '  ' },
])(
	'counts elements open around a $container toward the limit',
	async ({ marker, position, prefix }) => {
		const input = [
			'<div>'.repeat(60),
			'',
			'Capped:',
			'',
			nestInHTMLBlocks(41, {
				attributes: "   class='foo'",
				marker,
				prefix,
			}),
			'Sibling:',
			'',
			nestInHTMLBlocks(40, {
				attributes: "   class='bar'",
				marker,
				prefix,
			}),
			'End.',
			'',
			'</div>'.repeat(60),
			'',
		].join('\n');
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(sliceBetween(output, 'Capped:', 'Sibling:')).toBe(
			sliceBetween(expectedOutput, 'Capped:', 'Sibling:')
		);
		expect(sliceBetween(output, 'Sibling:', 'End.')).toContain(
			'class="bar"'
		);
		expect(sliceBetween(output, 'Sibling:', 'End.')).not.toContain("'bar'");
		expect(output.slice(0, output.indexOf('Capped:'))).not.toBe(
			expectedOutput.slice(0, expectedOutput.indexOf('Capped:'))
		);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([
			[expect.stringContaining(`(${position})`)],
		]);
	}
);

test('leaves every region of a container beyond the limit to plain Prettier with one notice', async () => {
	const input = `<p   class='foo'>bar</p>\n\n${nestInHTMLBlocks(101, {
		content:
			"> <b   >baz</b>\n\n- <i   >qux</i>\n\nSee <a   href='#quux'>quux</a>.",
	})}`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, { parser: 'markdown' });
	const { notices, output } = await formatWithNotices(input, options);
	const secondPass = await formatWithNotices(output, options);

	expect(output).toBe(expectedOutput);
	expect(secondPass.output).toBe(output);
	expect(notices).toStrictEqual([[expect.stringContaining('(203:1)')]]);
	expect(secondPass.notices).toHaveLength(1);
});

test('corrects closing tags only outside a container beyond the limit', async () => {
	const input = `${nestInHTMLBlocks(101, {
		content: '<p>Line</br></p>',
		marker: '- ',
		prefix: '  ',
	})}- <p>Line</br></p>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const plainOutput = await format(input, { parser: 'markdown' });
	const lastTag = plainOutput.lastIndexOf('</br>');
	const expectedOutput = `${plainOutput.slice(0, lastTag)}<br />${plainOutput.slice(lastTag + '</br>'.length)}`;
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		['</br>', '</span>'].map((tag) => ({ parser, tag }))
	)
)(
	'limits 150 unclosed paragraphs before `$tag` with the `$parser` parser',
	async ({ parser, tag }) => {
		const input = openParagraphsInDiv(150, tag);
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([[expect.stringContaining('(101:1)')]]);
		expect(secondPass.notices).toStrictEqual([
			[expect.stringContaining('(101:1)')],
		]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'corrects `</br>` after 80 unclosed paragraphs with the `%s` parser',
	async (parser) => {
		const input = openParagraphsInDiv(80, '</br>');
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(
			`<div class="foo">\n${'  <p>Item</p>\n'.repeat(80)}  <p>Line<br /></p>\n\nText\n\n</div>\n\nOther <b>bold</b>.\n`
		);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([]);
		expect(secondPass.notices).toStrictEqual([]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'rejects `</span>` after 80 unclosed paragraphs with the `%s` parser',
	async (parser) => {
		const input = openParagraphsInDiv(80, '</span>');
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const plainOutput = await format(input, { parser });
		const expectedOutput = plainOutput.replace(
			'Other <b   >bold</b>.',
			'Other <b>bold</b>.'
		);
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([[expect.stringContaining('(2:1)')]]);
		expect(secondPass.notices).toStrictEqual([
			[expect.stringContaining('(2:1)')],
		]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'formats 150 paragraphs the HTML parser closes with the `%s` parser',
	async (parser) => {
		const input = openParagraphsInDiv(150, '<br />');
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(
			`<div class="foo">\n${'  <p>Item</p>\n'.repeat(150)}  <p>Line<br /></p>\n\nText\n\n</div>\n\nOther <b>bold</b>.\n`
		);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([]);
		expect(secondPass.notices).toStrictEqual([]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'formats a block quote within the limit after a correction with the `%s` parser',
	async (parser) => {
		const input = `<div   class="foo">\n${'<p>Item\n'.repeat(99)}<p>Line</br></p>\n\n> <section   class='inside'>\n>\n> Quoted text\n>\n> </section>\n\n</div>\n\nOther <b   >bold</b>.\n`;
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(
			`<div class="foo">\n${'  <p>Item</p>\n'.repeat(99)}  <p>Line<br /></p>\n\n> <section class="inside">\n>\n> Quoted text\n>\n> </section>\n\n</div>\n\nOther <b>bold</b>.\n`
		);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual([]);
		expect(secondPass.notices).toStrictEqual([]);
	}
);

test.each([
	{
		html: 'no ignore comment',
		input: nestInHTMLBlocks(101, { attributes: "   class='bar'" }),
		noticeCount: 1,
	},
	{
		html: 'an ignore comment in the first element of 100',
		input: `<div><!-- prettier-ignore -->\n\n${nestInHTMLBlocks(99)}</div>\n`,
		noticeCount: 0,
	},
	{
		html: 'an ignore comment in the first element',
		input: `<div><!-- prettier-ignore -->\n\n${nestInHTMLBlocks(100)}</div>\n`,
		noticeCount: 0,
	},
	{
		html: 'an ignore comment in an earlier independent element',
		input: `<p><!-- prettier-ignore --><b   >bar</b></p>\n\n${nestInHTMLBlocks(101)}`,
		noticeCount: 0,
	},
	{
		html: 'an ignore comment in a nested block quote',
		input: nestInHTMLBlocks(101, {
			content: '> <b>bar<!-- prettier-ignore --></b>',
		}),
		noticeCount: 0,
	},
	{
		html: 'an ignore comment in a nested paragraph',
		input: nestInHTMLBlocks(101, {
			content: '- See <!-- prettier-ignore --><b   >bar</b>.',
		}),
		noticeCount: 0,
	},
	{
		html: 'ignore comment text in an attribute',
		input: `<div title="<!-- prettier-ignore -->">bar</div>\n\n${nestInHTMLBlocks(101)}`,
		noticeCount: 1,
	},
	{
		html: 'ignore comment text in a script',
		input: `<script>\n<!-- prettier-ignore -->\n</script>\n\n${nestInHTMLBlocks(101)}`,
		noticeCount: 1,
	},
	{
		html: 'a list item that a directive protects',
		input: `<!-- prettier-ignore -->\n${nestInHTMLBlocks(101, { marker: '- ', prefix: '  ' })}\n<p   class='foo'>bar</p>\n`,
		noticeCount: 0,
	},
	{
		html: 'HTML that a range protects',
		input: `<!-- prettier-ignore-start -->\n${nestInHTMLBlocks(101)}<!-- prettier-ignore-end -->\n\nbar\n`,
		noticeCount: 0,
	},
	{
		html: 'protected HTML beside unprotected HTML',
		input: `<!-- prettier-ignore-start -->\n${nestInHTMLBlocks(101)}<!-- prettier-ignore-end -->\n\nbar <b   >baz</b>\n`,
		noticeCount: 1,
	},
])(
	'gives $noticeCount notices beyond the open element limit for $html',
	async ({ input, noticeCount }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const plainOutput = await format(input, { parser: 'markdown' });
		const expectedOutput = plainOutput.replace(
			"<p   class='foo'>",
			'<p class="foo">'
		);
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toHaveLength(noticeCount);
		expect(secondPass.notices).toHaveLength(noticeCount);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				depth: 'within the depth limit',
				nesting: '',
				reason: 'More than 100 HTML elements remain open after this block.',
			},
			{
				depth: 'beyond the depth limit',
				nesting: `\n${nestInBlockQuotes(101)}`,
				reason: 'The Markdown syntax tree is more than 100 levels deep.',
			},
		].flatMap(({ reason, ...depth }) =>
			[
				{
					expectedNotices: [],
					notice: 'no notice',
					paragraph: 'Read the notes.',
					text: 'plain prose',
				},
				{
					expectedNotices: [],
					notice: 'no notice',
					paragraph: 'Read <!-- prettier-ignore-start --> the notes.',
					text: 'an inline `prettier-ignore-start`',
				},
				{
					expectedNotices: [],
					notice: 'no notice',
					paragraph: 'Read <!-- prettier-ignore-end --> the notes.',
					text: 'an inline `prettier-ignore-end`',
				},
				{
					expectedNotices: [[expect.stringContaining(reason)]],
					notice: 'one notice',
					paragraph: 'Read <!-- foo --> the notes.',
					text: 'an ordinary inline comment',
				},
			].map((row) => ({ ...row, ...depth, parser }))
		)
	)
)(
	'gives $notice for $text between ignored ranges $depth with the `$parser` parser',
	async ({ expectedNotices, nesting, paragraph, parser }) => {
		const input = `<!-- prettier-ignore-start -->\n\n${'<div>\n\n'.repeat(101)}<!-- prettier-ignore-end -->\n\n${paragraph}\n\n<!-- prettier-ignore-start -->\n\n${'</div>\n\n'.repeat(101)}<!-- prettier-ignore-end -->\n${nesting}`;
		const options = { parser, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, { parser });
		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
		expect(secondPass.notices).toStrictEqual(expectedNotices);
	}
);

test('throws for elements open beyond the limit when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	await expect(
		format(nestInHTMLBlocks(101), {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		})
	).rejects.toThrow(
		/^\[prettier-plugin-markdown-html\] `PRETTIER_DEBUG` stopped formatting \(201:1\)\. /
	);
});

test('formats elements open beyond the limit around an ignore comment when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = `<div><!-- prettier-ignore -->\n\n${nestInHTMLBlocks(100)}</div>\n`;

	const expectedOutput = await format(input, { parser: 'markdown' });

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).resolves.toBe(expectedOutput);
});

test('formats in standalone mode', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginHTML, pluginMarkdownHTML],
	};

	const expectedOutput = await format(TEST_MARKDOWN, options);
	const output = await standaloneFormat(TEST_MARKDOWN, options);

	expect(output).toBe(expectedOutput);
});

test('formats in standalone mode when `singleAttributePerLine` is `true`', async () => {
	const input = '<div id = "foo" class = "bar">baz</div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		singleAttributePerLine: true,
	};

	const expectedOutput = await format(input, options);
	const output = await standaloneFormat(input, options);

	expect(output).toBe(expectedOutput);
});
