import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import { format } from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import * as pluginMarkdownHTML from '../index.ts';
import layOutInlineHTML from './index.ts';

const OPTIONS = { printWidth: 30, tabWidth: 4 } as ParserOptions;

async function parseParagraph(source: string): Promise<{
	fragment: AST.Fragment;
	layout: AST.InlineLayout;
}> {
	const root = (await pluginMarkdown.parsers.markdown.parse(
		source,
		{} as ParserOptions
	)) as AST.Node;
	const paragraph = root.children![0]!;
	const node = paragraph.children!.find(
		(child) => child.type === 'html'
	) as AST.HTMLNode;

	return {
		fragment: createFragment(node.value, { node, parent: paragraph }),
		layout: { containerEdge: 0, containers: [], contentEdge: 0, paragraph },
	};
}

function createFragment(
	value: string,
	overrides: Partial<AST.Fragment> = {}
): AST.Fragment {
	const node: AST.HTMLNode = { type: 'html', value };

	return {
		blockType: 'paragraph',
		node,
		parent: { children: [node], type: 'paragraph' },
		...overrides,
	};
}

test('formats opening tags without their closing tags', async () => {
	const fragment = createFragment('<span   id = "foo">');
	const formattedNodes = new WeakSet<AST.Node>();

	await layOutInlineHTML([fragment], undefined, OPTIONS, formattedNodes);

	expect(fragment.node.value).toBe('<span id="foo">');
	expect(formattedNodes.has(fragment.node)).toBe(true);
});

test('formats void and closing tags', async () => {
	const voidFragment = createFragment('<img   src="foo.png">');
	const closingFragment = createFragment('</span   >');

	await layOutInlineHTML([voidFragment], undefined, OPTIONS, new WeakSet());
	await layOutInlineHTML(
		[closingFragment],
		undefined,
		OPTIONS,
		new WeakSet()
	);

	expect(voidFragment.node.value).toBe('<img src="foo.png" />');
	expect(closingFragment.node.value).toBe('</span>');
});

test.each([
	{ input: '<img   src="foo.png">', output: '<img src="foo.png" />' },
	{ input: '<x-foo   id="bar" />', output: '<x-foo id="bar" />' },
])('lays out $input without a content check', async ({ input, output }) => {
	const source = `See ${input} now.\n`;
	const { fragment, layout } = await parseParagraph(source);
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(output);
	expect(parse.mock.calls.map(([text]) => text)).toStrictEqual([
		input,
		`${output} x`,
	]);
});

test('reuses closing tags with the same case in each inline formatting call', async () => {
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});
	const values = ['</X-foo>', '</x-foo>', '</X-foo >', '</x-foo>'];
	const expected = ['</X-foo>', '</x-foo>', '</X-foo>', '</x-foo>'];
	const first = values.map((value) => createFragment(value));
	const second = values.map((value) => createFragment(value));

	await layOutInlineHTML(first, undefined, OPTIONS, new WeakSet());
	await layOutInlineHTML(
		second,
		undefined,
		{ ...OPTIONS, htmlFragmentWhitespaceSensitivity: 'strict' },
		new WeakSet()
	);

	expect(first.map(({ node }) => node.value)).toStrictEqual(expected);
	expect(second.map(({ node }) => node.value)).toStrictEqual(expected);
	expect(
		parse.mock.calls.map(([text, options]) => [
			text,
			options.htmlWhitespaceSensitivity,
		])
	).toStrictEqual([
		['<X-foo></X-foo>', 'css'],
		['<x-foo></x-foo>', 'css'],
		['<X-foo></X-foo>', 'strict'],
		['<x-foo></x-foo>', 'strict'],
	]);
});

test('keeps other HTML tokens unchanged', async () => {
	const fragment = createFragment('<!--   foo   -->');
	const formattedNodes = new WeakSet<AST.Node>();

	await layOutInlineHTML([fragment], undefined, OPTIONS, formattedNodes);

	expect(fragment.node.value).toBe('<!--   foo   -->');
	expect(formattedNodes.has(fragment.node)).toBe(false);
});

test('lays out opening tags at their position in the paragraph', async () => {
	const source = 'foo bar<span title="baz" data-qux="quux">corge</span>\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, printWidth: 40 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<span title="baz" data-qux="quux"\n    >'
	);
});

test('lays out final opening tags without content after them', async () => {
	const source = '<rt\ntitle="foo" data-bar="baz">\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, printWidth: 32 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<rt\n    title="foo"\n    data-bar="baz">'
	);
});

test('rejoins brackets whose lines would start block quotes', async () => {
	const source = 'foo bar<span title="baz" data-qux="quux">corge</span>\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, printWidth: 40, tabWidth: 2 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe('<span title="baz" data-qux="quux">');
});

test('keeps one-line forms where attribute lines would start HTML blocks', async () => {
	const source = 'foo bar <img srcset="<source 1x, baz.png 2x" alt="qux">\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, tabWidth: 1 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<img srcset="<source 1x, baz.png 2x" alt="qux" />'
	);
});

test('keeps the HTML formatter’s bracket placement when a tag in an attribute cannot interrupt the paragraph', async () => {
	const source = 'foo <img title="bar\n<meta baz" alt="qux">\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, tabWidth: 2 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<img\n  title="bar\n<meta baz"\n  alt="qux"\n/>'
	);
});

test('keeps the HTML formatter’s bracket placement after a non-breaking space in an attribute', async () => {
	const source = 'foo <img title="bar\n\u00A0<div baz" alt="qux">\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, tabWidth: 2 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<img\n  title="bar\n\u00A0<div baz"\n  alt="qux"\n/>'
	);
});

test.each([
	{
		input: 'foo bar baz <abbr  title="qux" lang="quux">corge</abbr> grault garply waldo\n',
		output: 'foo bar baz\n<abbr title="qux" lang="quux">corge</abbr>\ngrault garply waldo\n',
		place: 'at the document root',
	},
	{
		input: '> foo bar baz <abbr  title="qux">quux</abbr> corge grault garply\n',
		output: '> foo bar baz\n> <abbr title="qux">quux</abbr>\n> corge grault garply\n',
		place: 'in block quotes',
	},
	{
		input: '- foo\n  - bar baz qux <abbr  title="quux">corge</abbr> grault garply waldo\n',
		output: '- foo\n  - bar baz qux\n    <abbr title="quux">corge</abbr>\n    grault garply waldo\n',
		place: 'in nested lists',
	},
])(
	'formats wrapped paragraphs with inline HTML $place',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			printWidth: 30,
			proseWrap: 'always' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('measures the spaces inside a multiline code span before an opening tag', async () => {
	const options = {
		htmlWhitespaceSensitivity: 'strict' as const,
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 32,
		proseWrap: 'always' as const,
		tabWidth: 4,
	};
	const input = 'Run `git\n      status` <p>ready now</p>\n';

	const output = await format(input, options);

	expect(output).toBe('Run `git       status` <p\n    >ready now</p>\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test.each(['div', 'span'])(
	'keeps a literal list marker after a hard break when laying out a task item’s %s tag',
	async (tag) => {
		const options = {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			printWidth: 40,
			proseWrap: 'never' as const,
			tabWidth: 4,
		};
		const input = `- [ ] <${tag} title="A longer title for this link">\nread  \n  1.\n      </${tag}>\n`;
		const output = await format(input, options);

		expect(output).toBe(
			`- [ ] <${tag}\n          title="A longer title for this link"\n      > read  \n      1. </${tag}>\n`
		);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('lays out tags after lazy lines of equals signs that Prettier joins', async () => {
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 42,
		proseWrap: 'never' as const,
	};

	const output = await format(
		'> foo\n===\nbar <abbr  title="baz" lang="qux">quux</abbr>\n',
		options
	);

	expect(output).toBe(
		'> foo === bar <abbr title="baz" lang="qux">quux</abbr>\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		context: 'in block quotes',
		input: "> See <a href='https://prettier.io'>Prettier</a>\n--\n",
		output: '> See <a href="https://prettier.io">Prettier</a>\n> \\--\n',
	},
	{
		context: 'in list items',
		input: "- See <a href='https://prettier.io'>Prettier</a>\n--\n",
		output: '- See <a href="https://prettier.io">Prettier</a>\n  \\--\n',
	},
	{
		context: 'with trailing spaces',
		input: "> See <a href='https://prettier.io'>Prettier</a>\n--  \n",
		output: '> See <a href="https://prettier.io">Prettier</a>\n> \\--\n',
	},
	{
		context: 'with trailing tabs',
		input: "> See <a href='https://prettier.io'>Prettier</a>\n--\t\n",
		output: '> See <a href="https://prettier.io">Prettier</a>\n> \\--\n',
	},
])(
	'formats inline HTML before lazy lines of hyphens $context',
	async ({ input, output: expectedOutput }) => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(warn).not.toHaveBeenCalled();
	}
);

// After a hard line break, Prettier prints a lazy line of equals signs or
// hyphens as a setext underline. The next pass reads a heading, where Prettier
// drops a trailing hard line break made of spaces
test.each([
	{
		context: 'of spaces in block quotes',
		input: "> See <a href='https://prettier.io'>Prettier</a>  \n--\n",
		nextOutput: '> See <a href="https://prettier.io">Prettier</a>\n> --\n',
		output: '> See <a href="https://prettier.io">Prettier</a>  \n> --\n',
	},
	{
		context: 'of spaces after a quote attribution',
		input: "> See <a href='docs'>the guide</a>.  \n-- The editors  \n==\n",
		nextOutput:
			'> See <a href="docs">the guide</a>.  \n> -- The editors\n> ==\n',
		output: '> See <a href="docs">the guide</a>.  \n> -- The editors  \n> ==\n',
	},
	{
		context: 'of spaces before an underline indented four spaces',
		input: "> See <a href='docs'>docs</a>  \n    --\n",
		nextOutput: '> See <a href="docs">docs</a>\n> --\n',
		output: '> See <a href="docs">docs</a>  \n> --\n',
	},
	{
		context: 'of spaces before a tab-indented underline',
		input: "> See <a href='docs'>docs</a>  \n\t==\n",
		nextOutput: '> See <a href="docs">docs</a>\n> ==\n',
		output: '> See <a href="docs">docs</a>  \n> ==\n',
	},
	{
		context: 'of spaces in list items',
		input: "- See <a href='https://prettier.io'>Prettier</a>  \n==\n",
		nextOutput: '- See <a href="https://prettier.io">Prettier</a>\n  ==\n',
		output: '- See <a href="https://prettier.io">Prettier</a>  \n  ==\n',
	},
	{
		context: 'of backslashes in block quotes',
		input: "> See <a href='https://prettier.io'>Prettier</a>\\\n==\n",
		nextOutput:
			'> See <a href="https://prettier.io">Prettier</a>\\\n> ==\n',
		output: '> See <a href="https://prettier.io">Prettier</a>\\\n> ==\n',
	},
	{
		context: 'of backslashes in list items',
		input: "- See <a href='https://prettier.io'>Prettier</a>\\\n--\n",
		nextOutput:
			'- See <a href="https://prettier.io">Prettier</a>\\\n  --\n',
		output: '- See <a href="https://prettier.io">Prettier</a>\\\n  --\n',
	},
])(
	'formats inline HTML before lazy underlines after hard line breaks $context',
	async ({ input, nextOutput, output: expectedOutput }) => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(nextOutput);
		expect(warn).not.toHaveBeenCalled();
	}
);

test('keeps a block tag with the preceding word before a lazy underline', async () => {
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 40,
		proseWrap: 'always' as const,
	};

	const output = await format(
		"> Read the guide to learn how to wrap <div id='x'>x</div> in a section.  \n--\n",
		options
	);

	expect(output).toBe(
		'> Read the guide to learn how to\n> wrap <div id="x">x</div> in a\n> section.  \n> --\n'
	);
	await expect(format(output, options)).resolves.toBe(
		'> Read the guide to learn how to wrap <div id="x">x</div>\n> in a section.\n> --\n'
	);
});

test.each([
	{
		context: 'when a tag exceeds the available width',
		input: "> See <a href='https://prettier.io/docs/en/options.html' title='Prettier options reference page' class='external-link'>Prettier options</a>  \n--\n",
		options: {},
	},
	{
		context: 'when attributes need separate lines',
		input: "> See <a href='docs' title='Guide'>the guide</a>  \n--\n",
		options: { htmlFragmentSingleAttributePerLine: true },
	},
])(
	'rejects paragraphs that Prettier prints as headings $context',
	async ({ input, options }) => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});

		const output = await format(input, {
			...options,
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, { parser: 'markdown' }));
		expect(warn.mock.calls).toStrictEqual([
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (1:7). Wrapping this tag would change its layout when Prettier reads the paragraph as a heading on the next pass.',
			],
		]);
	}
);

test.each([
	{
		context: 'before tags on later lines',
		input: "> See <b   id='a'>x</b>  \n--\nGo to <a href='docs' title='The document' target='_self'>docs</a>.\n",
	},
	{
		context: 'before text on later lines',
		input: "> See <a href='https://prettier.io'>Prettier</a>  \n--\nmore text\n",
	},
	{
		context: 'before another such underline',
		input: "> A <b   id='a'>x</b>  \n==\nB <a href='docs'>docs</a>  \n--\n",
	},
])(
	'rejects paragraphs with lazy underlines after hard line breaks $context',
	async ({ input }) => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const options = { parser: 'markdown' };

		const output = await format(input, {
			...options,
			plugins: [pluginMarkdownHTML],
		});

		expect(output).toBe(await format(input, options));
		expect(warn.mock.calls).toStrictEqual([
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (1:3). The formatted text wouldn’t read as a single Markdown paragraph with inline HTML. Check for a tag or Markdown block marker at the start of a line.',
			],
		]);
	}
);

test.each([
	{
		input: "> See <a href='docs' title='Guide'>the guide</a>.  \n-- The editors\n",
		output: '> See <a\n>   href="docs"\n>   title="Guide">the guide</a>.  \n> -- The editors\n',
	},
	{
		input: "> See <a href='docs' title='The document' target='_self'>docs</a>  \n\\--\n",
		output: '> See <a\n>   href="docs"\n>   title="The document"\n>   target="_self">docs</a>  \n> \\--\n',
	},
	{
		input: "> See <a href='docs' title='The document' target='_self'>docs</a>  \n&#45;-\n",
		output: '> See <a\n>   href="docs"\n>   title="The document"\n>   target="_self">docs</a>  \n> &#45;-\n',
	},
])(
	'lays out tags when hyphens after a hard line break are part of the text in $input',
	async ({ input, output: expectedOutput }) => {
		const options = {
			htmlFragmentSingleAttributePerLine: true,
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('lays out tags before lazy lines of hyphens after hard line breaks in task items', async () => {
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		tabWidth: 4,
	};

	const output = await format(
		"- [ ] See <a href='https://prettier.io/docs/en/options.html' title='Prettier options reference page' class='external-link'>Prettier</a>  \n--\n",
		options
	);

	expect(output).toBe(
		'- [ ] See <a\n          href="https://prettier.io/docs/en/options.html"\n          title="Prettier options reference page"\n          class="external-link"\n          >Prettier</a>  \n      --\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('lays out tags after no-break spaces that end lines Prettier joins', async () => {
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 40,
		proseWrap: 'never' as const,
	};

	const output = await format(
		'foo \nbar <span title="baz qux" lang="qux">quux</span>\n',
		options
	);

	expect(output).toBe(
		'foo  bar <span\n  title="baz qux"\n  lang="qux">quux</span>\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('rejects paragraphs whose wrapping would open a math block on a later line', async () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});
	const input = 'foo <b   >bar</b> $$\n';
	const options = {
		parser: 'markdown',
		printWidth: 14,
		proseWrap: 'always' as const,
	};

	const output = await format(input, {
		...options,
		plugins: [pluginMarkdownHTML],
	});

	expect(output).toBe(await format(input, { ...options, plugins: [] }));
	expect(warn.mock.calls).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). The formatted text wouldn’t read as a single Markdown paragraph with inline HTML. Check for a tag or Markdown block marker at the start of a line.',
		],
	]);
});

test('keeps one-line forms where tag layouts would wrap math blocks onto later lines', async () => {
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 14,
		proseWrap: 'always' as const,
	};

	const output = await format(
		'> foo <abbr  title="bar" lang="baz">qux</abbr> corge $$\n',
		options
	);

	expect(output).toBe(
		'> foo\n> <abbr title="bar" lang="baz">qux</abbr>\n> corge $$\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('formats task list paragraphs whose indented later lines can’t open math blocks', async () => {
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 20,
		proseWrap: 'always' as const,
	};

	const output = await format('- [ ] foo <b   >bar</b> $$\n', options);

	expect(output).toBe('- [ ] foo <b>bar</b>\n      $$\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		context: 'in task list paragraphs',
		input: '- [ ] foo <b  :--- title="bar">baz</b>\n',
		output: '- [ ] foo <b :--- title="bar">baz</b>\n',
		tabWidth: 2,
	},
	{
		context: 'in paragraphs that can’t be measured on their own',
		input: '<span  :--- title="longer"> ![qux <i>quux</i>][r]</span>\n\n[r]: /x\n',
		output: '<span :--- title="longer"> ![qux <i>quux</i>][r]</span>\n\n[r]: /x\n',
		tabWidth: 4,
	},
])(
	'keeps one-line forms where indented tag lines would have the syntax of delimiter rows $context',
	async ({ input, output: expectedOutput, tabWidth }) => {
		const options = {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			printWidth: 20,
			tabWidth,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('lays out leading tags in paragraphs that can’t be measured on their own', async () => {
	const input =
		'<span  title="foo" data-bar="baz"> ![qux <i>quux</i>][corge]</span>\n\n[corge]: /grault\n';
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 30,
	};

	const output = await format(input, options);

	expect(output).toBe(
		'<span\n  title="foo"\n  data-bar="baz"> ![qux <i>quux</i>][corge]</span>\n\n[corge]: /grault\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		input: 'foo <span   title="bar">baz</span> qux\n',
		output: '<span title="bar">',
		type: 'sentence',
	},
	{
		input: 'foo bar<span   title="baz" data-qux="quux">corge</span>\n',
		output: '<span title="baz" data-qux="quux">',
		type: 'html',
	},
])(
	'formats inline tags when the first $type node has no position',
	async ({ input, output, type }) => {
		const options = {
			...OPTIONS,
			originalText: input,
			parser: 'markdown',
			proseWrap: 'preserve',
			tabWidth: 2,
		} satisfies ParserOptions;
		const parsed = await pluginMarkdown.parsers.markdown.parse(
			input,
			options
		);
		const root = (await pluginMarkdown.printers.mdast.preprocess!(
			parsed,
			options
		)) as AST.RootNode;
		const paragraph = root.children[0]!;
		const node = paragraph.children!.find((child) => child.type === type)!;
		const fragments = paragraph
			.children!.filter(
				(child): child is AST.HTMLNode => child.type === 'html'
			)
			.map((child) =>
				createFragment(child.value, { node: child, parent: paragraph })
			);
		const layout = {
			containerEdge: 0,
			containers: [],
			contentEdge: 0,
			paragraph,
		};

		delete node.position;

		await layOutInlineHTML(fragments, layout, options, new WeakSet());

		expect(fragments.map(({ node }) => node.value)).toStrictEqual([
			output,
			'</span>',
		]);
	}
);

test('lays out leading tags before hard line breaks without positions', async () => {
	const source = '<img\nsrc="foo.png"   alt="bar">\\\nbaz\n';
	const { fragment, layout } = await parseParagraph(source);
	delete layout.paragraph.children![1]!.position;

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<img\n    src="foo.png"\n    alt="bar"\n/>'
	);
});

test('keeps tags on one line without a paragraph layout', async () => {
	const fragment = createFragment(
		'<span title="foo" data-bar="baz" data-qux="quux">'
	);

	await layOutInlineHTML([fragment], undefined, OPTIONS, new WeakSet());

	expect(fragment.node.value).toBe(
		'<span title="foo" data-bar="baz" data-qux="quux">'
	);
});

test('keeps tags on one line in table cells', async () => {
	const fragment = createFragment(
		'<span   title="foo"   data-bar="baz" data-qux="quux">',
		{ blockType: 'tableCell' }
	);

	await layOutInlineHTML(
		[fragment],
		undefined,
		{ ...OPTIONS, singleAttributePerLine: true },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<span title="foo" data-bar="baz" data-qux="quux">'
	);
});

test('keeps inline tags as written when an enclosing pre spans HTML blocks', async () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});
	const input =
		'<div><pre>\n\n<span  title = "foo"> bar</span>\n\n</pre>\n</div>\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

	await expect(format(input, options)).resolves.toBe(input);
	expect(warn.mock.calls).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:6). Keep `<pre>` and `</pre>` together in one HTML block.',
		],
	]);
});
