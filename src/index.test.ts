import type {
	Options,
	ParserOptions,
	Plugin,
	Printer,
	SupportOption,
} from 'prettier';
import type { PluginOptions } from './index.ts';
import type { AST } from './types/index.ts';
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
import formatWithNotices from '../tests/utilities/format-with-notices.ts';
import * as pluginMarkdownHTML from './index.ts';

test('exposes correct public API', () => {
	expectTypeOf(pluginMarkdownHTML).toExtend<Plugin>();

	expect(pluginMarkdownHTML).toHaveProperty('options');
	expect(pluginMarkdownHTML).toHaveProperty('parsers');
	expect(pluginMarkdownHTML).toHaveProperty('printers');

	expect(pluginMarkdownHTML.parsers).toHaveProperty('markdown');
	expect(pluginMarkdownHTML.parsers).toHaveProperty('remark');
	expect(pluginMarkdownHTML.printers).toHaveProperty('markdown-html-mdast');
	expect(pluginMarkdownHTML.parsers.markdown.astFormat).toBe(
		'markdown-html-mdast'
	);
	expect(pluginMarkdownHTML.parsers.remark.astFormat).toBe(
		'markdown-html-mdast'
	);

	expectTypeOf(
		pluginMarkdownHTML.printers['markdown-html-mdast']
	).toExtend<Printer>();
	expectTypeOf(
		(key: keyof PluginOptions) => pluginMarkdownHTML.options[key]
	).returns.toExtend<SupportOption>();

	expectTypeOf(
		pluginMarkdownHTML.options.htmlFragmentEmbeddedLanguageFormatting
			.choices
	)
		.items.toHaveProperty('value')
		.toEqualTypeOf<
			NonNullable<PluginOptions['htmlFragmentEmbeddedLanguageFormatting']>
		>();
	expectTypeOf(
		pluginMarkdownHTML.options.htmlFragmentWhitespaceSensitivity.choices
	)
		.items.toHaveProperty('value')
		.toEqualTypeOf<
			NonNullable<PluginOptions['htmlFragmentWhitespaceSensitivity']>
		>();

	expectTypeOf<PluginOptions>().toEqualTypeOf<{
		htmlFragmentBracketSameLine?: Options['bracketSameLine'];
		htmlFragmentEmbeddedLanguageFormatting?: Options['embeddedLanguageFormatting'];
		htmlFragmentPrintWidth?: Options['printWidth'];
		htmlFragmentSingleAttributePerLine?: Options['singleAttributePerLine'];
		htmlFragmentWhitespaceSensitivity?: Options['htmlWhitespaceSensitivity'];
	}>();
});

// Include the root, paragraph, and text node in the requested depth.
function nestInBlockQuotes(depth: number): string {
	return `${'> '.repeat(depth - 3)}foo\n`;
}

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

test('formats raw HTML in Markdown with `remark` as with `markdown`', async () => {
	const options = { plugins: [pluginMarkdownHTML] };

	const expectedOutput = await format(TEST_MARKDOWN, {
		...options,
		parser: 'markdown',
	});
	const output = await format(TEST_MARKDOWN, {
		...options,
		parser: 'remark',
	});

	expect(output).toBe(expectedOutput);
});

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
	'keeps the first line whole in HTML blocks that start with non-block tags',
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
	{ context: 'at the root', prefix: '' },
	{ context: 'in a block quote', prefix: '> ' },
	{ context: 'in a list item', prefix: '- quux\n\n  ' },
])('respects `cursorOffset` $context', async ({ prefix }) => {
	const input = `${prefix}<div id = "foo" class = "bar"><span>baz|qux</span></div>\n`;
	const options = {
		cursorOffset: input.indexOf('|'),
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		singleAttributePerLine: true,
	};

	const { cursorOffset, formatted } = await formatWithCursor(
		input.replace('|', ''),
		options
	);

	expect(formatted).toContain('id="foo"\n');
	expect(formatted).toContain('<span>bazqux</span>');
	expect(cursorOffset).toBe(formatted.indexOf('bazqux') + 3);
});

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
	{
		context: 'in an HTML block',
		endOfLine: 'cr',
		input: '<div id="foo" class="bar">baz</div>\n',
	},
	{
		context: 'in a block quote',
		endOfLine: 'cr',
		input: '> <div id="foo" class="bar">baz</div>\n',
	},
	{
		context: 'in a list item',
		endOfLine: 'cr',
		input: '- <div id="foo" class="bar">baz</div>\n',
	},
	{
		context: 'in a multi-line void tag',
		endOfLine: 'cr',
		input: '<img src="foo"\n  alt="bar">\n',
	},
	{
		context: 'in an HTML block',
		endOfLine: 'crlf',
		input: '<div id="foo" class="bar">baz</div>\n',
	},
	{
		context: 'in a block quote',
		endOfLine: 'crlf',
		input: '> <div id="foo" class="bar">baz</div>\n',
	},
	{
		context: 'in a list item',
		endOfLine: 'crlf',
		input: '- <div id="foo" class="bar">baz</div>\n',
	},
	{
		context: 'in a multi-line void tag',
		endOfLine: 'crlf',
		input: '<img src="foo"\n  alt="bar">\n',
	},
] as const)(
	'respects `endOfLine` set to `$endOfLine` $context',
	async ({ endOfLine, input }) => {
		const options = {
			endOfLine,
			parser: 'markdown' as const,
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
	const input =
		'<div id = "foo" class = "bar">baz</div>\n\nfoo <b id = "qux">quux</b>\n';
	const options = {
		insertPragma: true,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<!-- @format -->

		<div id="foo" class="bar">baz</div>

		foo <b id="qux">quux</b>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `printWidth`', async () => {
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 40,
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

foo <b id = "qux">quux</b>
`;
	const unformattedInput =
		'<div id = "foo" class = "bar">baz</div>\n\nfoo <b id = "qux">quux</b>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		requirePragma: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<!-- @format -->

		<div id="foo" class="bar">baz</div>

		foo <b id="qux">quux</b>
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

test('uses Prettier’s built-in Markdown hooks', async () => {
	const parse = vi.fn(markdownParsers.markdown.parse);
	const preprocess = vi.fn(markdownPrinters.mdast.preprocess);
	const earlierPlugin: Plugin = {
		parsers: {
			markdown: { ...markdownParsers.markdown, parse },
		},
		printers: {
			mdast: { ...markdownPrinters.mdast, preprocess },
		},
	};
	const input = '*   See <span id = "foo">bar</span>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [earlierPlugin, pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toBe('- See <span id="foo">bar</span>\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(parse).not.toHaveBeenCalled();
	expect(preprocess).not.toHaveBeenCalled();
});

test.each([
	'Before <title id = "foo">bar **baz</title> qux**\n',
	'Before **<title id = "foo">bar** baz</title> After\n',
	'Before <textarea id = "foo">bar\n\nbaz</textarea> After\n',
	'Before <textarea id = "foo">bar\n\n<b id="baz">qux</b>\n\n</textarea> After\n',
	'Before <textarea id = "foo">bar\n\n<div></textarea><section>\n\n<aside>baz</aside>\n</section>\n',
	'> Before <textarea>foo\n>\n> <script>\n>\n> bar</script>\n>\n> </textarea>\n',
])(
	'leaves raw text that takes in later Markdown to plain Prettier',
	async (input) => {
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

test('leaves setext headings with broken HTML to plain Prettier in debug mode', async () => {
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
	const baseline = {
		parser: 'markdown' as const,
		printWidth: 80,
		tabWidth: 4,
	};
	const options = { ...baseline, plugins: [pluginMarkdownHTML] };
	const plainOutput = await format(input, baseline);
	const expectedOutput = plainOutput
		.replace('<section   >', '<section>')
		.replace('# Save <kbd   >', '# Save <kbd>');

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		context: 'for a setext heading that leaves `pre` open',
		input: 'Release <pre>notes</br>\n======================\n\nAfter <b   class="foo">bar</b>.\n',
		position: { column: 9, line: 1 },
	},
	{
		context: 'for a closing tag without an element name',
		input: '<div>Label</></div>\n',
		position: { column: 11, line: 1 },
	},
	{
		context: 'for HTML after an ignored `div` holding `pre`',
		input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n\nAfter <b   class="foo">bar</b>.\n',
		position: { column: 1, line: 1 },
	},
	{
		context: 'for an unclosed `svg` after an ignored `div`',
		input: '<div><!-- prettier-ignore -->\n\n<svg>\n',
		position: { column: 1, line: 1 },
	},
	{
		context: 'for the first of several rejections',
		input: '<a>foo\n\n<b>bar\n',
		position: { column: 1, line: 1 },
	},
	{
		context: 'in a task list item',
		input: '- [ ] foo\n\n  <!-- bar\n',
		position: { column: 3, line: 3 },
	},
	{
		context: 'after a tab',
		input: '- <div>\n\t<span></div>\n',
		position: { column: 8, line: 2 },
		tabWidth: 2,
	},
	{
		context: 'after frontmatter',
		input: '---\na: b\n---\n\n<div><p></div></p>\n',
		position: { column: 15, line: 5 },
	},
	{
		context: 'with CRLF line endings',
		input: 'foo\r\n\r\n<div>\r\n<span></div>\r\n',
		position: { column: 7, line: 4 },
	},
])(
	'raises an error where the rejection starts $context in debug mode',
	async ({ input, position, tabWidth = 4 }) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			tabWidth,
		};

		await expect(format(input, options)).rejects.toHaveProperty(
			'loc.start',
			position
		);
	}
);

test('preserves an ATX heading when formatting its inline tag adds a newline', async () => {
	const input =
		'# See <span onclick="const a = 1; const b = 2;">setup</span>\n';

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(input);
	expect(notices).toHaveLength(1);
});

test('preserves a table cell when its inline tag formats across lines', async () => {
	const input = `| Key | *<span onclick="const a = 1; const b = 2;">B</span>* |
| --- | --- |
| Go | <span onclick='alert( "ready" )'>Open</span> |
`;
	const baseline = {
		parser: 'markdown' as const,
		printWidth: 80,
		tabWidth: 4,
	};
	const options = { ...baseline, plugins: [pluginMarkdownHTML] };
	const expectedOutput = await format(
		input.replace(`onclick='alert( "ready" )'`, `onclick="alert('ready')"`),
		baseline
	);

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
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
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	{
		input: '<div><b>foo</b></div>\u00A0\n\nbar\n',
		output: '<div><b>foo</b></div>\n\u00A0\n\nbar\n',
		place: 'after a closing tag',
	},
	{
		input: '<div>\u2028\n\nfoo\n\n</div>\n',
		output: '<div>\n  \u2028\n\nfoo\n\n</div>\n',
		place: 'after an opening tag',
	},
	{
		input: '<div>\n\nfoo\n\n</div>\u2009\n\nbar\n',
		output: '<div>\n\nfoo\n\n</div>\n\u2009\n\nbar\n',
		place: 'after the closing tag of a spanning element',
	},
	{
		input: '> <div><b>foo</b></div>\u3000\n\nbar\n',
		output: '> <div><b>foo</b></div>\n> \u3000\n\nbar\n',
		place: 'after a tag in a block quote',
	},
	{
		input: '- foo\n\n  <div><b>bar</b></div>\uFEFF\n\nbaz\n',
		output: '- foo\n\n  <div><b>bar</b></div>\n  \uFEFF\n\nbaz\n',
		place: 'after a tag in a list item',
	},
	{
		input: "<!-- foo -->\u00A0\n<div  class='bar'>baz</div>\n\nqux\n",
		output: '<!-- foo -->\u00A0\n<div class="bar">baz</div>\n\nqux\n',
		place: 'after a comment',
	},
])(
	'keeps non-ASCII whitespace $place',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	{
		context: 'inside a tag',
		input: '<div title="\n\n<div>"></div>\n',
	},
	{
		context: 'inside a tag in a list item',
		input: '- baz\n\n  <div title="\n\n  <div>"></div>\n',
	},
	{
		context: 'inside a tag in a block quote',
		input: '> <div title="\n>\n> <div>"></div>\n',
	},
	{
		context: 'inside raw text',
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
	},
	{
		context: 'inside raw text in a list item',
		input: '- baz\n\n  <div><textarea>foo\n\n  <div>bar</textarea></div>\n',
	},
	{
		context: 'inside raw text in a block quote',
		input: '> <div><textarea>foo\n>\n> <div>bar</textarea></div>\n',
	},
])(
	'leaves HTML that blank lines split $context to plain Prettier',
	async ({ input }) => {
		const { notices, output } = await formatWithNotices(input, {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	}
);

test('leaves attribute values that whitespace-only lines split to plain Prettier', async () => {
	const input = '<div title="\n  \n<div>"></div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test.each([
	{
		context: 'in a list item',
		embeddedLanguageFormatting: 'auto',
		input: '- foo\n\n  <script>\n  foo()\n\n  bar()\n  </script>\n',
		output: '- foo\n\n  <script>\n    foo();\n\n    bar();\n  </script>\n',
	},
	{
		context: 'in a quoted list item',
		embeddedLanguageFormatting: 'auto',
		input: '> - foo\n>\n>   <script>\n>   foo()\n>\n>   bar()\n>   </script>\n',
		output: '> - foo\n>\n>   <script>\n>     foo();\n>\n>     bar();\n>   </script>\n',
	},
	{
		context: 'in a block quote',
		embeddedLanguageFormatting: 'auto',
		input: '> <script>\n> foo()\n>\n> bar()\n> </script>\n',
		output: '> <script>\n>   foo();\n>\n>   bar();\n> </script>\n',
	},
	{
		context: 'in a nested block quote',
		embeddedLanguageFormatting: 'auto',
		input: '> > <script>\n> > foo()\n> >\n> > bar()\n> > </script>\n',
		output: '> > <script>\n> >   foo();\n> >\n> >   bar();\n> > </script>\n',
	},
	{
		context: 'in a list item without embedded formatting',
		embeddedLanguageFormatting: 'off',
		input: '- foo\n\n  <script>\n  foo()\n\n  bar()\n  </script>\n',
		output: '- foo\n\n  <script>\n    foo()\n\n    bar()\n  </script>\n',
	},
	{
		context: 'in a quoted list item without embedded formatting',
		embeddedLanguageFormatting: 'off',
		input: '> - foo\n>\n>   <script>\n>   foo()\n>\n>   bar()\n>   </script>\n',
		output: '> - foo\n>\n>   <script>\n>     foo()\n>\n>     bar()\n>   </script>\n',
	},
	{
		context: 'in a block quote without embedded formatting',
		embeddedLanguageFormatting: 'off',
		input: '> <script>\n> foo()\n>\n> bar()\n> </script>\n',
		output: '> <script>\n>   foo()\n>\n>   bar()\n> </script>\n',
	},
	{
		context: 'in a nested block quote without embedded formatting',
		embeddedLanguageFormatting: 'off',
		input: '> > <script>\n> > foo()\n> >\n> > bar()\n> > </script>\n',
		output: '> > <script>\n> >   foo()\n> >\n> >   bar()\n> > </script>\n',
	},
] as const)(
	'prints empty HTML lines $context without trailing whitespace',
	async ({ embeddedLanguageFormatting, input, output: expectedOutput }) => {
		const options = {
			embeddedLanguageFormatting,
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('leaves tags split by blank lines across uneven quote prefixes to plain Prettier', async () => {
	const input = '> > <div title="\n> >\n>><div>"></div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test.each([
	{
		context: 'before a comment',
		input: '<!-- foo --><div>\n<!-- bar -->\n\n</div>\n',
	},
	{
		context: 'before a comment in a list item',
		input: '- <!-- foo --><div>\n  <!-- bar -->\n\n  </div>\n',
	},
	{
		context: 'before an element',
		input: "<!-- foo --><div>\n<p data-x='bar'>baz</p>\n\n</div>\n",
	},
	{
		context: 'before a closing tag',
		input: '<!-- foo --><div>\n</div>\n',
	},
	{
		context: 'that ends with a complete element before a comment',
		input: '<!-- Comment 1 --><div   >foo</div>\n<!-- Comment 2 -->\n',
	},
])(
	'rejects an HTML block $context that would continue into the next block',
	async ({ input }) => {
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

test.each([
	{
		context: 'inside a single-quoted attribute on a long tag',
		input: `<span   title='Say "hi"  now' data-long-attribute-name="some long value that wraps" class="a b c">\n**foo**\n</span>\n`,
		output: `<span title='Say "hi"  now' data-long-attribute-name="some long value that wraps" class="a b c">\n  **foo**\n</span>\n`,
	},
	{
		context: 'around an escaped pipe outside a table',
		input: 'Press <kbd   class="key" title="Pipe \\|">\\|</kbd> to split the cell.\n',
		output: 'Press <kbd class="key" title="Pipe \\|">\\|</kbd> to split the cell.\n',
	},
	{
		context: 'around a literal checkbox outside a task item',
		input: "Press <kbd\n  class='key'>[x]</kbd> to close the tab.\n",
		output: 'Press <kbd class="key">[x]</kbd> to close the tab.\n',
	},
	{
		context: 'before an ignored table in a numbered item',
		input: "1. See the <a  href='docs'>guide</a>.\n\n   <!-- prettier-ignore -->\n   | foo | bar |\n   | --- | --- |\n",
		output: '1. See the <a href="docs">guide</a>.\n\n   <!-- prettier-ignore -->\n   | foo | bar |\n   | --- | --- |\n',
	},
	{
		context: 'before a closing tag on its own line',
		input: '<p>\n\n**Bold**\n\n<img   src="foo.png">\n</p>\n',
		output: '<p>\n\n**Bold**\n\n<img src="foo.png" />\n</p>\n',
	},
	{
		context: 'around a script string resembling an end tag',
		input: '<script>\nfoo("</script foo");\n</script>\n',
		output: '<script>\n  foo("</script foo");\n</script>\n',
	},
])('formats HTML $context', async ({ input, output: expectedOutput }) => {
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('rejects an element immediately before an ignore range', async () => {
	const input = '<hr   ><!-- prettier-ignore-start -->\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(input);
	await expect(formatWithNotices(output, options)).resolves.toMatchObject({
		output,
	});
	expect(notices).toHaveLength(1);
});

test('keeps a comment between paragraphs in a task item at the list indent', async () => {
	const input = '- [ ] Copyright <year>\n\n    <!-- Comment -->\n\n    bar\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		'- [ ] Copyright <year>\n\n  <!-- Comment -->\n\n  bar\n'
	);
	await expect(formatWithNotices(output, options)).resolves.toMatchObject({
		output,
	});
	expect(notices).toHaveLength(1);
});

test('rejects only the nested HTML block that would continue into its neighbor', async () => {
	const input =
		'<div>\n\n<!-- foo --><p   >bar</p>\n<p   >baz</p>\n\n</div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const plainOutput = await format(input, { parser: 'markdown' });
	const expectedOutput = plainOutput.replace('<p   >baz</p>', '<p>baz</p>');

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test('preserves consecutive comments', async () => {
	const input = '<!-- Comment 1 -->\n<!-- Comment 2 -->\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(input);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		input: '<!-- Comment -->\n<div   >foo</div>\n\n<p   >bar</p>\n',
		output: '<!-- Comment -->\n<div>foo</div>\n\n<p>bar</p>\n',
	},
	{
		input: '<div></div><div>\n<!-- Comment -->\n\n</div>\n',
		output: '<div></div>\n<div>\n  <!-- Comment -->\n\n</div>\n',
	},
])(
	'formats HTML around comments and leading elements',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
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
])(
	'leaves $context with an embedded ignore comment to plain Prettier',
	async ({ region }) => {
		const input = `${region}\nRead <a href='guide.md'>the guide</a>.<br>\n`;
		const baseline = {
			parser: 'markdown' as const,
			printWidth: 80,
			tabWidth: 4,
		};
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plainOutput = await format(input, baseline);
		const expectedOutput = plainOutput.replace(
			"<a href='guide.md'>the guide</a>.<br>",
			'<a href="guide.md">the guide</a>.<br />'
		);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('ignores broken HTML silently in debug mode', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input =
		'<ul>\n<!-- prettier-ignore -->\n<li>foo\n<li>bar</br></span></li>\n</ul>\n';
	const baseline = { parser: 'markdown' as const, tabWidth: 4 };
	const options = { ...baseline, plugins: [pluginMarkdownHTML] };
	const expectedOutput = await format(input, baseline);

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	expect(notices).toStrictEqual([]);
});

test.each([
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
] as const)(
	'rejects $context when wrapping adds a hard line break',
	async ({ input, printWidth }) => {
		const options = {
			parser: 'markdown' as const,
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

test('restores paragraph spacing when wrapping would add a hard line break', async () => {
	const input =
		"<kbd   class='key'   > Ctrl</kbd> + \\ to split the editor into two panes.\n";
	const options = {
		parser: 'markdown' as const,
		printWidth: 32,
		proseWrap: 'always' as const,
	};

	const { notices, output } = await formatWithNotices(input, {
		...options,
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, options));
	expect(notices).toHaveLength(1);
});

test.each([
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
] as const)(
	'formats a paragraph $context',
	async ({ input, options: overrides, output: expectedOutput }) => {
		const options = {
			...overrides,
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('formats other regions when plain Prettier adds a hard break', async () => {
	const input =
		'> Press <kbd   class="key"   >Ctrl</kbd> + \\ to split the editor into two side-by-side panes.\n\nOpen the <b   >View</b> menu to close a pane.\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 39,
		proseWrap: 'always' as const,
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		'> Press\n> <kbd   class="key"   >Ctrl</kbd> + \\\n> to split the editor into two\n> side-by-side panes.\n\nOpen the <b>View</b> menu to close a\npane.\n'
	);
	expect(notices).toHaveLength(1);

	// The next pass can accept the paragraph with its hard break in place.
	const { notices: nextNotices, output: nextOutput } =
		await formatWithNotices(output, options);

	expect(nextOutput).toBe(
		'> Press <kbd class="key">Ctrl</kbd> + \\\n> to split the editor into two\n> side-by-side panes.\n\nOpen the <b>View</b> menu to close a\npane.\n'
	);
	await expect(format(nextOutput, options)).resolves.toBe(nextOutput);
	expect(nextNotices).toStrictEqual([]);
});

test.each([
	{
		context: 'a `pre` block after a tab in a list item',
		input: '- foo\n \t<pre>\n   a\n    b <x\n  </pre>\n\nafter\n',
		noticeCount: 1,
		output: '- foo\n    <pre>\n   a\n    b <x\n  </pre>\n\nafter\n',
	},
	{
		context: 'HTML after extra spaces in a task list item',
		input: "- [ ]  <div class='note'>Docs</div>\n",
		noticeCount: 0,
		output: '- [ ] <div class="note">Docs</div>\n',
	},
	{
		context: 'HTML after a hard break in a tab-indented list item',
		input: '  1.\tfoo  \n    <b>bar</b>\n',
		noticeCount: 0,
		output: '1. foo  \n   <b>bar</b>\n',
	},
	{
		context: 'a `script` holding a lookalike closing tag',
		input: '<script>foo</scripts>bar</script>\n',
		noticeCount: 0,
		output: '<script>\n  foo</scripts>bar\n</script>\n',
	},
	{
		context: 'a void tag after a block quote and indented code',
		input: '>\n    l\n- <hr>\n',
		noticeCount: 0,
		output: '>\n\n    l\n\n- <hr />\n',
	},
])(
	'keeps the Markdown around $context reading as in the source',
	async ({ input, noticeCount, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(noticeCount);
	}
);

test.each([
	['hide visible task text', '- [ ] [a]:\f<kbd >K</kbd>\n- [a]\n', 80],
	['hide visible text', '[a]:\f<b  >x</b>\n\n[a]\n', 80],
	[
		'hide text below a footnote label',
		"- [^1]:\n  Install <img src='guide.png'> now\n\nSee [^1].\n",
		32,
	],
	[
		'turn an HTML tag into a footnote destination',
		'- [^1]:\n  <br> (opt) <img src=q>\n\nSee [^1].\n',
		24,
	],
	[
		'lose a link inside a block quote',
		'> [a]:\n> /u\fv\n> <br     > hi\n\n[a]\n',
		17,
	],
	[
		'lose a line separator in a destination',
		'- [ ] [a]: <a\\\u2028b>\n  <br     > hi\n\n[a]\n',
		24,
	],
	[
		'truncate a title below a definition',
		`- [docs]: /docs\n  "Install <img src='a.png'>" now\n\nSee [docs].\n`,
		80,
	],
	[
		'change a parenthesized title below a definition',
		'- [docs]: /docs\n  (press <kbd >K</kbd>) to search\n\nSee [docs].\n',
		80,
	],
	[
		'change a title after a footnote containing a tag',
		'- [^1]: <br>\n  (see <kbd >K</kbd>) now\n\nSee [^1].\n',
		80,
	],
	['redirect a link', '- [ ] [a]: <br> x\n- [a]\n\n[a]: /guide\n', 17],
	['create a link', '- [ ] [a]: /guide <img src=q> x\n- [a]\n', 31],
	[
		'lose a no-break space in a destination',
		'- [ ] [a]: /docs\u00A0v\n  <br     > hi\n\n[a]\n',
		25,
	],
	[
		'lose an escaped angle bracket in a destination',
		'- [ ] [a]: <a\\>b>\n  <br     > hi\n\n[a]\n',
		24,
	],
	['remove a link', '- [ ] [a]: /docs\n  <br     > hi\n\n[a]\n', 23],
	[
		'change a title',
		`- [x] [guide]: /guide "<span class='foo'>Guide</span>"\n\nSee [guide].\n`,
		80,
	],
	['join a definition to prose', '[a]:\f/u\n<br     > hi\n\n[a]\n', 14],
])(
	'rejects inline formatting that could %s',
	async (_, paragraph, printWidth) => {
		const input = `${paragraph}\n<b  >foo</b>\n`;
		const plainOptions = {
			parser: 'markdown',
			printWidth,
			proseWrap: 'always' as const,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, plainOptions);
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(plain.replace('<b  >foo</b>', '<b>foo</b>'));
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	}
);

test.each([
	['a label split by a template', '[a\n{{x}}\nb]: <br>\n\n[a {{x}} b]'],
	[
		'a title split by a template',
		'[r]: /a "x\n{{x}}\n<img src=q>"\n\n[<b>x</b>][r] ![logo][r]\n\n[r]: /old\n\nPress',
	],
	[
		'a title extending beyond a task',
		'- [x] [r]: /go\n"see\n{% x %}\n<br> now"\n\nSee [r]',
	],
	[
		'a title containing display math and block HTML',
		'- [r]: /a "x\n  $$\n  x\n  $$\n  <br>\n  extra"\n\nSee [r]',
	],
	[
		'a title containing an indented greater-than sign',
		'- [r]: /a "x\n  {{x}}\n       >\n  <img src=q>"\n\nSee [r]',
	],
	[
		'a title spanning separate block quotes',
		'> [r]: /a "x\n{{x}}\n> <img src=q>"\n\nSee [r]',
	],
	[
		'a title split by a footnote between block quotes',
		'- > [r]: /a "x\n  [^1]: y\n  > <img src=q>"\n\nSee [r]',
	],
	[
		'a footnote title split by a template',
		'- > [^1]: /a "x\n  {{x}}\n  > <img src=q>"\n\nSee [^1]',
	],
	[
		'a title that continues inside an ordered list',
		'[r]: /a "x\n{{x}}\n2. a\n<img src=q>"\n\nSee [r]',
	],
	[
		'a reference after a bullet with a trailing space',
		"    npm install\n\n- \n  <div class='note'>Note</div>\n- [r]: /docs\n\nSee [r]",
	],
	[
		'a reference after an indented bullet',
		"    npm install\n\n -\n   <div class='note'>Note</div>\n - [r]: /docs\n\nSee [r]",
	],
	[
		'a reference after a change of list delimiter',
		'- {% include %}\n  2. Build\n  3) <details><summary>S</summary><p>T</p></details>\n     - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after an empty marker',
		"    npm install\n\n-\n  <div class='note'>Note</div>\n- [ref]: /docs\n\nSee [ref]",
	],
	[
		'a reference below a setext heading',
		"    npm install\n\n2. Head\n   ===\n\n   <div class='note'>Note</div>\n3. [ref]: /docs\n\nSee [ref]",
	],
	[
		'a reference after a nested list and a footnote',
		'- - x\n  [^n]:\n    <hr>\n  - [r]: /go\n\nSee [r]',
	],
	[
		'a reference after a nested list and display math',
		'- - x\n  $$\n  x\n  $$\n  more\n    <hr>\n  - [r]: /go\n\nSee [r]',
	],
	[
		'a reference after an inline tag below display math',
		'- $$\n  x\n  $$\n  <b>\n  x <div>y</div>\n  </b>\n  - [ref]: /docs\n\nSee [ref]',
	],
	[
		'a reference after an indented block in an ordered list',
		"{% include %}\n2. Build\n    <div class='note'>Note</div>\n   - [ref]: /docs\n\nSee [ref]",
	],
	[
		'a reference after an ordered list under a footnote',
		'- [^1]: Foot\n  2. <details><summary>S</summary><p>T</p></details>\n     - [ref]: /docs\n\nSee [ref]',
	],
	[
		'a reference after a later ordered marker',
		'{% include %}\n2. Build\n3. <details><summary>S</summary><p>T</p></details>\n   - [ref]: /docs\n\nSee [ref]',
	],
	[
		'a reference after an empty first item and a second marker in prose',
		'{{x}}\n1.\n2. <details><summary>S</summary><p>T</p></details>\n   - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after a blank line before a nested list',
		'- {% x %}\n\n  2. <details><summary>S</summary><p>T</p></details>\n  - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after Prettier renumbers an item',
		'- {{x}}\n  2. A\n  3. B\n  1. <details><summary>S</summary><p>T</p></details>\n  - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after a comment in a renumbered task',
		'- {{x}}\n  9. Build\n  9. [ ] Test\n     <!-- Comment -->\n  2. [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after HTML moves up to a narrower marker',
		'- {{x}}\n  1.\n  10.\n      <details><summary>S</summary><p>T</p></details>\n  - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference below indented HTML continuation lines',
		'1. [^1]:\n   1)\n   10)\n       <hr>\n        <hr>\n   - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after a bullet hidden in an HTML block',
		"    npm install\n\n2. Build\n   <div class='note'>Note</div>\n- Test\n\n  <div class='note'>Note</div>\n- [r]: /docs\n\nSee [r]",
		2,
	],
	[
		'a reference after a quoted block that fits on one line',
		'- {{x}}\n  2. >\n     > <div>\n     > x\n     > </div>\n  3. [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after a list marker inside raw HTML',
		'- {{x}}\n  2. Build\n     <hr />\n  1) Test\n\n      <hr>\n  - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference after a template between lists',
		'- {{x}}\n  2. <div>\n     x\n     </div>\n  {{y}}\n  - Test\n\n      <hr>\n  2. [r]: /docs\n\nSee [r]',
		2,
	],
	[
		'a reference after text that continues a nested list',
		"- Text\n  - {{y}}\n  text\n    <div class='note'>Note</div>\n  - [r]: /docs\n\nSee [r]",
	],
	[
		'a reference inside a list nested in a quote',
		'{% include %}\n2. > - <details><summary>S</summary><p>T</p></details>\n   > - [r]: /docs\n\nSee [r]',
	],
	[
		'a reference in a quoted list split by a footnote',
		"- > - Build\n  [^1]: Foot\n  >   <div class='note'>Note</div>\n  > - [r]: /docs\n\nSee [r]",
	],
	[
		'a reference in a quoted list split by display math',
		"- > - Build\n  $$\n  x\n  $$\n  >   <div class='note'>Note</div>\n  > - [r]: /docs\n\nSee [r]",
	],
	[
		'a title after a list marker that Prettier treats as prose',
		'    npm install\n\n2. [r]: /a "x\n   <img src=q>"\n\nSee [r]',
	],
	[
		'a title below a two-digit list marker',
		'    npm install\n\n12.\n    [r]: /a "x\n    <br>"\n\nSee [r]',
	],
])(
	'preserves %s across Markdown blocks',
	async (_, markdown, noticeCount = 1) => {
		const input = `${markdown} <kbd class='key'>K</kbd>.\n`;
		const plainOptions = {
			parser: 'markdown',
			printWidth: 80,
			tabWidth: 2,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, plainOptions);
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(plain.replace("class='key'", 'class="key"'));
		expect(notices).toHaveLength(noticeCount);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	[
		'a lone bullet',
		"{% include x %}\n-\n     <div class='a'>Note</div>\n  - [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
		'{% include x %}\n-    <div class=\'a\'>Note</div>\n  - [ref]: /docs\n\nSee [ref] <kbd class="key">K</kbd>.\n',
		'{% include x %}\n- <div class="a">Note</div>\n- [ref]: /docs\n\nSee [ref] <kbd class="key">K</kbd>.\n',
	],
	[
		'a quoted bullet below a footnote',
		"[^1]: Foot\n2. > -\n   >     <div class='note'>Note</div>\n   >   - [r]: /docs\n\nSee [r] <kbd class='key'>K</kbd>.\n",
		'[^1]: Foot\n\n2. > -   <div class=\'note\'>Note</div>\n   >   - [r]: /docs\n\nSee [r] <kbd class="key">K</kbd>.\n',
		'[^1]: Foot\n\n2. > - <div class="note">Note</div>\n   > - [r]: /docs\n\nSee [r] <kbd class="key">K</kbd>.\n',
	],
	[
		'the second of two empty ordered list markers',
		"{{x}}\n1.\n1.\n     <div class='n'>N</div>\n   - [r]: /go\n\n[<b class='k'>x</b>][r]\n",
		'{{x}}\n1.\n1.   <div class=\'n\'>N</div>\n   - [r]: /go\n\n[<b class="k">x</b>][r]\n',
		'{{x}}\n1.\n1. <div class="n">N</div>\n\n- [r]: /go\n\n[<b class="k">x</b>][r]\n',
	],
])(
	'keeps a reference when Prettier moves indented HTML onto %s',
	async (_, input, firstPass, secondPass) => {
		const options = {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			tabWidth: 2,
		};
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(firstPass);
		expect(notices).toHaveLength(1);

		const second = await format(output, options);

		expect(second).toBe(secondPass);
		await expect(format(second, options)).resolves.toBe(second);
	}
);

test('formats a quoted list after Prettier separates it from the preceding paragraph', async () => {
	const input =
		"Steps:\n> 2. Install\n>\n>    <div class='note'>Note</div>\n> 3. [ref]: /docs\n\nSee [ref]\n";
	const options = {
		parser: 'markdown',
		tabWidth: 2,
		plugins: [pluginMarkdownHTML],
	};
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(input.replace('Steps:\n', 'Steps:\n\n'));
	expect(notices).toHaveLength(1);

	const second = await format(output, options);

	expect(second).toBe(
		'Steps:\n\n> 2. Install\n>\n>    <div class="note">Note</div>\n>\n> 3. [ref]: /docs\n\nSee [ref]\n'
	);
	await expect(format(second, options)).resolves.toBe(second);
});

test.each([
	[
		'a blank line after a template',
		'[r]: /a "x\n{{x}}\n\n<img src=q>"\n\nSee [r]\n',
		'[r]: /a "x\n{{x}}\n\n<img src="q" />"\n\nSee [r]\n',
	],
	[
		'a destination without a title delimiter',
		'[r]: /a x\n{{x}}\n<img src=q>"\n\nSee [r]\n',
		'[r]: /a x\n{{x}}\n<img src="q" />"\n\nSee [r]\n',
	],
	[
		'a blank line after an empty marker',
		"Steps:\n> -\n>\n>   <div class='note'>Note</div>\n",
		'Steps:\n\n> -\n>\n> <div class="note">Note</div>\n',
	],
	[
		'a blank line before a later item',
		"{% include %}\n2. Build\n\n3. <div class='note'>Note</div>\n",
		'{% include %}\n2. Build\n\n3. <div class="note">Note</div>\n',
	],
	[
		'a list marker below consecutive templates',
		'{% assign a = 1 %}\n{% include b.html %}\n1. <details><summary>S</summary><p>T</p></details>\n',
		'{% assign a = 1 %}\n{% include b.html %}\n1. <details>\n     <summary>S</summary>\n     <p>T</p>\n   </details>\n',
	],
	[
		'a marker when the HTML already aligns with the item',
		"{% include %}\n2. Build\n   <div class='note'>Note</div>\n",
		'{% include %}\n2. Build\n   <div class="note">Note</div>\n',
	],
	[
		'a footnote when the HTML is outside the nested list',
		'- - x\n  [^n]:\n   <hr>\n  - [r]: /go\n\nSee [r]\n',
		'- - x\n  [^n]:\n  <hr />\n  - [r]: /go\n\nSee [r]\n',
	],
	[
		'a blank line before a lone bullet',
		"{% include %}\n\n-\n     <div class='note'>Note</div>\n",
		'{% include %}\n\n- <div class="note">Note</div>\n',
	],
	[
		'a lone bullet when the block has no extra indentation',
		"{% include %}\n-\n  <div class='note'>Note</div>\n",
		'{% include %}\n- <div class="note">Note</div>\n',
	],
])('formats HTML after %s', async (_, input, expected) => {
	const options = {
		parser: 'markdown',
		printWidth: 80,
		tabWidth: 2,
		plugins: [pluginMarkdownHTML],
	};
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expected);
	expect(notices).toStrictEqual([]);
	await expect(format(output, options)).resolves.toBe(output);
});

test('formats a visible task paragraph that starts with a label and colon', async () => {
	const input = '- [ ] [WIP]: update the guide <br> today\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe('- [ ] [WIP]: update the guide <br /> today\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		context: 'after a link reference definition',
		input: '- [ ] [ref]: <div   >foo</div> bar\n  baz\n\nSee [ref].\n',
		options: { printWidth: 20, proseWrap: 'always' },
		output: '- [ ] [ref]:\n      <div>foo</div>\n      bar baz\n\nSee [ref].\n',
	},
	{
		context: 'after a hard break',
		input: '- [ ] foo\\\n      <p   >bar</p> baz\n',
		options: {},
		output: '- [ ] foo\\\n      <p>bar</p> baz\n',
	},
	{
		context: 'after a hard break and tabs',
		input: '- [ ] foo\\\n  \t\t<p   >bar</p> baz\n',
		options: {},
		output: '- [ ] foo\\\n      <p>bar</p> baz\n',
	},
] as const)(
	'formats block-shaped inline HTML on a task item’s continuation line $context',
	async ({ input, options: overrides, output: expectedOutput }) => {
		const options = {
			...overrides,
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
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
		context: 'an hgroup tag after a preserved soft break in a quote',
		input: "> Intro text\n> <hgroup  id='foo'>bar</hgroup>\n",
		output: '> Intro text\n> <hgroup id="foo">bar</hgroup>\n',
		overrides: { proseWrap: 'preserve' },
	},
	{
		context: 'a meta tag at a line break chosen by Prettier',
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
] as const)(
	'formats $context',
	async ({ input, output: expectedOutput, overrides }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			printWidth: 80,
			tabWidth: 4,
			...overrides,
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{
		input: 'Some text\n    <hr>\n    ---\n',
		nextOutput: 'Some text\n<hr />\n\\---\n',
	},
	{
		input: '  1) foo\n    <p   >bar</p>\n',
		nextOutput: '1. foo\n   <p>bar</p>\n',
	},
])(
	'preserves a paragraph whose printed continuation becomes an HTML block',
	async ({ input, nextOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);

		// The next pass reads the printed continuation as an HTML block.
		await expect(formatWithNotices(output, options)).resolves.toStrictEqual(
			{ notices: [], output: nextOutput }
		);
	}
);

test.each([
	{
		context: 'at the root',
		input: '<!-- prettier-ignore -->\n\n<div   >\n\n<p   >foo</p>\n</div>\n',
	},
	{
		context: 'in a block quote',
		input: '> <!-- prettier-ignore -->\n>\n> <div   >\n>\n> <p   >foo</p>\n> </div>\n',
	},
	{
		context: 'in a list item',
		input: '- <!-- prettier-ignore -->\n\n  <div   >\n\n  <p   >foo</p>\n  </div>\n',
	},
])('preserves ignored HTML groups $context', async ({ input }) => {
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
		context: 'two scripts in one HTML block',
		input: '<div>\n<script  >foo()</script>\n<script  >bar()</script>\n</div>\n',
		output: '<div>\n    <script>\n        foo();\n    </script>\n    <script>\n        bar();\n    </script>\n</div>\n',
	},
	{
		context: 'an image alone in a heading',
		input: '# <img  />\n',
		output: '# <img />\n',
	},
	{
		context: 'a link across blocks',
		input: '<a >\n\nfoo\n\n</a>\n',
		output: '<a>\n\nfoo\n\n</a>\n',
	},
	{
		context: 'an empty inline element',
		input: '<i  ></i>\n',
		output: '<i></i>\n',
	},
])(
	'formats $context with prose wrapping enabled',
	async ({ input, output: expectedOutput }) => {
		const options: Options = {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			proseWrap: 'always',
			tabWidth: 4,
		};
		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('formats a paragraph implicitly closed by a nested block', async () => {
	const input = '<p   ><div  >foo</div>\n\n</p>\n';
	const options: Options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe('<p></p>\n<div>foo</div>\n\n</p>\n');
	expect(notices).toHaveLength(1);
	await expect(formatWithNotices(output, options)).resolves.toMatchObject({
		output,
	});
});

test('reports independent inline rejections and formats later prose', async () => {
	const image = "<img\n  src='foo'>\n\n";
	const input = `${image}${image}foo <i   >bar</i>\n`;
	const options: Options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		tabWidth: 4,
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(`${image}${image}foo <i>bar</i>\n`);
	expect(notices).toHaveLength(2);
	await expect(formatWithNotices(output, options)).resolves.toStrictEqual({
		notices,
		output,
	});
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

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(input);
	expect(notices).toStrictEqual([]);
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

		const expectedOutput = await format(input, {
			parser: 'markdown',
			printWidth: 120,
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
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
	const expectedOutput = await format(input, {
		parser: 'markdown',
		plugins: [uppercase],
	});
	const options = { parser: 'markdown', plugins: [bundle] };

	expect(expectedOutput).toContain('\nHELLO\n');

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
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

test.each([
	['a conditional comment', '<!--[if IE]>x<![endif]-->', 1],
	['an ordinary comment', '<!-- note -->', 0],
] as const)(
	'keeps %s stable when Markdown trims trailing whitespace',
	async (_, comment, count) => {
		const input = `${comment}\u00A0`;
		const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(count);
	}
);

test('leaves a `pre` block followed by non-ASCII whitespace to plain Prettier', async () => {
	const input = '<pre>foo</pre>\u00A0\n\nbar\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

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
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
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

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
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
	'<div>foo</div>\n<x:y></x:y>\n\nbar\n\t```\n\n<div   >foo</div>\n',
	'foo\n\t```\n\n<div   >bar</div>\n\nbaz\n\t```\n\n<div>bar</div>\n',
])(
	'rejects the region whose fragment changes role among identical fragments',
	async (input) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		// Plain Prettier’s second pass differs, so check only the first.
		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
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
	async ({ input, output: expectedOutput }) => {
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

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('preserves ignored HTML in a list when a byte order mark moves to the start', async () => {
	const input = ' \uFEFF1.\n\n<!-- prettier-ignore -->\n\n1. <br>\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('reports skipped HTML when a byte order mark shifts Markdown offsets', async () => {
	const input = " \uFEFFfoo\n\n> <p class='foo'>bar</p>\n";
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);

	// On the next pass, Prettier strips the leading byte order mark before
	// parsing, so the offsets match again.
	await expect(format(output, options)).resolves.toBe(
		expectedOutput.replace("'foo'", '"foo"')
	);
	expect(notices).toHaveLength(1);
});

test('reports each rejected region when the input uses every marker character', async () => {
	const input = `\`\`\`\n\0${MARKER_CHARACTERS.join('')}\n\`\`\`\n\n<div   >foo</div>\n\nbar <b   >baz</b>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(2);
});

test('skips ignore directive notices when the input uses every marker character', async () => {
	const input = `\`\`\`\n\0${MARKER_CHARACTERS.join('')}\n\`\`\`\n\n<!-- prettier-ignore -->\n<div   >foo</div>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		context: 'before marker characters run out',
		input: `\`\`\`\n${MARKER_CHARACTERS.join('')}\n\`\`\`\n\n<div>foo</div>\n\n\`\`\`js\nconst =\n\`\`\`\n`,
	},
	{
		context: 'for fenced code after an empty list marker',
		input: '    npm install\n-\n  ```js\n  const a=\n  ```\n  <div>Docs</div>\n',
	},
	{
		context: 'beyond the depth limit',
		input: `<div   class="foo">bar</div>\n\n\`\`\`js\nconst =\n\`\`\`\n\n${nestInBlockQuotes(101)}`,
	},
])(
	'reports plain Prettier’s error $context in debug mode',
	async ({ input }) => {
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
	}
);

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
	await expect(format(output, options)).resolves.toBe(output);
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
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('restores plain Prettier’s blank line after a link reference definition', async () => {
	const input =
		'<div>\n\n[guide]: /guide\n</x-callout> <br>\n\n<pre>Example</pre><b>Text</b></div>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	expect(expectedOutput).toContain('[guide]: /guide\n\n</x-callout> <br>');

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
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

		expect(expectedOutput).toContain('- foo');

		const { notices, output } = await formatWithNotices(input, options);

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
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('keeps HTML after a `prettier-ignore` comment unformatted', async () => {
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
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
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

test('formats enclosing HTML and sibling regions around an embedded ignore comment', async () => {
	const input =
		'<section   >\n\n<p><!-- prettier-ignore -->foo<br></p>\n\n<p   >bar<br></p>\n\n</section>\n';
	const expectedOutput =
		'<section>\n\n<p><!-- prettier-ignore -->foo<br></p>\n\n<p>bar<br /></p>\n\n</section>\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		context: 'an attribute value',
		input: "<div title='<!-- prettier-ignore -->'>foo<br></div>\n",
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
		context: 'a paragraph under an ignore directive',
		input: '<!-- prettier-ignore -->\nfoo <b   >bar</b> baz\n',
		output: '<!-- prettier-ignore -->\nfoo <b   >bar</b> baz\n',
	},
	{
		context: 'a paragraph without the comment',
		input: 'foo <b   >bar</b> baz\n',
		output: 'foo <b>bar</b> baz\n',
	},
	{
		context: 'an HTML block under an ignore directive',
		input: '<!-- prettier-ignore -->\n<span></span><p   >foo</p>\n',
		output: '<!-- prettier-ignore -->\n<span></span><p   >foo</p>\n',
	},
	{
		context: 'an HTML block without the comment',
		input: '<span></span><p   >foo</p>\n',
		output: '<span></span><p>foo</p>\n',
	},
	{
		context: 'a heading under an ignore directive',
		input: '<!-- prettier-ignore -->\n# foo <b   >bar</b>\n',
		output: '<!-- prettier-ignore -->\n# foo <b   >bar</b>\n',
	},
	{
		context: 'a heading without the comment',
		input: '# foo <b   >bar</b>\n',
		output: '# foo <b>bar</b>\n',
	},
	{
		context: 'a table under an ignore directive',
		input: '<!-- prettier-ignore -->\n| foo <b   >bar</b> |\n| --- |\n| baz |\n',
		output: '<!-- prettier-ignore -->\n| foo <b   >bar</b> |\n| --- |\n| baz |\n',
	},
	{
		context: 'a table without the comment',
		input: '| foo <b   >bar</b> |\n| --- |\n| baz |\n',
		output: '| foo <b>bar</b> |\n| -------------- |\n| baz            |\n',
	},
])(
	'formats $context left by a moved or removed inline ignore comment',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('limits Markdown reparsing for many rejected closing tags', async () => {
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

	const { notices, output } = await formatWithNotices(input, options);
	const fullDocumentParses = parse.mock.calls.filter(
		([text]) => text.length > padding.length
	).length;
	const parsedBytes = parse.mock.calls.reduce(
		(total, [text]) => total + text.length,
		0
	);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices.length).toBeGreaterThan(0);
	expect(fullDocumentParses).toBeLessThanOrEqual(8);
	expect(parsedBytes).toBeLessThan(12 * input.length);
});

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

test.each([
	[
		'a footnote destination',
		"- [^1]:\n  <br>\n\nSee [^1] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a paragraph before a template',
		"Press <kbd class='key'>K</kbd>\n{% include %}\n<br>\nsetting === enabled\n",
	],
	[
		'a reference after indented code',
		"    npm install\n\n2. Build it.\n\n   <div class='note'>Note</div>\n3. [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference in a list numbered with closing parentheses',
		"    npm install\n\n2) Build it.\n\n   <div class='note'>Note</div>\n3) [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference after a template in a list',
		"- Build\n{% include %}\n\n  <div class='tip'>Tip</div>\n- [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference after code in a list containing a template',
		"- Build\n{% include %}\n\n      npm install\n\n  <div class='tip'>Tip</div>\n- [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference after a continuation line in a list',
		"- Build\n{% include %}\nmore\n\n  <div class='tip'>Tip</div>\n- [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference in a quoted list interrupted by a template',
		"> - Build\n{% include %}\n>\n>   <div class='tip'>Tip</div>\n> - [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference in a quoted list interrupted by two templates',
		"> - Build\n{% include %}\n{{ name }}\n>\n>   <div class='tip'>Tip</div>\n> - [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference in a nested quote interrupted by a template',
		"> > - Build\n{% include %}\n> >\n> >   <div class='tip'>Tip</div>\n> > - [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference after a nested list containing a template',
		"- Setup\n\n  - Build\n  {% include %}\n\n    <div class='tip'>Tip</div>\n  - [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
	[
		'a reference in a list with a wide parent marker',
		"-   Setup\n\n        npm install\n\n    2. Build\n\n       <div class='tip'>Tip</div>\n    3. [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
	],
])('keeps block HTML from changing %s', async (_, input) => {
	const plainOptions = { parser: 'markdown', printWidth: 8, tabWidth: 2 };
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);
	const plain = await format(input, plainOptions);

	expect(output).toBe(plain.replace("class='key'", 'class="key"'));
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test('formats indented HTML under a heading outside the preceding list', async () => {
	const input =
		"- <div>foo</div>\nbar\n\n## baz\n\n  <p class='qux'>quux</p>\n";
	const expectedOutput =
		'- <div>foo</div>\n\nbar\n\n## baz\n\n<p class="qux">quux</p>\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	['a list', "- Build\n\n{% include %}\n\n  <div class='tip'>Tip</div>\n"],
	[
		'a quoted list',
		"> - Build\n\n{% include %}\n\n>   <div class='tip'>Tip</div>\n",
	],
])(
	'formats indented HTML after a template separated from %s',
	async (_, input) => {
		const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
		const output = await format(input, options);

		expect(output).toBe(
			input.replace("  <div class='tip'", '<div class="tip"')
		);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	[
		'consecutive HTML blocks',
		"    npm install\n\n2. Build it.\n\n   <div class='note'>Note</div>\n\n   <div class='tip'>Tip</div>\n3. [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
		{},
		2,
	],
	[
		'an ordered marker on its own line',
		"    npm install\n\n2.\n   Build\n\n   <div class='tip'>Tip</div>\n3. [ref]: /docs\n\nSee [ref] <kbd class='key'>K</kbd>.\n",
		{ proseWrap: 'always', tabWidth: 4 },
		1,
	],
] as const)(
	'keeps a link definition after %s in a list',
	async (_, input, settings, noticeCount) => {
		const plainOptions = { parser: 'markdown', ...settings };
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);
		const plain = await format(input, plainOptions);

		expect(output).toBe(plain.replace("class='key'", 'class="key"'));
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(noticeCount);
	}
);

test('formats inline HTML on an indented continuation line after indented code', async () => {
	const input = "    npm install\ntext\n    <img src='icon.png' alt=''>\n";
	const expectedOutput =
		'    npm install\n\ntext\n<img src="icon.png" alt="" />\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('formats an indented continuation in a quoted paragraph with no empty list item', async () => {
	const input = "Install:\n> text\n    <img src=foo.png alt=''>\n";
	const expectedOutput =
		'Install:\n\n> text\n> <img src="foo.png" alt="" />\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		context: 'with a span',
		input: "    npm install\n-\n<span class='tip'>Install</span> it\n",
		output: '    npm install\n\n-\n<span class="tip">Install</span> it\n',
	},
	{
		context: 'with an image',
		input: "    npm install\n-\nRun <img src='icon.png'>\n",
		output: '    npm install\n\n-\nRun <img src="icon.png" />\n',
	},
])(
	'formats inline HTML after the renderer’s empty list item $context',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{
		context: 'before an indented hyphen',
		input: "Learn <b class='tip'>Prettier</b>\n      -\n",
		output: 'Learn <b class="tip">Prettier</b>\n\\-\n',
	},
	{
		context: 'in a task item before an indented hyphen',
		input: "- [ ] Learn <b class='tip'>Prettier</b>  \n        -\n",
		output: '- [ ] Learn <b class="tip">Prettier</b>  \n      -\n',
	},
])(
	'lays out inline HTML in a paragraph that plain Prettier keeps $context',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{
		blocks: ['paragraph'],
		context: 'that wrapping would turn into a setext heading',
		input: 'Learn <b class=tip>Prettier</b> abcd ===\n',
		nextNoticeCount: 1,
		nextOutput: 'Learn <b class=tip>Prettier</b> abcd ===\n',
		options: { printWidth: 40, proseWrap: 'always' as const },
		output: 'Learn <b class=tip>Prettier</b> abcd ===\n',
	},
	{
		blocks: ['paragraph'],
		context: 'that starts with a tag and would become a setext heading',
		input: '<b class=tip> foo</b> ===\n',
		nextNoticeCount: 1,
		nextOutput: '<b class=tip> foo</b> ===\n',
		options: { printWidth: 25, proseWrap: 'always' as const },
		output: '<b class=tip> foo</b> ===\n',
	},
	{
		blocks: ['paragraph', 'list'],
		context: 'that plain Prettier splits into a paragraph and a list',
		input: "Learn <b class='tip'>Prettier</b>  \n      - item\n",
		nextNoticeCount: 0,
		nextOutput: 'Learn <b class="tip">Prettier</b>\n\n- item\n',
		options: {},
		output: "Learn <b class='tip'>Prettier</b>  \n- item\n",
	},
])(
	'rejects a paragraph $context when formatting its HTML',
	async ({
		blocks,
		input,
		nextNoticeCount,
		nextOutput,
		options: rowOptions,
		output: expectedOutput,
	}) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			...rowOptions,
		};
		const plainOptions = { parser: 'markdown' as const, ...rowOptions };
		const plainRoot = (await markdownParsers.markdown.parse(
			expectedOutput,
			{} as ParserOptions
		)) as AST.Node;

		await expect(format(input, plainOptions)).resolves.toBe(expectedOutput);
		expect(plainRoot.children!.map(({ type }) => type)).toStrictEqual(
			blocks
		);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);

		// The next pass rejects both heading cases again. In the list case, it
		// formats the HTML in the separate paragraph.
		await expect(formatWithNotices(output, options)).resolves.toStrictEqual(
			{
				notices: Array.from({ length: nextNoticeCount }, () => [
					expect.any(String),
				]),
				output: nextOutput,
			}
		);
	}
);

test('keeps a title on the line after a titleless link reference definition', async () => {
	const input = '[ref]: /\n"foo <b class=\'tip\'>bar</b>"  \n      -\n';
	const expectedOutput = '[ref]: / "foo <b class=\'tip\'>bar</b>"\n\n-\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('rejects a quoted paragraph that formatting would widen into a setext heading', async () => {
	const input = '[ref]: / "title"\n"foo <b class=tip>bar</b>" ===\n';
	const expectedOutput =
		'[ref]: / "title"\n\n"foo\n<b class=tip>bar</b>" ===\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 25,
		proseWrap: 'always' as const,
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test.each([
	{
		context: 'in an empty nested list item',
		input: '1. -\n      <div>Install</div>\n',
		output: '1. - <div>Install</div>\n',
	},
	{
		context: 'after a nested list item',
		input: 'Steps:\n1. - item\n\n     <div>Install</div>\n',
		output: 'Steps:\n\n1. - item\n\n     <div>Install</div>\n',
	},
	{
		context: 'after an empty nested list item',
		input: 'Steps:\n1. -\n   <div>Install</div>\n',
		output: 'Steps:\n\n1. -\n   <div>Install</div>\n',
	},
])(
	'formats an HTML block $context when both parsers agree on its container',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	'-   foo\n\n    <!-- prettier-ignore -->\n    bar   *baz*\n\n    <div>qux</div>\n',
	'>foo\n>\n><!-- prettier-ignore -->\n>bar   *baz*\n>\n><div>qux</div>\n',
])(
	'prints an ignored paragraph as plain Prettier does when its prefix changes',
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
		input: '- a\n\n  Text  \n  \t<!-- Comment --> after\n',
	},
	{
		context: 'as the first block after a list item’s blank line',
		input: '- a\n\n  \t<!-- Comment --> after\n',
	},
	{
		context: 'after a hard line break in a block quote',
		input: '> Text  \n> \t<!-- Comment --> after\n',
	},
	{
		context: 'with a tab that starts partway through a tab stop',
		input: '- a\n\n   \t<!-- Comment --> after\n',
	},
	{
		context: 'on a later line of a list item’s HTML',
		input: '- <!-- Comment 1 -->\n  \t<!-- Comment 2 --> after\n',
	},
	{
		context: 'on a later line of a block quote’s HTML',
		input: '> <!-- Comment 1 -->\n> \t<!-- Comment 2 --> after\n',
	},
])(
	'rejects a tab-indented HTML block that formatting would split $context',
	async ({ input }) => {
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

test.each([
	{
		context: 'after a hard break with `tabWidth` set to 2',
		input: '- foo\n\n  bar\\\n  \t<p>baz</p> qux\n',
		tabWidth: 2,
		twin: '- foo\n\n  bar\\\n    <p>baz</p> qux\n',
	},
	{
		context: 'in a list item',
		input: '- foo\n\n  \t<div   >bar</div>\n',
		tabWidth: 4,
		twin: '- foo\n\n    <div   >bar</div>\n',
	},
	{
		context: 'in an ordered list item',
		input: '1. foo\n\n   \t<div   >bar</div>\n',
		tabWidth: 4,
		twin: '1. foo\n\n    <div   >bar</div>\n',
	},
	{
		context: 'in a block quote',
		input: '> foo\n>\n>\t<div   >bar</div>\n',
		tabWidth: 4,
		twin: '> foo\n>\n>   <div   >bar</div>\n',
	},
])(
	'formats a tab-indented HTML block $context like its space-indented twin',
	async ({ input, tabWidth, twin }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			tabWidth,
		};
		const expectedResult = await formatWithNotices(twin, options);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedResult.output);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(expectedResult.notices.length);
	}
);

test.each([
	{
		context: 'in a list item whose marker narrows',
		input: '-   foo\n\n    <!-- prettier-ignore -->\n    bar <b   >baz</b>\n===\n',
		output: '- foo\n\n  <!-- prettier-ignore -->\n    bar <b   >baz</b>\n===\n',
		tabWidth: 4,
	},
	{
		context: 'in a list item whose marker stays',
		input: '- foo\n\n  <!-- prettier-ignore -->\n  bar <b   >baz</b>\n===\n',
		output: '- foo\n\n  <!-- prettier-ignore -->\n  bar <b   >baz</b>\n===\n',
		tabWidth: 2,
	},
	{
		context: 'in a block quote whose marker widens',
		input: '>foo\n>\n><!-- prettier-ignore -->\n>bar <b   >baz</b>\n===\n',
		output: '> foo\n>\n> <!-- prettier-ignore -->\n> bar <b   >baz</b>\n===\n',
		tabWidth: 2,
	},
	{
		context: 'before a lazy line',
		input: '- foo\n\n  <!-- prettier-ignore -->\n  bar <b   >baz</b>\nqux\n',
		output: '- foo\n\n  <!-- prettier-ignore -->\n    bar <b   >baz</b>\nqux\n',
		tabWidth: 4,
	},
])(
	'keeps ignored block lines that lack container prefixes $context',
	async ({ input, output: expectedOutput, tabWidth }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			tabWidth,
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test('keeps plain Prettier’s indentation for a rejected HTML block in its container', async () => {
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
		input: `- [ ] Copyright <year> holder ${'y'.repeat(50)}\n  ${'x'.repeat(72)} zz\n\n  <div><p>foo</p></div>\n`,
		notices: [[expect.stringContaining('(1:17)')]],
		place: 'in a task list item',
	},
	{
		indentation: '  ',
		input: `- [ ] Copyright <!-- prettier-ignore --> <b >holder</b> ${'y'.repeat(50)}\n  ${'x'.repeat(72)} zz\n\n  <div><p>foo</p></div>\n`,
		notices: [],
		place: 'after an embedded ignore comment',
	},
	{
		indentation: '   ',
		input: `1. [ ] Copyright <year> holder ${'y'.repeat(50)}\n   ${'x'.repeat(72)} zz\n\n   <div><p>foo</p></div>\n`,
		notices: [[expect.stringContaining('(1:18)')]],
		place: 'in an ordered list',
	},
	{
		indentation: '  ',
		input: `> - [ ] Copyright <year> holder ${'y'.repeat(50)}\n>   ${'x'.repeat(72)} zz\n>\n>   <div><p>foo</p></div>\n`,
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

test.each([
	['a heading', 'Total  \n===', 4],
	[
		'a heading before a link definition',
		'1. Total  \n===\n\n     [guide]: /guide',
		2,
	],
	[
		'a heading directly after a link definition',
		'1. [guide]: /guide\n   Total  \n===',
		2,
	],
	['a heading in a nested list', '1. Total  \n===', 2],
	['a table', 'a | b  \n--- | ---', 4],
	['a table after a link definition', '1. [guide]: /guide\n| --- |', 2],
	[
		'a table before a footnote definition',
		'1. a | b  \n--- | ---\n\n     [^note]: /note',
		2,
	],
	['a table in a deeply nested list', '1. 1. a | b  \n--- | ---', 2],
])(
	'keeps a list paragraph before HTML from becoming %s',
	async (_, paragraph, tabWidth) => {
		const input = `- ${paragraph}\n\n\t<div class='note'>Docs</div>\n`;
		const plainOptions = { parser: 'markdown', tabWidth };
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, plainOptions);
		const expectedOutput = plain.replace("class='note'", 'class="note"');
		const { notices, output } = await formatWithNotices(input, options);

		// After the tab becomes spaces, plain Prettier can indent later lines.
		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(
			await format(expectedOutput, plainOptions)
		);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	['an empty heading', '- #\n\n\t<br>\n', 2, '- #\n\n  <br />\n'],
	[
		'a block quote',
		"- > **Note**\n\t> Run the installer first.\n\n\t<img src='a.png' alt=''>\n",
		2,
		'- > **Note**\n\n> Run the installer first.\n\n<img src="a.png" alt="" />\n',
	],
	[
		'a nested template',
		"- 1. {% include setup.md %}\n\n     2. Run it\n\n\t<img src='a.png' alt=''>\n",
		2,
		'- 1. {% include setup.md %}\n  2. Run it\n\n  <img src="a.png" alt="" />\n',
	],
	[
		'a nested link definition',
		"- 1. [r]: /u\n\n     2. Run it\n\n\t<img src='a.png' alt=''>\n",
		2,
		'- 1. [r]: /u\n  2. Run it\n\n  <img src="a.png" alt="" />\n',
	],
	[
		'a paragraph after a link definition',
		"- 1. [guide]: /guide\n\n     Install\n\n\t<div class='note'>Docs</div>\n",
		2,
		'- 1. [guide]: /guide\n\n  Install\n\n  <div class="note">Docs</div>\n',
	],
	[
		'a second list item',
		"- 1. Install\n  2. Run\n\n\t<div class='note'>Docs</div>\n",
		2,
		'- 1. Install\n\n2. Run\n\n<div class="note">Docs</div>\n',
	],
	[
		'a second paragraph',
		"- 1. Install\n\n     Then run the tests.\n\n\t<div class='note'>Docs</div>\n",
		2,
		'- 1. Install\n\n  Then run the tests.\n\n  <div class="note">Docs</div>\n',
	],
	[
		'a list after a link definition',
		"10. - [guide]: /guide\n      - Install\n\n\t<div class='note'>Docs</div>\n",
		4,
		'10. - [guide]: /guide\n    - Install\n\n<div class="note">Docs</div>\n',
	],
	[
		'a task list heading with no blank line before the tag',
		'- [ ] Set up\n  ===\n\t<br  >\n',
		2,
		'- [ ] Set up\n      \\===\n      <br />\n',
	],
	[
		'a task list heading',
		'- [ ] Install\n  =======\n\n\t<details><summary>Show the full log</summary><p>All tests passed.</p></details>\n',
		4,
		'- [ ] Install\n    \\=======\n\n<details><summary>Show the full log</summary><p>All tests passed.</p></details>\n',
	],
	[
		'a single-line quote',
		'- > Install\n\t<ul   class="steps"></ul>\n',
		4,
		'- > Install\n  <ul class="steps"></ul>\n',
	],
] as const)(
	'leaves HTML to Prettier when its indentation differs from %s',
	async (_, input, tabWidth, secondPass) => {
		const plainOptions = { parser: 'markdown', tabWidth };
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, plainOptions));
		expect(notices).toHaveLength(1);
		await expect(format(output, options)).resolves.toBe(secondPass);
	}
);

test('formats an aligned tag when plain Prettier creates a heading', async () => {
	const input = '- > a  \n=\n\n  <br>\n';
	const plainOptions = { parser: 'markdown', tabWidth: 2 };
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);
	const plain = await format(input, plainOptions);
	const plainNext = await format(plain, plainOptions);

	expect(output).toBe(plain.replace('<br>', '<br />'));
	await expect(format(output, options)).resolves.toBe(
		plainNext.replace('<br>', '<br />')
	);
	expect(notices).toHaveLength(0);
});

test.each([
	['a heading in a quote', '> a  \n  =', '  <br>'],
	['a shorter heading above a paragraph', '> a  \n=\n  > ===', '  <br>'],
	['a shorter heading above a thematic break', '> a  \n=\n  > ---', '  <br>'],
	['a table in a quote', '> a  \n| - |\nb | [target](/u)', '  <br>'],
	[
		'a table in a heading',
		'> a  \n| - |\nb | [target](/u)\n  > ===',
		'  <br>',
	],
	['a table with a form feed', '> a  \n|\f-|\nb | [target](/u)', '  <br>'],
	['a table with a vertical tab', '> a  \n|\v-|\nb | [target](/u)', '  <br>'],
	['a heading in a nested list', '1. a  \n=\n\n     c', '<br>'],
	[
		'a table in a nested list',
		'1. a  \n| - |\nb | [target](/u)\n\n     c',
		'<br>',
	],
])('keeps HTML alignment from creating %s', async (_, text, plainTag) => {
	const input = `- ${text}\n\n\t<br>\n`;
	const plainOptions = { parser: 'markdown', tabWidth: 2 };
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);
	const plainNext = await format(output, plainOptions);

	expect(output).toBe(await format(input, plainOptions));
	await expect(format(output, options)).resolves.toBe(
		plainNext.replace(plainTag, '<br />')
	);
	expect(notices).toHaveLength(1);
});

test.each([
	['a fence before a link definition', 'a ~~~\n\n       [a]: u', 9],
	['a literal backslash', 'a \\ b', 9],
	['a checkbox', '[ ] x [x]', 13],
] as const)(
	'keeps list indentation from changing %s',
	async (_, text, printWidth) => {
		const input = `- -  a\n     - ${text}\n\t<hr>\n\n[a]\n`;
		const plainOptions = {
			parser: 'markdown',
			printWidth,
			proseWrap: 'always' as const,
			tabWidth: 2,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);
		const plainNext = await format(output, plainOptions);

		expect(output).toBe(await format(input, plainOptions));
		await expect(format(output, options)).resolves.toBe(
			plainNext.replace('<hr>', '<hr />')
		);
		expect(notices).toHaveLength(1);
	}
);

test('leaves a nested list to Prettier when aligning HTML could rewrap prose', async () => {
	const input =
		"- 1. Install - macOS\n  2. Run it\n\n\t<img src='a.png' alt=''>\n";
	const plainOptions = {
		parser: 'markdown',
		proseWrap: 'always' as const,
		tabWidth: 2,
	};
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);
	const plainNext = await format(output, plainOptions);

	expect(output).toBe(await format(input, plainOptions));
	await expect(format(output, options)).resolves.toBe(
		plainNext.replace(
			"  <img src='a.png' alt=''>",
			'<img src="a.png" alt="" />'
		)
	);
	expect(notices).toHaveLength(1);
});

test('keeps a wrapped equals sign before a link inside a quote as text', async () => {
	const link = `[guide](https://example.com/${'x'.repeat(80)})`;
	const input = `- > ${'word '.repeat(14)}wordy\n= ${link}\n\n\t<br>\n`;
	const plainOptions = {
		parser: 'markdown',
		proseWrap: 'always' as const,
		tabWidth: 2,
	};
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);
	const plainNext = await format(output, plainOptions);

	expect(output).toBe(await format(input, plainOptions));
	await expect(format(output, options)).resolves.toBe(
		plainNext.replace('  <br>', '<br />')
	);
	expect(notices).toHaveLength(1);
});

test('keeps wrapped prose in a nested list from becoming a heading', async () => {
	const input = '- 1. foo bar =\n  2. c\n\n\t<br>\n';
	const plainOptions = {
		parser: 'markdown',
		printWidth: 12,
		proseWrap: 'always' as const,
		tabWidth: 2,
	};
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(await format(input, plainOptions));
	await expect(format(output, options)).resolves.toBe(
		'- 1. foo bar\n     =\n\n2. c\n\n<br />\n'
	);
	expect(notices).toHaveLength(1);
});

test.each([
	['a heading', 'foo  \n=', '\f/u'],
	['a table', 'foo | bar  \n--- | ---', '\f/u'],
	['a heading', 'foo  \n=', ' /a_(b'],
	['a table', 'foo | bar  \n--- | ---', ' /a_(b'],
])(
	'rejects alignment that could activate %s before a hidden definition (%#)',
	async (_, text, destination) => {
		const input = `- 1. ${text}\n\n     [guide]:${destination}\n\n\t<br>\n`;
		const plainOptions = { parser: 'markdown' };
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		const plainNext = await format(output, plainOptions);

		expect(output).toBe(await format(input, plainOptions));
		await expect(format(output, options)).resolves.toBe(
			plainNext.replace('<br>', '<br />')
		);
		expect(notices).toHaveLength(1);
	}
);

test.each([
	['a paragraph', '1. - foo\n2. > 1. <p   >bar baz</p>\n', 24, 5, 2],
	[
		'an image and a link',
		"1. - x\n2. > 1. <div id='abc'>\n   >\n   >    <img> [a](b)\n   >\n   >    </div>\n",
		24,
		5,
		2,
	],
	[
		'a deeply nested paragraph',
		'- 1. - x\n  1. > 1000. 1000. <p   >bar baz</p>\n',
		39,
		4,
		3,
	],
])(
	'defers formatting %s while nested ordered lists realign',
	async (_, input, printWidth, tabWidth, passes) => {
		const plainOptions = {
			parser: 'markdown',
			printWidth,
			proseWrap: 'always' as const,
			tabWidth,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		let text = input;

		for (let pass = 0; pass < passes; pass++) {
			const { notices, output } = await formatWithNotices(text, options);

			expect(output).toBe(await format(text, plainOptions));
			expect(notices).toHaveLength(1);

			text = output;
		}
	}
);

test.each([
	[
		'an image',
		"- <img src='guide.png'      alt=''> Read more\n- # Guide\n  ***\n\n  [guide]: /guide\n",
		37,
	],
	[
		'a tag after `<br>`',
		'- <br> <kbd             >K</kbd>\n  ***\n\n  # Guide\n',
		24,
	],
])(
	'keeps the break when shortening %s could add a paragraph wrapper',
	async (_, input, printWidth) => {
		const plainOptions = {
			parser: 'markdown',
			printWidth,
			proseWrap: 'always' as const,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);
		const next = await format(output, options);

		expect(output).toBe(await format(input, plainOptions));
		await expect(format(next, options)).resolves.toBe(next);
		expect(notices).toHaveLength(1);
	}
);

test.each([
	[
		'before a trailing definition',
		"- # Guide\n  ***\n  <img src='a.png'> Read more\n\n  [guide]: /guide\n",
	],
	[
		'when Prettier inserts a blank line before a heading',
		"- <img src='a.png'> Read more\n  # Guide\n\n  [guide]: /guide\n",
	],
	[
		'with a single-line footnote after a heading',
		"- <img src='a.png'> Read more\n  # Install\n\n  [^1]: /note\n",
	],
	[
		'with a second paragraph after a short footnote URL',
		"- <img src='a.png'> Read more\n  # Guide\n  [^1]: /note\n\n      more\n",
	],
	[
		'with a blank line after a single-line footnote in a block quote',
		"> - <img src='a.png'> Read more\n>   # Guide\n>\n>   [^1]: /note\n>\n>   [docs]: /docs\n",
	],
	[
		'with an undefined reference label',
		"- <img src='a.png'> Read [more]\n- # Title\n  ***\n\n  [guide]: /guide\n",
	],
	[
		'when a footnote wraps below the paragraph',
		"- <img src='a.png'> Read more\n\n  [^1]: https://example.com/guide\n",
	],
	[
		'when a blank line precedes a heading and a footnote in another item wraps',
		"- <img src='a.png'> Read more\n\n  # Guide\n- See notes\n  [^1]: Long enough to wrap this note.\n",
	],
	[
		'before a definition in the next item',
		"- <img src='a.png'> Read more\n- # Guide <img src='b.png'>\n  ***\n\n  [guide]: /guide\n",
	],
	[
		'after a definition in the previous item',
		"- [guide]: /guide\n\n  # Guide\n- <img src='a.png'> Read more\n",
	],
	[
		'after a thematic break',
		"- # Guide\n  ***\n\n  <img src='a.png'> Read more\n",
	],
	[
		'between items after a thematic break',
		"- # Guide\n  ***\n\n- <img src='a.png'> Read more\n",
	],
	[
		'after a nested thematic break',
		"- - # In\n    ***\n\n  # Head\n  <img src='a.png'> Read more words\n",
	],
	[
		'after a nested definition',
		"- - # Guide\n    [guide]: /guide\n\n  # More\n  <img src='a.png'> Read more\n",
	],
	[
		'with a footnote in a block quote',
		"> - [docs]: /docs\n>\n>   [^1]: /notes\n> - <img src='a.png'> Read more\n",
	],
	[
		'with a footnote that wraps after its URL',
		"- <img src='a.png'> Read more\n- ***\n\n  - # Notes\n    [^1]: https://example.com/guide explains each step\n- Next step\n",
	],
	[
		'with a footnote in an enclosing item',
		"> - - <img src='a.png'> Read more\n>\n>   [^1]: /notes\n",
	],
	[
		'with a footnote after a nested definition',
		"- - # First\n    [a]: /a\n  [^1]: /foot\n\n- <img src='a.png'> Read more\n",
	],
	[
		'with a prose footnote',
		"- # Guide\n  <img src='a.png'> Read more\n\n  [^1]: hello world\n",
	],
	[
		'with an empty footnote',
		"- # Guide\n  <img src='a.png'> Read more\n\n  [^1]:\n",
	],
])('matches plain Prettier’s image wrapping in a list %s', async (_, input) => {
	const plainOptions = {
		parser: 'markdown',
		printWidth: 22,
		proseWrap: 'always' as const,
	};
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const plain = await format(input, plainOptions);
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		plain.replace("<img src='b.png'>", '<img src="b.png" />')
	);

	// On the next pass, Prettier can rewrap a footnote. The plugin treats the
	// image on its own line as an HTML block.
	const plainNext = await format(output, plainOptions);
	const next = await format(output, options);

	expect(next).toBe(
		plainNext.replace("<img src='a.png'>", '<img src="a.png" />')
	);
	await expect(format(next, options)).resolves.toBe(next);
	expect(notices).toHaveLength(1);
});

test('uses plain Prettier when an image wraps after a visible task link', async () => {
	const input =
		"- [x] [Guide](/guide)\n\n  # Guide\n  <img src='a.png'> Read more\n";
	const plainOptions = {
		parser: 'markdown',
		printWidth: 22,
		proseWrap: 'always' as const,
	};
	const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(await format(input, plainOptions));
	await expect(format(output, options)).resolves.toBe(
		await format(output, plainOptions)
	);
	expect(notices).toHaveLength(1);
});

test.each([
	[
		'stays tight before an unrelated footnote',
		"- <img src='a.png'> Read more\n- <img src='b.png'> Learn more\n\n  [guide]: /guide\n\n[^1]: /note\n",
	],
	[
		'is already loose',
		"- # Guide\n\n  <img src='a.png'> Read more\n\n  [guide]: /guide\n",
	],
	[
		'has a blank line between items',
		"- <img src='a.png'> Read more\n\n- # Guide\n  ***\n\n  [guide]: /guide\n",
	],
	[
		'has a blank line before a definition and another item',
		"- # Guide\n  <img src='a.png'> Read more\n\n  [guide]: /guide\n- # More\n",
	],
	[
		'has a nested list after the image',
		"- <img src='a.png'> Read the guide first\n  - Install it\n  - Run it\n\n  [guide]: /guide\n",
	],
	[
		'loses a blank line before a nested list',
		"- <img src='a.png'> Read more words\n  - nested\n- ***\n\n  # Guide\n\n  - Install\n",
	],
	[
		'is already loose inside a block quote',
		"> - - Inner words\n>\n>   <img src='a.png'> Read more words\n>\n>   [i]: /i\n",
	],
	[
		'starts with a nested item containing only a definition',
		"- - [guide]: /guide\n\n  # Guide\n  <img src='a.png'> Read more\n",
	],
	[
		'has a blank line before a nested definition',
		"- - # Guide\n\n    [guide]: /guide\n\n  # More\n  <img src='a.png'> Read more\n",
	],
	[
		'starts with an empty nested item',
		"- -\n\n  # Guide\n  <img src='a.png'> Read more\n\n  [guide]: /guide\n",
	],
])(
	'uses plain Prettier when an image wraps and the list %s',
	async (_, input) => {
		const plainOptions = {
			parser: 'markdown',
			printWidth: 22,
			proseWrap: 'always' as const,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, plainOptions));
		expect(notices).toHaveLength(input.match(/<img/g)!.length);

		const next = await format(output, options);

		await expect(format(next, options)).resolves.toBe(next);
	}
);

test.each([
	['a nested list', '- Install'],
	['a code block', '~~~sh\n  npm install\n  npm run setup\n  ~~~'],
	['a block quote', '> Install'],
	['a heading after a footnote', '[^2]: /note\n  # Install'],
])(
	'uses plain Prettier for an image before %s when a footnote wraps',
	async (_, block) => {
		const input = `- <img src='a.png'> Read more\n  ${block}\n- See notes\n  [^1]: With enough words to wrap the note.\n- Next step\n`;
		const plainOptions = {
			parser: 'markdown',
			printWidth: 22,
			proseWrap: 'always' as const,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, plainOptions));
		expect(notices).toHaveLength(1);

		const next = await format(output, options);

		await expect(format(next, options)).resolves.toBe(next);
	}
);

test.each([
	[
		'a keyboard shortcut before a heading',
		"- <kbd class='key'> Enter</kbd>\n  # Install\n  [^1]: Long enough to wrap this note.\n",
		1,
	],
	[
		'an image and a link before a heading',
		"- <img src='a.png'> Read the <a href='/docs' title='Guide'>guide</a>\n  # Install\n  [^1]: https://example.com/guide\n",
		1,
	],
	[
		'a code fence followed by a list in a footnote',
		"- <img src='a.png'> Read the <a href='/docs' title='Guide'>guide</a>\n  ~~~sh\n  npm install\n  ~~~\n  [^1]: Steps\n      - Install\n      - Run\n",
		1,
	],
	[
		'a heading and a code fence with `tabWidth` set to 4',
		"- <img src='a.png'> Read the <a href='/docs' title='Guide'>guide</a>\n  # Install\n  [^1]: - Linux\n      ~~~sh\n      npm install\n      ~~~\n",
		1,
		4,
	],
	[
		'two paragraphs before a heading',
		"- <img src='a.png'> Read more\n\n  <img src='b.png'> Learn more\n\n  # Guide\n\n  [^1]: Long enough to wrap this note.\n",
		2,
	],
	[
		'two images followed by separate headings',
		"- <img src='a.png'> Read more\n  # Guide\n  <img src='b.png'> Learn more\n  # Demo\n  [^1]: Long enough to wrap this note.\n",
		2,
	],
])(
	'matches plain Prettier for %s when a footnote separates blocks in the same item',
	async (_, input, count, tabWidth = 2) => {
		const plainOptions = {
			parser: 'markdown',
			printWidth: 22,
			proseWrap: 'always' as const,
			tabWidth,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, plainOptions));
		expect(notices).toHaveLength(count);

		// Prettier can read the rejected tag as a block on the next pass.
		const next = await format(output, options);

		await expect(format(next, options)).resolves.toBe(next);
	}
);

test.each([
	['a link', '[docs](/docs)'],
	['emphasis', '_more_'],
	['an image', '![icon](/icon.png)'],
	['a code span', '`setup`'],
	['a reference link', '[install][guide]'],
	['a reference image', '![icon][guide]'],
	['a shortcut link', '[guide]'],
	['a hard break', 'a  \n  line'],
])(
	'matches plain Prettier when an image wraps before %s in a list',
	async (_, markdown) => {
		const input = `- <img src='a.png'> Read ${markdown}\n- # Title\n  ***\n\n  [guide]: /guide\n`;
		const plainOptions = {
			parser: 'markdown',
			printWidth: 22,
			proseWrap: 'always' as const,
		};
		const options = { ...plainOptions, plugins: [pluginMarkdownHTML] };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, plainOptions));
		expect(notices).toHaveLength(1);

		const next = await format(output, options);

		await expect(format(next, options)).resolves.toBe(next);
	}
);

test('formats images after a checkbox or directly before a word', async () => {
	const input =
		"- [guide]: /guide\n\n  # Guide\n- [ ] <img src='a.png'> Read more\n- <img src='b.png'>Read more\n";
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 22,
		proseWrap: 'always' as const,
	};
	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toContain('- [ ] <img src="a.png" />');
	expect(output).toContain('- <img src="b.png" />Read');
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('keeps Prettier’s indentation for a block quote containing rejected HTML', async () => {
	const input =
		"- > Copyright <year> bar\n  > baz\n\n\t<div class='note'>Docs</div>\n";
	const plainOptions = { parser: 'markdown', tabWidth: 4 };
	const expectedOutput = await format(input, plainOptions);

	const { notices, output } = await formatWithNotices(input, {
		...plainOptions,
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(expectedOutput);
	expect(notices).toHaveLength(2);
});

test('keeps Prettier’s wrapping before an HTML block in a task list', async () => {
	const input = `- [ ] Copyright holder ${'y'.repeat(50)}\n  ${'x'.repeat(72)} zz\n\n  <div><p>foo</p></div>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		proseWrap: 'always' as const,
		tabWidth: 4,
	};

	const { notices, output } = await formatWithNotices(input, options);

	const plainOutput = await format(input, { ...options, plugins: [] });

	expect(output).toBe(plainOutput.replace('<div>', '  <div>'));
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('aligns a rejected paragraph and the HTML block after it as plain Prettier does', async () => {
	const input = `- Copyright <year> holder ${'y'.repeat(50)}\n  ${'x'.repeat(74)} zz\n\n  <div><p>foo</p></div>\n`;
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
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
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
	'prints an ignore directive and the list it protects as plain Prettier does',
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

test('keeps plain Prettier’s indentation for indented code after a nested list', async () => {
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
	expect(notices).toStrictEqual([]);

	// On the second pass, plain Prettier reads `*b*` as emphasis.
	await expect(format(output, options)).resolves.toBe(
		await format(output, plainOptions)
	);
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

test.each(['parser', 'printer'] as const)(
	'reports an HTML %s failure while formatting a repeated closing tag',
	async (hook) => {
		const input =
			'See <a  href="foo">first</a> and <a  href="bar">second</a>.\n';
		const { html: parser } = pluginHTML.parsers;
		const { html: printer } = pluginHTML.printers;
		const error = new Error('Cannot format this HTML fragment');
		let matchingCallCount = 0;

		const failOnMatch = (text: string) => {
			if (text === '<a></a>' && ++matchingCallCount === 2) {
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
		expect(result).toHaveProperty('loc.start', { column: 55, line: 1 });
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
	'reports a configured embedded parser failure for an image with `$attribute`',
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

test('reuses closing tags for repeated linked badges', async () => {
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

	expect(output).toBe(
		`Badges: ${formattedBadge} ${formattedBadge} ${formattedBadge}\n`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(closingTagCalls).toHaveLength(1);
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
	await expect(format(resultWithSource.output, options)).resolves.toBe(
		resultWithSource.output
	);
	expect(resultWithSource.notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting in `foo/bar.md` (1:15). The plugin can’t format this markup in its Markdown context',
		],
	]);
	expect(resultWithoutSource.output).toBe(resultWithSource.output);
	expect(resultWithoutSource.notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:15). The plugin can’t format this markup in its Markdown context',
		],
	]);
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
