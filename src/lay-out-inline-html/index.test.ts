import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import { format } from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import * as pluginMarkdownHTML from '../index.ts';
import { getLayoutNode } from '../report-error/index.ts';
import layOutInlineHTML from './index.ts';

const OPTIONS = {
	plugins: [],
	printWidth: 30,
	tabWidth: 4,
} as unknown as ParserOptions;

async function parseParagraph(source: string): Promise<{
	fragment: AST.Fragment;
	layout: AST.InlineLayout;
}> {
	const root = (await pluginMarkdown.parsers.markdown.parse(
		source,
		{} as unknown as ParserOptions
	)) as AST.RootNode;
	const paragraph = root.children[0]!;
	const node = paragraph.children!.find(
		(child) => child.type === 'html'
	) as AST.HTMLNode;

	return {
		fragment: createFragment(node.value, { node }),
		layout: { container: root, paragraph, snapshots: new Map() },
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

test('reuses closing tags with the same case in each inline formatting call', async () => {
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});
	const values = ['</X-foo>', '</x-foo>', '</X-foo >', '</x-foo>'];
	const expectedResult = ['</X-foo>', '</x-foo>', '</X-foo>', '</x-foo>'];
	const first = values.map((value) => createFragment(value));
	const second = values.map((value) => createFragment(value));

	await layOutInlineHTML(first, undefined, OPTIONS, new WeakSet());
	await layOutInlineHTML(
		second,
		undefined,
		{ ...OPTIONS, htmlFragmentWhitespaceSensitivity: 'strict' },
		new WeakSet()
	);

	expect(first.map(({ node }) => node.value)).toStrictEqual(expectedResult);
	expect(second.map(({ node }) => node.value)).toStrictEqual(expectedResult);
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

test.each(['div', 'span'])(
	'keeps a literal list marker after a hard break in a task item’s `%s` tag',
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
			`- [ ] <${tag} title="A longer title for this link"> read  \n      1. </${tag}>\n`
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

test.each([
	{
		context: 'after a hard break made of spaces in a block quote',
		input: "> See <a href='docs'>guide</a>  \n--\n",
	},
	{
		context: 'after a hard break made of spaces in a list item',
		input: "- See <a href='docs'>guide</a>  \n==\n",
	},
	{
		context: 'after a hard break made of a backslash',
		input: "> See <a href='docs'>guide</a>\\\n==\n",
	},
	{
		context: 'with a tab-indented underline',
		input: "> See <a href='docs'>guide</a>  \n\t==\n",
	},
	{
		context: 'with one attribute per line enabled',
		input: "> See <a href='docs' title='Guide'>guide</a>  \n--\n",
		overrides: { htmlFragmentSingleAttributePerLine: true },
	},
])(
	'rejects a paragraph whose trial prints a setext heading $context',
	async ({ input, overrides }) => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		const baseline = { ...overrides, parser: 'markdown' };
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };
		const plain = await format(input, baseline);
		const nextPlain = await format(plain, baseline);

		const output = await format(input, options);
		const firstNotices = [...warn.mock.calls];
		warn.mockClear();

		expect(output).toBe(plain);
		await expect(format(output, options)).resolves.toBe(nextPlain);
		expect(firstNotices).toHaveLength(1);
		expect(warn).not.toHaveBeenCalled();
	}
);

test.each([
	{
		context: 'before tags on later lines',
		input: "> See <b   id='foo'>bar</b>  \n--\nGo to <a href='docs' title='The document' target='_self'>docs</a>.\n",
	},
	{
		context: 'before text on later lines',
		input: "> See <a href='https://prettier.io'>Prettier</a>  \n--\nmore text\n",
	},
	{
		context: 'before another such underline',
		input: "> See <b   id='foo'>bar</b>  \n==\nVisit <a href='docs'>docs</a>  \n--\n",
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

		// Plain Prettier’s second pass differs, so check only the first.
		expect(output).toBe(await format(input, options));
		expect(warn).toHaveBeenCalledTimes(1);
	}
);

test.each([
	{
		detail: 'before other text',
		input: "> See <a href='docs' title='Guide'>the guide</a>.  \n-- The editors\n",
		output: '> See <a href="docs" title="Guide">the guide</a>.  \n> -- The editors\n',
	},
	{
		detail: 'after a backslash',
		input: "> See <a href='docs' title='The document' target='_self'>docs</a>  \n\\--\n",
		output: '> See <a href="docs" title="The document" target="_self">docs</a>  \n> \\--\n',
	},
	{
		detail: 'in a character reference',
		input: "> See <a href='docs' title='The document' target='_self'>docs</a>  \n&#45;-\n",
		output: '> See <a href="docs" title="The document" target="_self">docs</a>  \n> &#45;-\n',
	},
])(
	'lays out tags when hyphens after a hard break are text $detail',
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
		'- [ ] See <a href="https://prettier.io/docs/en/options.html" title="Prettier options reference page" class="external-link">Prettier</a>  \n      --\n'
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
		'foo\u00A0\nbar <span title="baz qux" lang="qux">quux</span>\n',
		options
	);

	expect(output).toBe(
		'foo\u00A0 bar <span title="baz qux" lang="qux">quux</span>\n'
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

	// Plain Prettier’s second pass differs, so check only the first.
	expect(output).toBe(await format(input, { ...options, plugins: [] }));
	expect(warn).toHaveBeenCalledTimes(1);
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
		input: '<span  :--- title="longer"> ![qux <i>quux</i>][corge]</span>\n\n[corge]: /grault\n',
		output: '<span :--- title="longer"> ![qux <i>quux</i>][corge]</span>\n\n[corge]: /grault\n',
		tabWidth: 4,
	},
])(
	'keeps one-line tags where indented lines would read as delimiter rows $context',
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

test('keeps a leading tag with a reference image', async () => {
	const input =
		'<span  title="foo" data-bar="baz"> ![qux <i>quux</i>][corge]</span>\n\n[corge]: /grault\n';
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 30,
	};

	const output = await format(input, options);

	expect(output).toBe(
		'<span title="foo" data-bar="baz"> ![qux <i>quux</i>][corge]</span>\n\n[corge]: /grault\n'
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
	'formats inline tags when the first `$type` node has no position',
	async ({ input, output, type }) => {
		const options = {
			...OPTIONS,
			originalText: input,
			parser: 'markdown',
			proseWrap: 'preserve',
			tabWidth: 2,
		} satisfies ParserOptions;
		const parsed = (await pluginMarkdown.parsers.markdown.parse(
			input,
			options
		)) as AST.Node;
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
			.map((child) => createFragment(child.value, { node: child }));
		const layout = {
			container: root,
			paragraph,
			snapshots: new Map<AST.Node, AST.Node>(),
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

	expect(fragment.node.value).toBe('<img src="foo.png" alt="bar" />');
});

test('prints a standalone void tag across lines', async () => {
	const source = '<img src="foo.png"\nalt="bar">\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source, printWidth: 80 },
		new WeakSet()
	);

	expect(fragment.node.value).toBe(
		'<img\n    src="foo.png"\n    alt="bar"\n/>'
	);
});

test('splits a single-attribute void tag wider than the print width', async () => {
	const source = '<img\nsrc="foo/bar/baz/qux.png">\n';
	const { fragment, layout } = await parseParagraph(source);

	await layOutInlineHTML(
		[fragment],
		layout,
		{ ...OPTIONS, originalText: source },
		new WeakSet()
	);

	expect(fragment.node.value).toBe('<img\n    src="foo/bar/baz/qux.png"\n/>');
});

test.each([
	{
		context:
			'a standalone void tag with one attribute when the whole tag fits on one line',
		source: '<img\nsrc="foo.png">\n',
	},
	{
		context:
			'a standalone opening tag for an element that can have content',
		source: '<span title="foo"\nclass="bar">\n',
	},
	{
		context: 'a leading void tag before a hard line break marked by spaces',
		source: '<img src="foo.png"\nalt="bar">  \nbaz\n',
	},
])('rejects $context', async ({ source }) => {
	const { fragment, layout } = await parseParagraph(source);
	let result: unknown;

	try {
		await layOutInlineHTML(
			[fragment],
			layout,
			{ ...OPTIONS, originalText: source, printWidth: 80 },
			new WeakSet()
		);
	} catch (error: unknown) {
		result = error;
	}

	expect(getLayoutNode(result)).toBe(fragment.node);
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
	expect(warn).toHaveBeenCalledTimes(1);
});
