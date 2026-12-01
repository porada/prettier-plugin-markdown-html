import type {
	AstPath,
	Options,
	Parser,
	ParserOptions,
	Plugin,
	Printer,
} from 'prettier';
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

const TEST_EMBEDDED_MARKDOWN =
	'<p   align="center">foo</p>\n\n```markdown\n*   bar\n\n<div   >baz</div>\n```\n';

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

// Characters that the plugin can use to mark fragments in its trial print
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

function createPriorParser(
	parserName: (typeof MARKDOWN_PARSER_NAMES)[number]
): Parser {
	return {
		...markdownParsers[parserName],
		preprocess: async () => {
			await Promise.resolve();
			return 'Parser <span id = "foo">baz</span>\n';
		},
	};
}

function createPriorPrinter(identifier: string): Printer {
	const nativePrinterPreprocess = markdownPrinters.mdast.preprocess;

	return {
		...markdownPrinters.mdast,
		async preprocess(ast, options) {
			const root = (
				typeof nativePrinterPreprocess === 'function'
					? await nativePrinterPreprocess.call(
							markdownPrinters.mdast,
							ast,
							options
						)
					: ast
			) as AST.RootNode;
			const htmlNode = root.children
				.flatMap((node) => node.children ?? [])
				.find(
					(node): node is AST.HTMLNode =>
						node.type === 'html' && typeof node.value === 'string'
				);

			if (!htmlNode) {
				throw new TypeError('Expected an HTML node');
			}

			htmlNode.value = htmlNode.value.replace(
				/id\s*=\s*"[^"]*"/,
				`id="${identifier}"`
			);
			return root;
		},
	};
}

function copyOwnHooks(): { parser: Parser; printer: Printer } {
	const parser = pluginMarkdownHTML.parsers?.markdown;
	const printer = parser && pluginMarkdownHTML.printers?.[parser.astFormat];

	if (!parser || !printer) {
		throw new TypeError('Expected a `markdown` parser and its printer');
	}

	return { parser: { ...parser }, printer: { ...printer } };
}

function createPriorPlugin(
	parserName: (typeof MARKDOWN_PARSER_NAMES)[number]
): Plugin {
	return {
		parsers: {
			[parserName]: createPriorParser(parserName),
		},
		printers: {
			mdast: createPriorPrinter('bar'),
		},
	};
}

function createPluginReusingOpeningTag(
	parser: (typeof MARKDOWN_PARSER_NAMES)[number],
	tagName: string
): { plugin: Plugin; preparedLeaves: AST.Node[] } {
	const nativePrinter = markdownPrinters.mdast;
	const preparedLeaves: AST.Node[] = [];

	function reuseOpeningTag(parent: AST.Node): boolean {
		return (
			parent.children?.some((node, index, children) => {
				if (
					node.type !== 'html' ||
					!node.value?.startsWith(`<${tagName}`)
				) {
					return reuseOpeningTag(node);
				}

				const shared = Object.assign(preparedLeaves[0] ?? node, node);

				children[index] = shared;
				preparedLeaves.push(shared);
				return true;
			}) ?? false
		);
	}

	const plugin: Plugin = {
		parsers: { [parser]: { ...markdownParsers[parser] } },
		printers: {
			mdast: {
				...nativePrinter,
				async preprocess(ast, options) {
					const root = (await nativePrinter.preprocess!(
						ast,
						options
					)) as AST.RootNode;

					if (!reuseOpeningTag(root)) {
						throw new TypeError(
							`Expected an opening ${tagName} tag`
						);
					}

					return root;
				},
			},
		},
	};

	return { plugin, preparedLeaves };
}

test('composes native parser preprocess hooks', async () => {
	const nativePreprocess = markdownParsers.markdown.preprocess;

	markdownParsers.markdown.preprocess = async (text) => {
		await Promise.resolve();
		return `Native ${text}`;
	};

	onTestFinished(() => {
		markdownParsers.markdown.preprocess = nativePreprocess;
	});

	const parser = pluginMarkdownHTML.parsers?.markdown;

	if (!parser || typeof parser === 'function' || !parser.preprocess) {
		throw new TypeError('Expected a direct `markdown` parser');
	}

	const output = await parser.preprocess('foo\n', {
		plugins: [pluginMarkdownHTML],
	} as unknown as ParserOptions);

	expect(output).toBe('Native foo\n');
});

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
	expect(notices).toStrictEqual(expectedResult.notices);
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

test('leaves raw HTML alone under an alias for this plugin’s parser', async () => {
	const { parser } = copyOwnHooks();
	const input = '<div id = "foo">bar</div>\n';
	const aliasPlugin: Plugin = { parsers: { 'markdown-alias': parser } };
	const options = {
		parser: 'markdown-alias',
		plugins: [aliasPlugin, pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	expect(notices).toStrictEqual([]);
});

test('checks footnote definitions as printed with another Markdown parser', async () => {
	const parserPlugin: Plugin = {
		parsers: { markdown: { ...markdownParsers.markdown } },
	};

	const input =
		'[^foo]: bar\n\n    - [ ] baz\n\n      <div>\n      <p>qux</p>\n      </div>\n';

	await expect(
		format(input, {
			parser: 'markdown',
			plugins: [parserPlugin, pluginMarkdownHTML],
		})
	).resolves.toBe(await format(input, { parser: 'markdown' }));
});

test('checks Markdown with the last plugin that supplies the parser', async () => {
	const earlierPlugin: Plugin = {
		parsers: {
			markdown: {
				...markdownParsers.markdown,
				preprocess: (text) => text.replaceAll('foo', 'bar'),
			},
		},
	};
	const laterPlugin: Plugin = {
		parsers: { markdown: markdownParsers.markdown },
	};

	const input = '---\ntitle: foo\n---\n\nbaz\n';

	await expect(
		format(input, {
			parser: 'markdown',
			plugins: [earlierPlugin, laterPlugin, pluginMarkdownHTML],
		})
	).resolves.toBe(input);
});

test.each(MARKDOWN_PARSER_NAMES)(
	'composes prior parser and printer preprocess hooks with the `%s` parser',
	async (parserName) => {
		const priorPlugin = createPriorPlugin(parserName);
		const options = {
			parser: parserName,
			plugins: [priorPlugin, pluginMarkdownHTML],
		};

		const output = await format('ignored\n', options);

		expect(output).toMatchInlineSnapshot(`
			"Parser <span id="bar">baz</span>
			"
		`);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'skips prior `mdast` printer preprocessors with incompatible structural hooks with the `%s` parser',
	async (parserName) => {
		const priorPlugin: Plugin = {
			parsers: {
				[parserName]: markdownParsers[parserName],
			},
			printers: {
				mdast: {
					getVisitorKeys: () => [],
					preprocess: async () => {
						await Promise.resolve();
						return { type: 'custom' };
					},
					print: () => 'CUSTOM',
				},
			},
		};

		const priorOutput = await format('foo\n', {
			parser: parserName,
			plugins: [priorPlugin],
		});

		const expectedOutput = await format('foo\n', {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		});

		const output = await format('foo\n', {
			parser: parserName,
			plugins: [priorPlugin, pluginMarkdownHTML],
		});

		expect(priorOutput).toBe('CUSTOM');
		expect(output).toBe(expectedOutput);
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
		"Before <span
		  id="foo"
		  class="bar">baz</span> After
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
		expect(notices).toStrictEqual([
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Keep \`<${tagName}>\` and \`</${tagName}>\` together in one HTML block.`,
			],
		]);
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
		// The width keeps the line unwrapped, so only the tags change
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
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Keep `<title>` and `</title>` together in one HTML block.',
		parserName: 'markdown',
	},
	{
		input: 'Before **<title id = "foo">bar** baz</title> After\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:10). Keep `<title>` and `</title>` together in one HTML block.',
		parserName: 'markdown',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\nbaz</textarea> After\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'markdown',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<b id="baz">qux</b>\n\n</textarea> After\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'markdown',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<div></textarea><section>\n\n<aside>baz</aside>\n</section>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'markdown',
	},
	{
		input: '> Before <textarea>foo\n>\n> <script>\n>\n> bar</script>\n>\n> </textarea>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:10). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'markdown',
	},
	{
		input: 'Before <title id = "foo">bar **baz</title> qux**\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Keep `<title>` and `</title>` together in one HTML block.',
		parserName: 'remark',
	},
	{
		input: 'Before **<title id = "foo">bar** baz</title> After\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:10). Keep `<title>` and `</title>` together in one HTML block.',
		parserName: 'remark',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\nbaz</textarea> After\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'remark',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<b id="baz">qux</b>\n\n</textarea> After\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'remark',
	},
	{
		input: 'Before <textarea id = "foo">bar\n\n<div></textarea><section>\n\n<aside>baz</aside>\n</section>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'remark',
	},
	{
		input: '> Before <textarea>foo\n>\n> <script>\n>\n> bar</script>\n>\n> </textarea>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:10). Close `<textarea>` with `</textarea>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		parserName: 'remark',
	},
] as const)(
	'leaves raw text that takes in later Markdown to plain Prettier with the `$parserName` parser',
	async ({ input, notice, parserName }) => {
		const { notices, output } = await formatWithNotices(input, {
			parser: parserName,
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, { parser: parserName }));
		expect(notices).toStrictEqual([[notice]]);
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

test.each([
	{
		input: 'Before <center id = "foo" class = "bar">baz</center> After\n',
		output: `Before <center
  id="foo"
  class="bar">baz</center>
After
`,
	},
	{
		input: 'Before <details id = "foo" class = "bar">baz</details> After\n',
		output: `Before <details
  id="foo"
  class="bar">baz</details>
After
`,
	},
	{
		input: 'Before <source id = "foo" class = "bar"> After\n',
		output: `Before <source
  id="foo"
  class="bar"
/>
After
`,
	},
])(
	'keeps inline block HTML stable when wrapping prose',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			printWidth: 10,
			proseWrap: 'always' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('keeps closing block HTML stable when wrapping prose', async () => {
	const input = 'Before <center>foo bar baz qux </center> After\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 10,
		proseWrap: 'always' as const,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"Before <center>foo
		bar baz
		qux </center>
		After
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
		const expectedNotices = [
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (1:10). The formatted tag spans more than one line in a table cell.',
			],
		];

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(warn.mock.calls).toStrictEqual(expectedNotices);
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
		input: '<div title="\n\n<div>"></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		parserName: 'markdown',
		prefix: '',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (3:3). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		parserName: 'markdown',
		prefix: '  ',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:3). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		parserName: 'markdown',
		prefix: '> ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:6). Keep `<textarea>` and `</textarea>` together in one HTML block.',
		parserName: 'markdown',
		prefix: '',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (3:8). Keep `<textarea>` and `</textarea>` together in one HTML block.',
		parserName: 'markdown',
		prefix: '  ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Keep `<textarea>` and `</textarea>` together in one HTML block.',
		parserName: 'markdown',
		prefix: '> ',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		parserName: 'remark',
		prefix: '',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (3:3). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		parserName: 'remark',
		prefix: '  ',
	},
	{
		input: '<div title="\n\n<div>"></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:3). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		parserName: 'remark',
		prefix: '> ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:6). Keep `<textarea>` and `</textarea>` together in one HTML block.',
		parserName: 'remark',
		prefix: '',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (3:8). Keep `<textarea>` and `</textarea>` together in one HTML block.',
		parserName: 'remark',
		prefix: '  ',
	},
	{
		input: '<div><textarea>foo\n\n<div>bar</textarea></div>\n',
		notice: '[prettier-plugin-markdown-html] Skipped HTML formatting (1:8). Keep `<textarea>` and `</textarea>` together in one HTML block.',
		parserName: 'remark',
		prefix: '> ',
	},
] as const)(
	'leaves HTML that blank lines split inside a tag or raw text to plain Prettier with the `$parserName` parser',
	async ({ input, notice, parserName, prefix }) => {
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
		expect(notices).toStrictEqual([[notice]]);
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
		expect(notices).toStrictEqual([
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
			],
		]);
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
		expect(notices).toStrictEqual([
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (1:5). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
			],
		]);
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
	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (2:1). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		],
	]);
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
	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). Complete this tag, including any quoted attribute values, in the same HTML fragment.',
		],
	]);
});

test('leaves HTML blocks after tabs in list items to plain Prettier', async () => {
	const input = '- foo\n\t<details><span>\n\tbar\n';

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (2:2). Close `<details>` with `</details>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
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
		notices: [
			'(1:6). Close `<svg>` with `</svg>` in the same HTML block, before any enclosing element closes.',
		],
		output: '<div><svg></div>\n\n<p>foo</p>\n',
	},
	{
		input: '<div><math></div>\n\n<p   >foo</p>\n',
		notices: [
			'(1:6). Close `<math>` with `</math>` in the same HTML block, before any enclosing element closes.',
		],
		output: '<div><math></div>\n\n<p>foo</p>\n',
	},
	{
		input: '<div><object><svg></div>\n\n<source>\n<circle></circle>\n',
		notices: [
			'(1:14). Close `<svg>` with `</svg>` in the same HTML block, before any enclosing element closes.',
		],
		output: '<div><object><svg></div>\n\n<source />\n<circle></circle>\n',
	},
	{
		input: '<svg>\n\n</svg>\n\n<p   >foo</p>\n',
		notices: [
			'(1:1). Close `<svg>` with `</svg>` in the same HTML block, before any enclosing element closes.',
		],
		output: '<svg>\n\n</svg>\n\n<p>foo</p>\n',
	},
	{
		input: 'foo <span><svg></span></svg> bar.\n\n<p   >baz</p>\n',
		notices: [
			'(1:11). Close `<svg>` with `</svg>` in the same HTML block, before any enclosing element closes.',
		],
		output: 'foo <span><svg></span></svg> bar.\n\n<p>baz</p>\n',
	},
	{
		input: '<div><svg><title>foo</title></svg></div>\n\n<p   >bar</p>\n',
		notices: [],
		output: '<div>\n  <svg><title>foo</title></svg>\n</div>\n\n<p>bar</p>\n',
	},
])(
	'rejects only the region of an SVG or MathML element that its own closing tag doesn’t end where it opens',
	async ({ input, notices, output: expectedOutput }) => {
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
		expect(actualNotices).toStrictEqual(
			notices.map((notice) => [
				`[prettier-plugin-markdown-html] Skipped HTML formatting ${notice}`,
			])
		);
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
		notices: [
			'(7:1). Formatting would change whether Prettier reads this as inline HTML, an HTML block, or text. Check nearby line breaks, indentation, and code fences.',
		],
	},
	{
		input: 'foo\n\t```\n\n<div   >bar</div>\n\nbaz\n\t```\n\n<div>bar</div>\n',
		notices: [
			'(4:1). Formatting would change whether Prettier reads this as inline HTML, an HTML block, or text. Check nearby line breaks, indentation, and code fences.',
		],
	},
])(
	'rejects the region whose fragment changes role among identical fragments',
	async ({ input, notices }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices: actualNotices, output } = await formatWithNotices(
			input,
			options
		);

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		expect(actualNotices).toStrictEqual(
			notices.map((notice) => [
				`[prettier-plugin-markdown-html] Skipped HTML formatting ${notice}`,
			])
		);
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
				position: '1:1',
			},
			{
				input: '- <!-- foo --><div>\n  <!-- bar -->\n\n  </div>\n',
				position: '1:3',
			},
			{
				input: "<!-- foo --><div>\n<p data-x='bar'>baz</p>\n\n</div>\n",
				position: '1:1',
			},
			{
				input: '<!-- foo --><div>\n</div>\n',
				position: '1:1',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'rejects an HTML block whose join with the following HTML block would change on the next pass with the `$parser` parser ($input)',
	async ({ input, parser, position }) => {
		const options = { parser, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, { parser });
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). After formatting, this HTML block would combine with the HTML block after it, so formatting the result again would change it.`,
			],
		];

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(secondNotices).toStrictEqual(expectedNotices);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'rejects only the nested HTML block whose join would change on the next pass with the `%s` parser',
	async (parser) => {
		const input =
			'<div>\n\n<!-- foo --><p   >bar</p>\n<p   >baz</p>\n\n</div>\n';
		const options = { parser, plugins: [pluginMarkdownHTML] };
		const expectedNotices = [
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (3:1). After formatting, this HTML block would combine with the HTML block after it, so formatting the result again would change it.',
			],
		];
		const expectedOutput =
			'<div>\n\n<!-- foo --><p   >bar</p>\n<p>baz</p>\n\n</div>\n';

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(secondNotices).toStrictEqual(expectedNotices);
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
				input: '<!-- Comment 1 --><div   >foo</div>\n<!-- Comment 2 -->\n',
				output: '<!-- Comment 1 -->\n<div>foo</div>\n<!-- Comment 2 -->\n',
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
	const input = `\`\`\`\n${MARKER_CHARACTERS.join('')}\n\`\`\`\n\n<div   >foo</div>\n\nbar <b   >baz</b>\n`;
	const notice = (position: string) => [
		`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). The plugin can’t check this document’s HTML layout because every character it can use as a marker already appears in the text.`,
	];

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { parser: 'markdown' }));
	expect(notices).toStrictEqual([notice('5:1'), notice('7:5')]);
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
	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (3:27). Close `<pre>` with `</pre>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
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
	const notices = (line: number) => [
		[
			`[prettier-plugin-markdown-html] Skipped HTML formatting (${line}:1). After formatting, GitHub Flavored Markdown would no longer recognize this as an HTML block, and some of its content would be interpreted as Markdown.`,
		],
	];

	expect(output).toContain('[guide]: /guide\n\n</x-callout> <br>');

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input, options);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(actualNotices).toStrictEqual(notices(6));
	expect(secondNotices).toStrictEqual(notices(7));
});

test.each([
	{ input: '```md\nfoo\n```\n', parser: 'mdx' },
	{
		input: '<script type="text/markdown">\nfoo\n</script>\n',
		parser: 'html',
	},
])(
	'leaves Markdown embedded in `$parser` to a parser with its own syntax tree',
	async ({ input, parser }) => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const fooPlugin: Plugin = {
			parsers: {
				markdown: {
					astFormat: 'foo',
					locEnd: (node: { text: string }) => node.text.length,
					locStart: () => 0,
					parse: (text, { parentParser }) => ({
						parentParser,
						text,
						type: 'foo',
					}),
				},
			},
			printers: {
				foo: {
					print: (path) => {
						const { parentParser, text } = path.node as {
							parentParser: string;
							text: string;
						};

						return `${parentParser} ${text.trim().toUpperCase()}`;
					},
				},
			},
		};

		await expect(
			format(input, { parser, plugins: [fooPlugin, pluginMarkdownHTML] })
		).resolves.toBe(await format(input, { parser, plugins: [fooPlugin] }));
	}
);

test('leaves Markdown embedded in MDX to a parser with its own syntax tree when a later plugin supplies a Markdown printer', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = '```md\nfoo\n```\n';
	const fooPlugin: Plugin = {
		parsers: {
			markdown: {
				astFormat: 'foo',
				locEnd: (node: { text: string }) => node.text.length,
				locStart: () => 0,
				parse: (text) => ({ text, type: 'foo' }),
			},
		},
		printers: {
			foo: {
				print: (path) =>
					(path.node as { text: string }).text.trim().toUpperCase(),
			},
		},
	};
	const printerPlugin: Plugin = {
		printers: { mdast: markdownPrinters.mdast },
	};
	const expectedOutput = await format(input, {
		parser: 'mdx',
		plugins: [fooPlugin, printerPlugin],
	});

	expect(expectedOutput).toContain('\nFOO\n');
	await expect(
		format(input, {
			parser: 'mdx',
			plugins: [fooPlugin, pluginMarkdownHTML, printerPlugin],
		})
	).resolves.toBe(expectedOutput);
});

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

test.each([
	{
		hooks: 'a copy of this plugin’s Markdown parser that selects the native printer',
		plugins: [
			{
				parsers: {
					markdown: { ...copyOwnHooks().parser, astFormat: 'mdast' },
				},
			},
		],
		reference: [],
	},
	{
		hooks: 'this plugin and a copy of its Markdown parser',
		plugins: [
			pluginMarkdownHTML,
			{
				parsers: { markdown: copyOwnHooks().parser },
			},
		],
		reference: [pluginMarkdownHTML],
	},
	{
		hooks: 'this plugin and a lazy copy of its Markdown parser',
		plugins: [
			pluginMarkdownHTML,
			{
				parsers: {
					markdown: (async () => {
						await Promise.resolve();
						return copyOwnHooks().parser;
					}) as unknown as Parser,
				},
			},
		],
		reference: [pluginMarkdownHTML],
	},
])(
	'leaves Markdown embedded in code blocks to plain Prettier with $hooks',
	async ({ plugins, reference }) => {
		const options = { parser: 'markdown' as const, plugins };
		const expectedOutput = await format(TEST_EMBEDDED_MARKDOWN, {
			...options,
			plugins: reference,
		});

		const output = await format(TEST_EMBEDDED_MARKDOWN, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('leaves Markdown embedded in code blocks to plain Prettier with copies of this plugin’s Markdown parser and printer', async () => {
	const { parser, printer } = copyOwnHooks();
	let rootEmbedCallCount = 0;
	const options = {
		parser: 'markdown' as const,
		plugins: [
			{
				parsers: { markdown: parser },
				printers: {
					[parser.astFormat]: {
						...printer,
						embed(path: AstPath, embedOptions: Options) {
							if (
								path.node.type === 'root' &&
								++rootEmbedCallCount > 10
							) {
								throw new Error('Repeated embedded Markdown');
							}

							return printer.embed!(path, embedOptions);
						},
					},
				},
			},
		],
	};

	const output = await format(TEST_EMBEDDED_MARKDOWN, options);

	expect(output).toBe(
		'<p align="center">foo</p>\n\n```markdown\n- bar\n\n<div   >baz</div>\n```\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('leaves Markdown embedded in code blocks to plain Prettier with the Markdown parser of an independently loaded instance', async () => {
	vi.resetModules();
	const independentPlugin = await import('./index.ts');
	const options = {
		parser: 'markdown' as const,
		plugins: [
			pluginMarkdownHTML,
			{ parsers: { markdown: independentPlugin.parsers!.markdown! } },
		],
	};

	const output = await format(TEST_EMBEDDED_MARKDOWN, options);

	expect(output).toBe(
		'<p align="center">foo</p>\n\n```markdown\n- bar\n\n<div   >baz</div>\n```\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	'after this plugin',
	'alone',
	'before this plugin',
	'with the native printer',
] as const)(
	'formats Markdown through copied public parser hooks %s',
	async (placement) => {
		const { parser } = copyOwnHooks();
		const { astFormat, hasPragma, locEnd, locStart, parse, preprocess } =
			parser;
		const copiedParser = {
			astFormat,
			hasPragma,
			locEnd,
			locStart,
			parse,
			preprocess,
		};
		const copy: Plugin = {
			parsers: { markdown: copiedParser },
			printers: { [astFormat]: pluginMarkdownHTML.printers![astFormat]! },
		};
		const nativeCopy: Plugin = {
			parsers: { markdown: { ...copiedParser, astFormat: 'mdast' } },
		};
		const plugins = {
			'after this plugin': [pluginMarkdownHTML, copy],
			'alone': [copy],
			'before this plugin': [copy, pluginMarkdownHTML],
			'with the native printer': [nativeCopy],
		}[placement];
		const options = { parser: 'markdown' as const, plugins };
		const expectedOutput = await format(TEST_EMBEDDED_MARKDOWN, {
			...options,
			plugins:
				placement === 'with the native printer'
					? []
					: [pluginMarkdownHTML],
		});

		const output = await format(TEST_EMBEDDED_MARKDOWN, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each(['matching printer', 'parser', 'printer'] as const)(
	'gives Markdown embedded in code blocks plain Prettier’s output with a copy of this plugin’s Markdown parser and another plugin’s %s',
	async (hook) => {
		const copyPlugin: Plugin = {
			parsers: {
				markdown: { ...copyOwnHooks().parser, astFormat: 'mdast' },
			},
		};
		const parserPlugin: Plugin = {
			parsers: {
				markdown: {
					...markdownParsers.markdown,
					preprocess: (text) => text.replace('bar', 'qux'),
				},
			},
		};
		const printer: Printer = {
			...markdownPrinters.mdast,
			print: (path, options, print, args) =>
				path.node.type === 'word'
					? String(path.node.value).toUpperCase()
					: markdownPrinters.mdast.print(path, options, print, args),
		};
		const printerPlugin: Plugin = { printers: { mdast: printer } };
		const { parser } = copyOwnHooks();
		const matchingPrinter: Plugin = {
			printers: { [parser.astFormat]: printer },
		};
		const matchingParser: Plugin = { parsers: { markdown: parser } };
		const { effect, plugins, reference } = {
			'matching printer': {
				effect: '\n- BAR\n',
				plugins: [matchingPrinter, pluginMarkdownHTML, matchingParser],
				reference: [matchingPrinter, matchingParser],
			},
			'parser': {
				effect: '\n- qux\n',
				plugins: [parserPlugin, copyPlugin],
				reference: [parserPlugin],
			},
			'printer': {
				effect: '\n- BAR\n',
				plugins: [pluginMarkdownHTML, printerPlugin, copyPlugin],
				reference: [
					printerPlugin,
					{ parsers: { markdown: markdownParsers.markdown } },
				],
			},
		}[hook];
		const options = { parser: 'markdown' as const, plugins };
		const expectedOutput = await format(TEST_EMBEDDED_MARKDOWN, {
			parser: 'markdown',
			plugins: reference,
		});

		const output = await format(TEST_EMBEDDED_MARKDOWN, options);

		expect(expectedOutput).toContain(effect);
		expect(output).toBe(
			hook === 'matching printer'
				? expectedOutput.replace('<p   ', '<p ')
				: expectedOutput
		);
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

test.each([
	{
		input: '<!-- prettier-ignore --><p   >foo</p>\n',
		position: '1:1',
	},
	{
		input: '<!-- prettier-ignore --><p>foo</p><div   >\n\nbar\n\n</div>\n',
		position: '1:1',
	},
	{
		input: '<!-- prettier-ignore --><div><![CDATA[foo]]></div>\n',
		position: '1:1',
	},
	{
		input: '<pre   >foo</pre><!-- prettier-ignore --><p   >bar</p>\n',
		position: '1:18',
	},
	{
		input: '<pre title="<!-- prettier-ignore -->">foo</pre><!-- prettier-ignore --><p   >bar</p>\n',
		position: '1:48',
	},
	{
		input: '<pre>foo <!-- prettier-ignore --> bar</pre><!-- prettier-ignore --><p   >baz</p>\n',
		position: '1:10',
	},
	{
		input: '<div>foo <!-- prettier-ignore --> bar</div><!-- prettier-ignore --><p   >baz</p>\n',
		position: '1:44',
	},
	{
		input: '<script>foo("<!-- prettier-ignore -->")</script><!-- prettier-ignore --><p   >bar</p>\n',
		position: '1:49',
	},
	{
		input: '<pre>foo</pre><!-- prettier-ignore --><p>bar</p><div   >\n\n<pre>baz</pre><!-- prettier-ignore --><p>qux</p></div>\n',
		position: '1:15',
	},
	{
		input: '- <p   >foo</p><!-- prettier-ignore --><p   >bar</p><div   >\n\n  baz\n\n  </div>\n',
		position: '1:16',
	},
	{
		input: '<p   >foo</p><!-- prettier-ignore --><p   >bar</p><!-- prettier-ignore --><p   >baz</p><b   >qux</b>\n',
		position: '1:14',
	},
])(
	'rejects a region with an ignore comment beside other HTML at the top level of an HTML block',
	async ({ input, position }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). Formatting could change what this ignore comment protects. Put the comment in its own HTML block with no extra indentation or trailing whitespace. Keep any list or block quote prefix. If the comment follows an element, leave a blank line between them. In an HTML block that runs to a blank line, you can also use \`prettier-ignore\` inside an element that opens in that block.`,
			],
		];
		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(secondNotices).toStrictEqual(expectedNotices);
	}
);

test.each([
	{
		input: "<div>\n<!-- prettier-ignore --><section>\n\nSee  the <a href='guide.md'>guide</a>.\n\n</section>\n</div>\n",
		kind: 'closes in a later HTML block',
		position: '2:25',
		reason: 'An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
	},
	{
		input: "<p><!-- prettier-ignore --><section>\n\nSee  the <a href='guide.md'>guide</a>.\n\n<p   >More details</p>\n",
		kind: 'stays open to the end of the container',
		position: '1:28',
		reason: 'Close `<section>` with `</section>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
	},
])(
	'reports a partially ignored element that $kind',
	async ({ input, position, reason }) => {
		const baseline = {
			parser: 'markdown' as const,
			printWidth: 80,
			tabWidth: 4,
		};
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, baseline);
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). ${reason}`,
			],
		];

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(secondNotices).toStrictEqual(expectedNotices);

		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		await expect(
			format(input, options)
		).rejects.toThrowErrorMatchingSnapshot();
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				block: '<div>\n<!-- prettier-ignore -->\n<section>\n\nMarkdown\n\n</section>\n</span>\n</div>\n',
				issue: 'an ignore crossing before a later unmatched closing tag',
				position: '3:1',
				reason: 'An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
			},
			{
				block: '<div>\n</span><!-- prettier-ignore --><section>\n\nMarkdown\n\n</section>\n</div>\n',
				issue: 'an unmatched closing tag before a later ignore crossing',
				position: '2:1',
				reason: 'No opening `<span>` matches this `</span>` in the same Markdown region.',
			},
			{
				block: '<div>\n<!-- prettier-ignore -->\n<section>\n\nMarkdown\n\n</div>\n',
				issue: 'an unclosed element when its opening also marks an ignore crossing',
				position: '3:1',
				reason: 'Close `<section>` with `</section>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
			},
			{
				block: '<div></div>\n<!-- prettier-ignore -->\n<section>\n\nMarkdown.\n\n</section></span>\n',
				issue: 'an unmatched closing tag after a top-level ignore comment',
				position: '7:11',
				reason: 'No opening `<span>` matches this `</span>` in the same Markdown region.',
			},
			{
				block: '<div></div>\n<!-- prettier-ignore -->\n<section>\n\nMarkdown.\n\n</section>\n',
				issue: 'a misplaced top-level ignore comment',
				position: '2:1',
				reason: 'Formatting could change what this ignore comment protects. Put the comment in its own HTML block with no extra indentation or trailing whitespace. Keep any list or block quote prefix. If the comment follows an element, leave a blank line between them. In an HTML block that runs to a blank line, you can also use `prettier-ignore` inside an element that opens in that block.',
			},
			{
				block: '<div></br>\n<!-- prettier-ignore -->\n<section>\n\nMarkdown.\n\n</section>\n</div>\n',
				issue: 'an ignore crossing after a correctable closing tag',
				position: '3:1',
				reason: 'An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
			},
			{
				block: '<div>\n<!-- prettier-ignore -->\n<section></span></em>\n\nMarkdown.\n\n</section>\n</div>\n',
				issue: 'an ignore crossing before two adjacent unmatched tags',
				position: '3:1',
				reason: 'An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
			},
			{
				block: '<div>\n<!-- prettier-ignore -->\n<section>\n<p><div></div></p>\n\nMarkdown.\n\n</section>\n</div>\n',
				issue: 'an ignore crossing before misnested HTML in the same block',
				position: '3:1',
				reason: 'An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
			},
			{
				block: '<div>\n<!-- prettier-ignore -->\n<section><p><div></div></p>\n\nMarkdown.\n\n</section>\n</div>\n',
				issue: 'an ignore crossing before misnested HTML on the same line',
				position: '3:1',
				reason: 'An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
			},
			{
				block: '<div></div>\n<!-- prettier-ignore -->\n<section>\n</span>\n\nMarkdown.\n\n</section>\n',
				issue: 'an unmatched closing tag in the same block as a top-level ignore comment',
				position: '4:1',
				reason: 'No opening `<span>` matches this `</span>` in the same Markdown region.',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'reports $issue with the `$parser` parser',
	async ({ block, parser, position, reason }) => {
		const input = `${block}\nRead <a href='guide.md'>the guide</a>.\n`;
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plainOutput = await format(input, baseline);
		const expectedOutput = plainOutput.replace(
			"href='guide.md'",
			'href="guide.md"'
		);
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). ${reason}`,
			],
		];

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(warn.mock.calls).toStrictEqual(expectedNotices);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'reports an ignore crossing before an unmatched tag and unfinished attribute with the `%s` parser',
	async (parser) => {
		const input = `<div>
<!-- prettier-ignore -->
<section>
</span>
<img src="

Markdown.

</section>
</div>
`;
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, baseline);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (3:1). An ignore directive covers only part of this `<section>` element. Keep the whole element inside or outside the ignored source.',
			],
		]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'formats a section after an ignore comment in the preceding paragraph with the `%s` parser',
	async (parser) => {
		const input = `<div>
<p>intro <!-- prettier-ignore -->
<section>

Markdown

</section>
</div>
`;
		const expectedOutput = `<div>
    <p>
        intro
        <!-- prettier-ignore -->
    </p>
    <section>

Markdown

</section>
</div>
`;
		const options = {
			parser,
			plugins: [pluginMarkdownHTML],
			printWidth: 80,
			tabWidth: 4,
		};
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});

		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual([]);
		expect(warn.mock.calls).toStrictEqual([]);
	}
);

test.each([
	{
		input: 'foo <!-- prettier-ignore --><b   >bar</b> baz\n',
		name: 'b',
		position: '1:29',
	},
	{
		input: '<span></span><!-- prettier-ignore --><p   >foo</p>\n',
		name: 'p',
		position: '1:38',
	},
	{
		input: '# foo <!-- prettier-ignore --><b   >bar</b>\n',
		name: 'b',
		position: '1:31',
	},
	{
		input: '| foo <!-- prettier-ignore --><b   >bar</b> |\n| ----------------------------------------- |\n| baz                                       |\n',
		name: 'b',
		position: '1:31',
	},
	{
		input: '| foo                                       |\n| ----------------------------------------- |\n| bar <!-- prettier-ignore --><b   >baz</b> |\n',
		name: 'b',
		position: '3:31',
	},
])(
	'rejects an element whose opening tag alone an inline ignore comment protects',
	async ({ input, name, position }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). An ignore directive covers only part of this \`<${name}>\` element. Keep the whole element inside or outside the ignored source.`,
			],
		];

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(input);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(secondNotices).toStrictEqual(expectedNotices);
	}
);

test('keeps the general notice when an inline ignore comment also protects the closing tag', async () => {
	const input =
		'foo <!-- prettier-ignore --><b   >bar<!-- prettier-ignore --></b> baz\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedNotices = [
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:29). An ignore directive covers only part of this `<b>` element. Keep the whole element inside or outside the ignored source.',
		],
	];

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(input);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, options);

	expect(secondOutput).toBe(output);

	expect(notices).toStrictEqual(expectedNotices);
	expect(secondNotices).toStrictEqual(expectedNotices);
});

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
		expect(notices).toStrictEqual(actualNotices);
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
		const rejection = [
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). The formatted text wouldn’t read as a single Markdown paragraph with inline HTML. Check for a tag or Markdown block marker at the start of a line.',
			],
		];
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

		expect(notices).toStrictEqual(rejection);
		expect(secondNotices).toStrictEqual(blocks.length > 1 ? [] : rejection);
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
	const notices = (line: number) => [
		[
			`[prettier-plugin-markdown-html] Skipped HTML formatting (${line}:1). The formatted text wouldn’t read as a single Markdown paragraph with inline HTML. Check for a tag or Markdown block marker at the start of a line.`,
		],
	];

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input, options);

	expect(formatted).toBe(output);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(formatted, options);

	expect(secondOutput).toBe(formatted);

	expect(actualNotices).toStrictEqual(notices(2));
	expect(secondNotices).toStrictEqual(notices(3));
});

test.each<{
	input: string;
	notices: string[][];
	options?: Record<string, unknown>;
	output: string;
	parser: 'markdown' | 'remark';
	secondNotices: string[][];
}>(
	MARKDOWN_PARSER_NAMES.flatMap((parser) => {
		const notice = (position: string, message: string) => [
			`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). ${message}`,
		];
		const unclosedNotice = (position: string, name: string) =>
			notice(
				position,
				`Close \`<${name}>\` with \`</${name}>\` in the same Markdown region, or escape \`<\` as \`&lt;\` if the tag is meant as text.`
			);

		return [
			{
				input: 'Some text\n    <hr>\n    ---\n',
				notices: [],
				output: 'Some text <hr />\n\\---\n',
				parser,
				secondNotices: [],
			},
			{
				input: '- foo\n \t<pre>\n   a\n    b <x\n  </pre>\n\nafter\n',
				notices: [unclosedNotice('2:3', 'pre')],
				output: '- foo\n    <pre>\n   a\n    b <x\n  </pre>\n\nafter\n',
				parser,
				secondNotices: [unclosedNotice('2:5', 'pre')],
			},
			{
				input: "- [ ]  <div class='note'>Docs</div>\n",
				notices: [],
				output: '- [ ] <div class="note">Docs</div>\n',
				parser,
				secondNotices: [],
			},
			{
				input: 'foo <b   >x</b>\n===\n',
				notices: [],
				output: 'foo <b>x</b>\n===\n',
				parser,
				secondNotices: [],
			},
			{
				input: '  1.\tk  \n    <b>x</b>\n',
				notices: [],
				output: '1. k  \n   <b>x</b>\n',
				parser,
				secondNotices: [],
			},
			{
				input: '<script>a</scripts>b</script>\n',
				notices: [],
				output: '<script>\n  a</scripts>b\n</script>\n',
				parser,
				secondNotices: [],
			},
			{
				input: '>\n    l\n- <hr>\n',
				notices: [],
				output: '>\n\n    l\n\n- <hr />\n',
				parser,
				secondNotices: [],
			},
		];
	})
)(
	'keeps the Markdown around HTML reading as in the source with $parser in $input ($options)',
	async ({
		input,
		notices,
		options: rowOptions,
		output,
		parser,
		secondNotices,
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

		expect(actualNotices).toStrictEqual(notices);
		expect(nextNotices).toStrictEqual(secondNotices);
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
		position: '4:3',
	},
	{
		context: 'as the first block after a list item’s blank line',
		input: '- a\n\n  \t<!-- c --> after\n',
		position: '3:3',
	},
	{
		context: 'after a hard line break in a block quote',
		input: '> Text  \n> \t<!-- c --> after\n',
		position: '2:3',
	},
	{
		context: 'with a tab that starts partway through a tab stop',
		input: '- a\n\n   \t<!-- c --> after\n',
		position: '3:3',
	},
	{
		context: 'on a later line of a list item’s HTML',
		input: '- <!-- a -->\n  \t<!-- b --> after\n',
		position: '2:3',
	},
	{
		context: 'on a later line of a block quote’s HTML',
		input: '> <!-- a -->\n> \t<!-- b --> after\n',
		position: '2:3',
	},
])(
	'rejects a tab-indented HTML block that formatting would split, as with spaces covering the same columns, $context',
	async ({ input, position }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). After formatting, GitHub Flavored Markdown would no longer recognize this as an HTML block, and some of its content would be interpreted as Markdown.`,
			],
		];
		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		const { notices: secondNotices, output: secondOutput } =
			await formatWithNotices(output, options);

		expect(secondOutput).toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(secondNotices).toStrictEqual(expectedNotices);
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
					output: 'Before\n<meta\n  id="foo"\n  class="bar"\n/> After\n',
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
					context:
						'an attribute line starting with a raw text closing tag',
					input: "foo <img title='bar\n</pre> baz' alt='qux'>\n",
					output: 'foo <img\n  title="bar\n</pre> baz"\n  alt="qux"\n/>\n',
					overrides: { tabWidth: 2 },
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

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				context: 'at the document root',
				heading:
					'Read the guide <br> <source> here  \nSecond line\n===\n',
				position: '1:21',
				printWidth: 19,
			},
			{
				context: 'in a block quote inside a list item',
				heading:
					'- > Read the guide <br> <source> here  \n  > Second line\n  > ===\n',
				position: '1:25',
				printWidth: 23,
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'preserves a setext heading when its inline tag would start an HTML block $context with the `$parser` parser',
	async ({ heading, parser, position, printWidth }) => {
		const safeHeading = 'A heading  \n<br>  \nSecond line\n===\n';
		const input = `${heading}\n${safeHeading}`;
		const baseline = {
			parser,
			printWidth,
			proseWrap: 'always' as const,
			tabWidth: 2,
		};
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(
			`${heading}\n${safeHeading.replace('<br>', '<br />')}`,
			baseline
		);
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). Formatting would start an HTML block in this underlined heading.`,
			],
		];

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(warn.mock.calls).toStrictEqual(expectedNotices);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'formats inline HTML before consecutive hard breaks and a final setext underline with the `%s` parser',
	async (parser) => {
		const input =
			"> [Read the guide](/guide) <a href='docs'>docs</a>\\\n---\\\n===\n";
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(
			input.replace("href='docs'", 'href="docs"'),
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

		expect(notices).toStrictEqual([]);
		expect(warn.mock.calls).toStrictEqual([]);
	}
);

test.each([
	'[guide]: /guide\n[logo]: ./logo.png\n<img src="logo.png" alt="">\n===\n',
	'- [logo]: ./logo.png\n  <img src="logo.png" alt="">\n  ===\n',
])(
	'formats a setext heading with HTML after a link reference definition that plain Prettier keeps on its line in %j',
	async (input) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const output = input.replace('alt="">', 'alt="" />');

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

		expect(notices).toStrictEqual(expectedResult.notices);
		expect(secondNotices).toStrictEqual(expectedResult.notices);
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
	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (3:2). No opening `<div>` matches this `</div>` in the same Markdown region.',
		],
	]);
});

test('reads HTML on a lazy continuation line as text of the paragraph it continues', async () => {
	const input = '  1) bar\n    <p   >x</p>\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = '1. bar <p>x</p>\n';

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, options);

	expect(secondOutput).toBe(output);

	expect(notices).toStrictEqual([]);
	expect(secondNotices).toStrictEqual([]);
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

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, options);

	expect(secondOutput).toBe(output);

	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (2:5). Close `<span>` with `</span>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
	expect(secondNotices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (2:4). Close `<span>` with `</span>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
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

test('leaves Markdown embedded in MDX to plain Prettier when a later plugin supplies the Markdown parser', async () => {
	const input = '```md\n<div   >foo</div>\n```\n';
	const parserPlugin: Plugin = {
		parsers: { markdown: markdownParsers.markdown },
	};

	await expect(
		format(input, {
			parser: 'mdx',
			plugins: [pluginMarkdownHTML, parserPlugin],
		})
	).resolves.toBe(await format(input, { parser: 'mdx' }));
});

test('respects `prettier-ignore` comments inside HTML blocks', async () => {
	const input = `<div>
<!-- prettier-ignore -->
<span id = "foo" class = "bar">baz</span>
</div>
`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"<div>
		  <!-- prettier-ignore -->
		  <span id = "foo" class = "bar">baz</span>
		</div>
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first\n<li>second</br></li>\n</ul>\n',
				tag: 'li',
			},
			{
				input: '<div>\n<!-- prettier-ignore -->\n<p>first\n<p><img src="foo.png"></img></p>\n</div>\n',
				tag: 'p',
			},
			{
				input: '<dl>\n<!-- prettier-ignore -->\n<dt>first\n<dd><img src="foo.png"></img></dd>\n</dl>\n',
				tag: 'dt',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'rejects a block whose ignored `<$tag>` has an unclear end with the `$parser` parser',
	async ({ input: block, parser, tag }) => {
		const input = `${block}\nRead the guide.</br>Restart the editor.\n`;
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plainOutput = await format(input, baseline);
		const expectedOutput = plainOutput.replace(
			'guide.</br>Restart',
			'guide.<br />Restart'
		);
		const expectedNotices = [
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (3:1). The plugin can’t tell whether a closing-tag correction would affect this ignored \`<${tag}>\` element. Add an explicit \`</${tag}>\` to mark where the ignored source ends.`,
			],
		];

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(warn.mock.calls).toStrictEqual(expectedNotices);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				input: '<ul>\n<!-- prettier-ignore -->\n<li   >first</li>\n<li>second</br></li>\n</ul>\n',
				output: '<ul>\n    <!-- prettier-ignore -->\n    <li   >first</li>\n    <li>second<br /></li>\n</ul>\n',
				position: 'after an explicit closing tag',
			},
			{
				input: '<ul>\n<!-- prettier-ignore -->\n<li   >first\n<li   >second</li>\n</ul>\n',
				output: '<ul>\n    <!-- prettier-ignore -->\n    <li   >first\n    <li>second</li>\n</ul>\n',
				position:
					'after an implicit close with no competing correction',
			},
			{
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first\n<li>second</li>\n</ul></br>\n',
				output: '<ul>\n    <!-- prettier-ignore -->\n    <li>first\n    <li>second</li>\n</ul>\n<br />\n',
				position: 'after the end of the enclosing element',
			},
			{
				input: '<ul>\n<li>first\n<!-- prettier-ignore -->\n<li   >second\n<li>third</br></li>\n</ul>\n',
				output: '<ul>\n    <li>\n        first\n        <!-- prettier-ignore -->\n    </li>\n    <li>second</li>\n    <li>third<br /></li>\n</ul>\n',
				position:
					'after a comment at the end of an implicitly closed list item',
			},
			{
				input: '<div>\n<p>intro <!-- prettier-ignore -->\n<p   >first</br></p>\n</div>\n',
				output: '<div>\n    <p>\n        intro\n        <!-- prettier-ignore -->\n    </p>\n    <p>first<br /></p>\n</div>\n',
				position:
					'after a comment at the end of an implicitly closed paragraph',
			},
			{
				input: '<section>\n\nIntro.\n\n</section>\n<ul>\n<li>first\n<!-- prettier-ignore -->\n<li   >second\n<li>third</br></li>\n</ul>\n',
				output: '<section>\n\nIntro.\n\n</section>\n<ul>\n    <li>\n        first\n        <!-- prettier-ignore -->\n    </li>\n    <li>second</li>\n    <li>third<br /></li>\n</ul>\n',
				position: 'after a block begins by closing an earlier element',
			},
			{
				input: '> <section><div>\n>\n> Intro.\n>\n> </div></section>\n> <div>\n> <p>intro <!-- prettier-ignore -->\n> <p   >first</br></p>\n> </div>\n',
				output: '> <section>\n>     <div>\n>\n> Intro.\n>\n> </div>\n> </section>\n> <div>\n>     <p>\n>         intro\n>         <!-- prettier-ignore -->\n>     </p>\n>     <p>first<br /></p>\n> </div>\n',
				position: 'after closing two earlier elements in a block quote',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'formats HTML $position with the `$parser` parser',
	async ({ input, output: expectedOutput, parser }) => {
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual([]);
		expect(warn.mock.calls).toStrictEqual([]);
	}
);

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		[
			{
				context: 'inside an explicitly bounded target',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first</br></li>\n<li>second</li>\n</ul>\n',
				position: '3:10',
				tag: 'br',
			},
			{
				context:
					'inside an implicitly closed target before any other tag',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first</br>\n<li>second</li>\n</ul>\n',
				position: '3:10',
				tag: 'br',
			},
			{
				context:
					'before another correction candidate inside the same target',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first</br>and</br>\n<li>second</li>\n</ul>\n',
				position: '3:10',
				tag: 'br',
			},
			{
				context:
					'after a void opening tag inside an implicitly closed target',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first<img src="foo.png"></img>\n<li>second</li>\n</ul>\n',
				position: '3:29',
				tag: 'img',
			},
			{
				context: 'inside a descendant of an implicitly closed target',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first <b>bold</br></b>\n<li>second</li>\n</ul>\n',
				position: '3:18',
				tag: 'br',
			},
			{
				context:
					'inside an implicitly closed target nested in another target',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first\n<ul>\n<!-- prettier-ignore -->\n<li>inner</br>\n</ul>\n</ul>\n',
				position: '6:10',
				tag: 'br',
			},
			{
				context: 'inside an explicit target nested in an implicit one',
				input: '<ul>\n<!-- prettier-ignore -->\n<li>first\n<!-- prettier-ignore -->\n<span>second</br></span>\n<li>third</li>\n</ul>\n',
				position: '5:13',
				tag: 'br',
			},
			{
				context: 'in a block that ends at a closing delimiter',
				input: '<pre>\n<!-- prettier-ignore -->\n<li>first\n<li>second</br></li>\n</pre>\n',
				position: '4:11',
				tag: 'br',
			},
			{
				context:
					'after an ignore comment whose enclosing element opens in an earlier fragment',
				input: '<div>\n\n<section>intro</section>\n<!-- prettier-ignore -->\n<p>first\n<p>second</br>\n</div>\n',
				position: '6:10',
				tag: 'br',
			},
			{
				context:
					'after a comment at the end of an implicitly closed list item',
				input: '<ul>\n<li>first\n<!-- prettier-ignore -->\n<li   >second\n<li>third</br></li>\n</span>\n</ul>\n',
				position: '6:1',
				tag: 'span',
			},
		].map((row) => ({ ...row, parser }))
	)
)(
	'reports an unmatched closing tag $context with the `$parser` parser',
	async ({ input, parser, position, tag }) => {
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, baseline);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);

		expect(notices).toStrictEqual([
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting (${position}). No opening \`<${tag}>\` matches this \`</${tag}>\` in the same Markdown region.`,
			],
		]);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'reports a later misnested tag after ruling out an apparent ignore target with the `%s` parser',
	async (parser) => {
		const input = `<ul>
<li>first
<!-- prettier-ignore -->
<li   >second
<li>third</br></li>
<li><p><div></div></p></li>
</ul>
`;
		const baseline = { parser, printWidth: 80, tabWidth: 4 };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const expectedOutput = await format(input, baseline);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (6:19). Prettier can’t format this HTML:\n\nUnexpected closing tag "p". It may happen when the tag has already been closed by another tag. For more info see https://www.w3.org/TR/html5/syntax.html#closing-elements-that-have-implied-end-tags',
			],
		]);
	}
);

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

test.each([
	{
		behavior: 'respects `singleAttributePerLine`',
		settings: { singleAttributePerLine: true },
		wraps: true,
	},
	{
		behavior:
			'supports `htmlFragmentSingleAttributePerLine` to split attributes',
		settings: {
			htmlFragmentSingleAttributePerLine: true,
			singleAttributePerLine: false,
		},
		wraps: true,
	},
	{
		behavior:
			'supports `htmlFragmentSingleAttributePerLine` to keep attributes together',
		settings: {
			htmlFragmentSingleAttributePerLine: false,
			singleAttributePerLine: true,
		},
		wraps: false,
	},
])(
	'$behavior on inline opening tags that Prettier breaks because of the elements’ content',
	async ({ settings, wraps }) => {
		const input = `See <select class='foo' id='bar'><option>Pick</option></select> here.

See <ul class='foo' id='bar'><li>Item</li></ul> here.

See <span class='foo' id='bar'>label</span> here.
`;
		const options = {
			...settings,
			bracketSameLine: false,
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			printWidth: 80,
			tabWidth: 4,
		};
		const expectedOutput = wraps
			? `See <select
    class="foo"
    id="bar"
    ><option>Pick</option></select> here.

See <ul
    class="foo"
    id="bar"
    ><li>Item</li></ul> here.

See <span
    class="foo"
    id="bar"
    >label</span> here.
`
			: input.replaceAll("'", '"');

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual([]);
		expect(warn.mock.calls).toStrictEqual([]);
	}
);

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

test.each([
	{
		htmlWhitespaceSensitivity: 'css',
		markdownOptions: {},
		mode: 'default sensitivity',
	},
	{
		htmlWhitespaceSensitivity: 'ignore',
		markdownOptions: {
			htmlFragmentWhitespaceSensitivity: 'ignore',
			htmlWhitespaceSensitivity: 'strict',
		},
		mode: 'fragment `ignore` over `strict`',
	},
	{
		htmlWhitespaceSensitivity: 'strict',
		markdownOptions: {
			htmlFragmentWhitespaceSensitivity: 'strict',
			htmlWhitespaceSensitivity: 'ignore',
		},
		mode: 'fragment `strict` over `ignore`',
	},
	{
		htmlWhitespaceSensitivity: 'ignore',
		markdownOptions: { htmlWhitespaceSensitivity: 'ignore' },
		mode: 'inherited `ignore`',
	},
] as const)(
	'lays out inline opening tags with $mode',
	async ({ htmlWhitespaceSensitivity, markdownOptions }) => {
		const input = "See <a href='manual' target='_blank'>read</a> now.\n";
		const sharedOptions = {
			bracketSameLine: true,
			printWidth: 40,
			singleAttributePerLine: true,
			tabWidth: 4,
		};
		const options = {
			...sharedOptions,
			...markdownOptions,
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};
		const html = await format(input, {
			...sharedOptions,
			htmlWhitespaceSensitivity,
			parser: 'html',
		});
		const [openingTag] = /<a[^>]*>/.exec(html)!;

		const output = await format(input, options);

		expect(output).toBe(`See ${openingTag}read</a> now.\n`);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('recomputes inline tag layout when a compatible printer reuses a node with different options', async () => {
	const input =
		'foo <select   name="bar" id="pick"><option>baz</option></select> qux\n';
	const { plugin, preparedLeaves } = createPluginReusingOpeningTag(
		'markdown',
		'select'
	);
	const options = {
		parser: 'markdown' as const,
		plugins: [plugin, pluginMarkdownHTML],
		printWidth: 32,
		tabWidth: 4,
	};
	const secondOptions = { ...options, singleAttributePerLine: true };
	const fresh = createPluginReusingOpeningTag('markdown', 'select');
	const expectedOutput = await format(input, {
		...secondOptions,
		plugins: [fresh.plugin, pluginMarkdownHTML],
	});

	const first = await format(input, {
		...options,
		singleAttributePerLine: false,
	});
	const output = await format(input, secondOptions);

	expect(preparedLeaves).toHaveLength(2);
	expect(preparedLeaves[1]).toBe(preparedLeaves[0]);
	expect(first).not.toBe(expectedOutput);
	expect(output).toBe(expectedOutput);
	await expect(format(output, secondOptions)).resolves.toBe(output);
});

test.each(MARKDOWN_PARSER_NAMES)(
	'lets prose wrap before a reused tag in a task item with the `%s` parser',
	async (parser) => {
		const paragraph = 'Some long text here <div class="a">hi</div>\n';
		const task =
			'- [ ] Some long text here <div class="a" title="hello">hi</div>\n';
		const { plugin, preparedLeaves } = createPluginReusingOpeningTag(
			parser,
			'div'
		);
		const fresh = createPluginReusingOpeningTag(parser, 'div');
		const options = {
			parser,
			plugins: [plugin, pluginMarkdownHTML],
			printWidth: 35,
			proseWrap: 'always' as const,
			tabWidth: 4,
		};
		const expectedOutput = await format(task, {
			...options,
			plugins: [fresh.plugin, pluginMarkdownHTML],
		});

		await format(paragraph, { ...options, printWidth: 25 });
		const output = await format(task, options);

		expect(preparedLeaves).toHaveLength(2);
		expect(preparedLeaves[1]).toBe(preparedLeaves[0]);
		expect(expectedOutput).toBe(
			'- [ ] Some long text here\n      <div class="a" title="hello">hi</div>\n'
		);
		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each(MARKDOWN_PARSER_NAMES)(
	'preserves quoted blank lines when a reused HTML block is rejected with the `%s` parser',
	async (parser) => {
		const first = '> <pre>\n> foo\n>\n> bar</pre>\n';
		const input = first.replace('</pre>', '</pre></x>');
		const { plugin, preparedLeaves } = createPluginReusingOpeningTag(
			parser,
			'pre'
		);
		const fresh = createPluginReusingOpeningTag(parser, 'pre');
		const options = { parser, plugins: [plugin, pluginMarkdownHTML] };
		const expectedOutput = await format(input, {
			parser,
			plugins: [fresh.plugin],
		});
		const expectedNotices = [
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (4:12). No opening `<x>` matches this `</x>` in the same Markdown region.',
			],
		];

		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const accepted = await format(first, options);
		const acceptedNotices = [...warn.mock.calls];
		warn.mockClear();
		const output = await format(input, options);
		const notices = [...warn.mock.calls];
		warn.mockClear();

		expect(accepted).toBe(first);
		expect(acceptedNotices).toStrictEqual([]);
		expect(preparedLeaves).toHaveLength(2);
		expect(preparedLeaves[1]).toBe(preparedLeaves[0]);
		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);

		expect(notices).toStrictEqual(expectedNotices);
		expect(warn.mock.calls).toStrictEqual(expectedNotices);
	}
);

test('accounts for preceding prose and the container when wrapping an inline opening tag with whitespace sensitivity set to `ignore`', async () => {
	const input = "> See <a href='manual' target='_blank'>read</a> now.\n";
	const options = {
		bracketSameLine: true,
		htmlFragmentPrintWidth: 38,
		htmlWhitespaceSensitivity: 'ignore' as const,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 80,
		tabWidth: 4,
	};

	const output = await format(input, options);

	expect(output).toBe(
		'> See <a\n>     href="manual"\n>     target="_blank">read</a> now.\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		attribute: 'srcset',
		input: '<img srcset="thumb.png 1x, preview.png 2x, full.png 3x" alt="Preview" /> text.\n',
		output: '<img\n    srcset="thumb.png 1x, preview.png 2x, full.png 3x"\n    alt="Preview"\n/> text.\n',
	},
	{
		attribute: 'style',
		input: '<span style="color: red; background-color: blue; font-weight: bold" title="x">styled</span> text.\n',
		output: '<span\n    style="color: red; background-color: blue; font-weight: bold"\n    title="x">styled</span> text.\n',
	},
])(
	'uses the full continuation width for `$attribute` with whitespace sensitivity set to `ignore`',
	async ({ input, output: expectedOutput }) => {
		const before = 'The quick brown fox jumps over the lazy dog and then ';
		const options = {
			htmlWhitespaceSensitivity: 'ignore' as const,
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			printWidth: 80,
			tabWidth: 4,
		};

		const output = await format(before + input, options);

		expect(output).toBe(before + expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('rejoins a wrapped inline button’s closing bracket with CSS whitespace sensitivity', async () => {
	const input =
		'Click <button type="button" class="btn btn-primary" title="Save">Save changes</button> to continue.\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
		printWidth: 50,
		tabWidth: 4,
	};

	const output = await format(input, options);

	expect(output).toBe(
		'Click <button\n    type="button"\n    class="btn btn-primary"\n    title="Save">Save changes</button> to continue.\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{ output: '<button>Save changes now</button>', tag: 'button' },
	{ output: '<span\n    >Save changes now</span>', tag: 'span' },
])(
	'uses native CSS whitespace sensitivity for a bare `$tag` tag',
	async ({ output: expectedTag, tag }) => {
		const before = 'Some text before the long sentence ';
		const after = ' after text.\n';
		const input = `${before}<${tag}>Save changes now</${tag}>${after}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
			printWidth: 40,
			tabWidth: 4,
		};

		const output = await format(input, options);

		expect(output).toBe(before + expectedTag + after);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each(['parser', 'printer'] as const)(
	'reports a configured HTML %s failure during inline layout',
	async (hook) => {
		const input =
			'Read the examples and review the basics: <span   class="example" title="Open guide">guide</span> now.\n';
		const failingHTML =
			'<span class="example" title="Open guide">xxxxx</span>';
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
							options.printWidth === 64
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
							options.printWidth === 64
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
		const diagnostic =
			'(1:42). Prettier can’t format this HTML:\n\nCannot lay out the opening tag';

		const expectedOutput = await format(input, {
			...options,
			plugins: [plugin],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting ${diagnostic}`,
			],
		]);

		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		await expect(
			format(input, options)
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: [prettier-plugin-markdown-html] \`PRETTIER_DEBUG\` stopped formatting (1:42). Prettier can’t format this HTML:\n\nCannot lay out the opening tag]`
		);
	}
);

test.each(
	(['parser', 'printer'] as const).flatMap((hook) => [
		{
			column: 5,
			failingHTML: '<img src="foo.png" />x',
			hook,
			input: 'See <img  src="foo.png"> now.\n',
			occurrence: 1,
			stage: 'running the content check for an image',
		},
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
		const diagnostic = `(1:${column}). Prettier can’t format this HTML:\n\nCannot format this HTML fragment`;

		const expectedOutput = await format(input, {
			...options,
			plugins: [plugin],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([
			[
				`[prettier-plugin-markdown-html] Skipped HTML formatting ${diagnostic}`,
			],
		]);

		matchingCallCount = 0;
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		await expect(
			format(input, options)
		).rejects.toThrowErrorMatchingSnapshot();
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
	'reports a configured embedded parser failure during the content check for an image with `$attribute`',
	async ({ input, parser, parserName }) => {
		const error = new Error('Cannot format the embedded attribute');
		const plugin: Plugin = {
			parsers: {
				[parserName]: {
					...parser,
					parse(text, options) {
						if (
							options.printWidth === Number.POSITIVE_INFINITY &&
							options.htmlWhitespaceSensitivity === 'strict'
						) {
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
		expect(result.message).toBe(
			'[prettier-plugin-markdown-html] `PRETTIER_DEBUG` stopped formatting (1:5). Prettier can’t format this HTML:\n\nCannot format the embedded attribute'
		);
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

test('reports rejected regions with the file and the Markdown position', async () => {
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
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting in `foo/bar.md` (1:15). No opening `<p>` matches this `</p>` in the same Markdown region.',
		],
	]);
	expect(resultWithoutSource.output).toBe(resultWithSource.output);
	expect(resultWithoutSource.notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:15). No opening `<p>` matches this `</p>` in the same Markdown region.',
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
