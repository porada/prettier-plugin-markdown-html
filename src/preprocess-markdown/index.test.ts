import type { ParserOptions, Plugin } from 'prettier';
import type { AST } from '../types/index.ts';
import { format } from 'prettier';
import { parsers as babelParsers } from 'prettier/plugins/babel';
import * as pluginHTML from 'prettier/plugins/html';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import { assert, expect, onTestFinished, test, vi } from 'vite-plus/test';
import formatWithNotices from '../../tests/utilities/format-with-notices.ts';
import * as printedRegions from '../check-printed-regions/index.ts';
import * as printedFragments from '../check-printed-regions/printed-fragments/index.ts';
import * as pluginMarkdownHTML from '../index.ts';
import * as blockLayout from '../lay-out-html-blocks/index.ts';
import * as inlineLayout from '../lay-out-inline-html/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';
import preprocessMarkdown, { formattedHTMLNodesByRoot } from './index.ts';

const OPTIONS = {
	originalText: '',
	plugins: [],
	printWidth: 80,
	proseWrap: 'preserve',
	tabWidth: 4,
} as unknown as ParserOptions;

function createFailingHTMLPlugin(
	fail: () => never = () => {
		throw new Error('Failed to print');
	}
): Plugin {
	const { html: parser } = pluginHTML.parsers;
	const { html: printer } = pluginHTML.printers;

	return {
		parsers: { html: parser },
		printers: {
			html: {
				...printer,
				print(path, options, print, args) {
					if ((path.node as { name?: string }).name === 'x-bad') {
						fail();
					}

					return printer.print(path, options, print, args);
				},
			},
		},
	};
}

// Layout tests use partial trees that the Markdown printer can’t print.
async function layOutWithoutPrinting(root: AST.RootNode, options = OPTIONS) {
	const check = vi.spyOn(printedRegions, 'default').mockResolvedValue([]);

	try {
		return await preprocessMarkdown(root, options, vi.fn());
	} finally {
		check.mockRestore();
	}
}

function mockFirstRegionRoleChange() {
	const findChangedRoles = vi
		.spyOn(printedFragments, 'findChangedRoles')
		.mockImplementation((decisions) => [
			{
				region: decisions.allRegions[0]!,
				problem: {
					kind: 'unsafe-layout',
					position: { column: 1, line: 1, offset: 0 },
				},
			},
		]);
	onTestFinished(() => {
		findChangedRoles.mockRestore();
	});
}

function spyOnInlineLayout() {
	const layOutInlineHTML = vi.spyOn(inlineLayout, 'default');
	onTestFinished(() => {
		layOutInlineHTML.mockRestore();
	});
	return layOutInlineHTML;
}

test('returns documents without raw HTML unchanged', async () => {
	const paragraph: AST.Node = {
		children: [{ type: 'text', value: 'foo' }],
		type: 'paragraph',
	};
	const root: AST.RootNode = { children: [paragraph], type: 'root' };

	const print = vi.fn();
	const result = await preprocessMarkdown(root, OPTIONS, print);

	expect(print).not.toHaveBeenCalled();
	expect(result).toBe(root);
	expect(root.children).toStrictEqual([
		{ children: [{ type: 'text', value: 'foo' }], type: 'paragraph' },
	]);
});

test('forgets previously formatted nodes when a reused root has no HTML left', async () => {
	const root: AST.RootNode = {
		children: [{ type: 'html', value: '<p   >foo</p>' }],
		type: 'root',
	};
	await layOutWithoutPrinting(root);

	expect(formattedHTMLNodesByRoot.has(root)).toBe(true);

	root.children = [];
	await layOutWithoutPrinting(root);

	expect(formattedHTMLNodesByRoot.has(root)).toBe(false);
});

test('formats HTML blocks in nested containers without source positions', async () => {
	const root: AST.RootNode = {
		children: [
			{
				children: [
					{
						children: [
							{
								children: [
									{
										type: 'html',
										value: '<div   id="foo">bar</div>',
									},
								],
								type: 'blockquote',
							},
						],
						type: 'listItem',
					},
				],
				type: 'list',
			},
		],
		type: 'root',
	};

	await layOutWithoutPrinting(root);

	expect(
		root.children[0]!.children![0]!.children![0]!.children
	).toStrictEqual([{ type: 'html', value: '<div id="foo">bar</div>' }]);
});

test('formats HTML blocks in list items without source positions before other items', async () => {
	const root: AST.RootNode = {
		children: [
			{
				children: [
					{
						children: [
							{
								type: 'html',
								value: '<div   id="foo">bar</div>',
							},
						],
						type: 'listItem',
					},
					{
						children: [
							{
								type: 'html',
								value: '<div   id="baz">qux</div>',
							},
						],
						position: {
							end: { column: 28, line: 2, offset: 55 },
							start: { column: 1, line: 2, offset: 28 },
						},
						type: 'listItem',
					},
				],
				type: 'list',
			},
		],
		type: 'root',
	};

	await layOutWithoutPrinting(root);

	expect(
		root.children[0]!.children!.map(({ children }) => children)
	).toStrictEqual([
		[{ type: 'html', value: '<div id="foo">bar</div>' }],
		[{ type: 'html', value: '<div id="baz">qux</div>' }],
	]);
});

test('reports an extended rejection whose HTML nodes have no source positions', async () => {
	const root: AST.RootNode = {
		children: [
			{ type: 'html', value: '<div><!-- prettier-ignore -->' },
			{ type: 'html', value: '<p   class="foo">bar</p>' },
		],
		type: 'root',
	};
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	await layOutWithoutPrinting(root);

	expect(root.children.map(({ value }) => value)).toStrictEqual([
		'<div><!-- prettier-ignore -->',
		'<p   class="foo">bar</p>',
	]);
	expect(warn).toHaveBeenCalledTimes(1);
});

test('skips list items without children', async () => {
	const item: AST.Node = { type: 'listItem' };
	const root: AST.RootNode = {
		children: [
			{
				children: [
					item,
					{
						children: [
							{
								type: 'html',
								value: '<div   id="foo">bar</div>',
							},
						],
						type: 'listItem',
					},
				],
				type: 'list',
			},
		],
		type: 'root',
	};

	await layOutWithoutPrinting(root);

	expect(item).toStrictEqual({ type: 'listItem' });
	expect(root.children[0]!.children![1]!.children).toStrictEqual([
		{ type: 'html', value: '<div id="foo">bar</div>' },
	]);
});

test('measures ordered list markers without a start number from 1', async () => {
	const html: AST.HTMLNode = {
		type: 'html',
		value: '<div   id="foo">bar</div>',
	};
	const list = {
		children: [{ children: [html], type: 'listItem' }],
		ordered: true,
		type: 'list',
	};
	const root: AST.RootNode = { children: [list], type: 'root' };

	await layOutWithoutPrinting(root, { ...OPTIONS, printWidth: 26 });

	expect(html.value).toBe('<div id="foo">bar</div>');
});

test.each([
	{ output: '1. <div id="foo">bar</div>\n', tabWidth: 3 },
	{ output: '1.  <div id="foo">\n        bar\n    </div>\n', tabWidth: 4 },
	{ output: '1. <div id="foo">bar</div>\n', tabWidth: 8 },
])(
	'measures aligned ordered list markers at $tabWidth-column tab stops',
	async ({ output: expectedOutput, tabWidth }) => {
		const options = {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
			printWidth: 26,
			tabWidth,
		};

		const output = await format('1.  <div id="foo">bar</div>\n', options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('measures the repeated numbers of ordered lists that start at 0', async () => {
	const input =
		'0. foo\n1. bar\n1. baz\n1. qux\n1. quux\n1. corge\n1. grault\n1. garply\n1. waldo\n1. fred\n1. <div   id="plugh">xyzzy</div>\n';
	const expectedOutput =
		'0. foo\n1. bar\n1. baz\n1. qux\n1. quux\n1. corge\n1. grault\n1. garply\n1. waldo\n1. fred\n1. <div id="plugh">xyzzy</div>\n';
	const options = {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
		printWidth: 30,
		tabWidth: 4,
	};

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test('indents HTML after a rejected paragraph by the list marker’s width', async () => {
	const input =
		'9. foo\n10. [ ] Copyright <year> bar\n    baz\n\n    <div   id="qux">quux</div>\n';

	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	const output = await format(input, options);
	const notices = [...warn.mock.calls];

	expect(output).toBe(
		'9. foo\n10. [ ] Copyright <year> bar\n    baz\n\n    <div id="qux">quux</div>\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test('keeps HTML in footnote definitions literal', async () => {
	const html: AST.HTMLNode = {
		type: 'html',
		value: '<div title = "foo">bar</div>',
	};
	const root: AST.RootNode = {
		children: [
			{ type: 'html', value: '<p   id="baz">qux</p>' },
			{ children: [html], type: 'footnoteDefinition' },
		],
		type: 'root',
	};

	await layOutWithoutPrinting(root);

	expect(root.children[0]).toStrictEqual({
		type: 'html',
		value: '<p id="baz">qux</p>',
	});
	expect(html.value).toBe('<div title = "foo">bar</div>');
});

test('formats inline HTML outside paragraphs, headings, and table cells', async () => {
	const root: AST.RootNode = {
		children: [
			{
				children: [
					{ type: 'html', value: '<b   id="foo">' },
					{ type: 'text', value: 'bar' },
					{ type: 'html', value: '</b>' },
				],
				type: 'baz',
			},
		],
		type: 'root',
	};

	await layOutWithoutPrinting(root);

	expect(root.children[0]!.children).toStrictEqual([
		{ type: 'html', value: '<b id="foo">' },
		{ type: 'text', value: 'bar' },
		{ type: 'html', value: '</b>' },
	]);
});

test('keeps HTML after ignore comments unchanged', async () => {
	const root: AST.RootNode = {
		children: [
			{ type: 'html', value: '<!-- prettier-ignore -->' },
			{ type: 'html', value: '<div   id="foo">bar</div>' },
			{ type: 'html', value: '<!-- prettier-ignore-start -->' },
			{ type: 'html', value: '<div   id="baz">qux</div>' },
			{ type: 'html', value: '<!-- prettier-ignore-end -->' },
			{ type: 'html', value: '<div   id="quux">corge</div>' },
		],
		type: 'root',
	};

	await layOutWithoutPrinting(root);

	expect(root.children.map(({ value }) => value)).toStrictEqual([
		'<!-- prettier-ignore -->',
		'<div   id="foo">bar</div>',
		'<!-- prettier-ignore-start -->',
		'<div   id="baz">qux</div>',
		'<!-- prettier-ignore-end -->',
		'<div id="quux">corge</div>',
	]);
});

test('passes on failures that no region explains', async () => {
	const input = '<div   >foo</div>\n';
	const root = (await markdownParsers.markdown.parse(input, {
		originalText: input,
	} as unknown as ParserOptions)) as AST.RootNode;
	const error = new Error('Foo');

	await expect(
		preprocessMarkdown(
			root,
			{ ...OPTIONS, originalText: input },
			vi.fn().mockRejectedValue(error)
		)
	).rejects.toBe(error);
});

test('restores the document when a repeated role check leaves no region to reject', async () => {
	mockFirstRegionRoleChange();
	const input = '<div   >foo</div>\n\n<p   >bar</p>\n';
	const root = (await markdownParsers.markdown.parse(input, {
		originalText: input,
	} as unknown as ParserOptions)) as AST.RootNode;
	const trialValues = new Set<AST.Node['value']>();
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	await preprocessMarkdown(
		root,
		{ ...OPTIONS, originalText: input },
		async ({ children }) => {
			const block = children[0]!;
			trialValues.add(block.value);
			block.value = '<div>baz</div>';
			await Promise.resolve();
			return input;
		}
	);

	expect(trialValues).toStrictEqual(
		new Set(['<div>foo</div>', '<div   >foo</div>'])
	);
	expect(root.children.map(({ value }) => value)).toStrictEqual([
		'<div   >foo</div>',
		'<p   >bar</p>',
	]);
	expect(warn).toHaveBeenCalledTimes(2);
});

test('rejects remaining regions when a failed role check names only rejected ones', async () => {
	mockFirstRegionRoleChange();
	const findChangedBlocks = vi
		.spyOn(printedFragments, 'findChangedBlocks')
		.mockReturnValue([]);
	onTestFinished(() => {
		findChangedBlocks.mockRestore();
	});
	const input = '<div   >foo</div>\n\n<p   >bar</p>\n';
	const root = (await markdownParsers.markdown.parse(input, {
		originalText: input,
	} as unknown as ParserOptions)) as AST.RootNode;
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	await preprocessMarkdown(
		root,
		{ ...OPTIONS, originalText: input },
		async () => {
			await Promise.resolve();
			return input;
		}
	);

	expect(root.children.map(({ value }) => value)).toStrictEqual([
		'<div   >foo</div>',
		'<p   >bar</p>',
	]);
	expect(warn).toHaveBeenCalledTimes(2);
});

test.each([
	{
		detail: 'an error with a location',
		error: Object.assign(new Error('foo\nbar'), {
			loc: { start: { column: 5, line: 1 } },
		}),
	},
	{ detail: 'a string', error: 'foo\nbar' },
])(
	'rejects the whole container when an unknown layout failure throws $detail',
	async ({ error }) => {
		spyOnInlineLayout().mockRejectedValue(error);
		const input = 'foo <b   >bar</b>\n\n<div   >baz</div>\n';
		const root = (await markdownParsers.markdown.parse(input, {
			originalText: input,
		} as unknown as ParserOptions)) as AST.RootNode;
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});

		await layOutWithoutPrinting(root, { ...OPTIONS, originalText: input });

		expect(root.children[0]!.children![1]!.value).toBe('<b   >');
		expect(root.children[1]!.value).toBe('<div   >baz</div>');
		expect(warn).toHaveBeenCalledTimes(2);
	}
);

test('retries independent block failures together and formats the remaining HTML', async () => {
	// Both blocks in the first region fail. Only the first gets a notice.
	const input =
		"<!-- Comment 1 --> <b  >foo\n\n<!-- Comment 2 --> bar</b>\n\n<!-- Comment 3 --> <i  >baz</i>\n\n<div class='qux'>quux</div>\n";
	const layout = vi.spyOn(blockLayout, 'default');
	onTestFinished(() => {
		layout.mockRestore();
	});

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	});

	expect(layout).toHaveBeenCalledTimes(2);
	expect(output).toBe(input.replace("'qux'", '"qux"'));
	expect(notices).toStrictEqual([
		[expect.stringContaining('(1:1)')],
		[expect.stringContaining('(5:1)')],
	]);
});

test('reports the enclosing block’s own failure in debug mode', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input =
		'<div>\n\n<!-- Comment 1 --> <b  >foo</b>\n\n<!-- Comment 2 --> bar</div>\n';

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).rejects.toMatchObject({
		cause: { loc: { start: { column: 1, line: 5 } } },
		loc: { start: { column: 1, line: 5 } },
	});
});

test('keeps an inline layout error when a later style fails to format', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input =
		"See the <span title='foo\nbar'>guide</span>.\n\nThen <span style='color: {'>continue</span>.\n";

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).rejects.toMatchObject({
		cause: { message: expect.stringContaining('Unsafe Markdown layout') },
		loc: { start: { column: 9, line: 1 } },
	});
});

test('rejects only the block that would split when its node has no source positions', async () => {
	const input =
		'<pre>foo</pre><!-- prettier-ignore-attribute --><p   class = "bar">baz</p>';
	const root: AST.RootNode = {
		children: [
			{ type: 'html', value: input },
			{ type: 'html', value: '<div   >qux</div>' },
		],
		type: 'root',
	};
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	await layOutWithoutPrinting(root);

	expect(root.children.map(({ value }) => value)).toStrictEqual([
		input,
		'<div>qux</div>',
	]);
	expect(warn).toHaveBeenCalledTimes(1);
});

test('reports a layout violation with no identified HTML node', async () => {
	spyOnInlineLayout().mockImplementation(async () => {
		await Promise.resolve();
		reportUnsafeLayout();
	});
	const input = 'foo <b   >bar</b>\n';
	const root = (await markdownParsers.markdown.parse(input, {
		originalText: input,
	} as unknown as ParserOptions)) as AST.RootNode;
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	await layOutWithoutPrinting(root, { ...OPTIONS, originalText: input });

	expect(root.children[0]!.children![1]!.value).toBe('<b   >');
	expect(warn).toHaveBeenCalledTimes(1);
});

test.each([
	{ failure: '<div><x-bad>qux</x-bad></div>', kind: 'block' },
	{ failure: 'See <x-bad>qux</x-bad>.', kind: 'inline' },
])(
	'restores a list item and its nested containers when $kind formatting fails',
	async ({ failure }) => {
		const input = `<p   >foo</p>\n\n- See <b   >bar</b>.\n\n  <div   >baz</div>\n\n  ${failure}\n\n  > <p   >quux</p>\n\n- <p   >corge</p>\n`;
		const fail = vi.fn(() => {
			throw new Error('Failed to print');
		});
		const plugin = createFailingHTMLPlugin(fail);
		const baseline = {
			parser: 'markdown',
			plugins: [plugin],
			printWidth: 80,
			tabWidth: 4,
		};
		const options = {
			...baseline,
			plugins: [plugin, pluginMarkdownHTML],
		};
		const plain = await format(input, baseline);
		const expectedOutput = plain
			.replace('<p   >foo</p>', '<p>foo</p>')
			.replace('<p   >corge</p>', '<p>corge</p>');
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});

		const output = await format(input, options);
		const failures = [...fail.mock.calls];
		const notices = [...warn.mock.calls];
		fail.mockClear();

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(failures).toHaveLength(1);
		expect(notices).toHaveLength(4);
		expect(fail).toHaveBeenCalledTimes(1);
	}
);

test('passes through a Markdown fence error after a formatter failure', async () => {
	const input = '<style>a { color: </style>\n\n```js\nconst foo = 1;\n```\n';
	const error = new Error('Cannot format the Markdown fence');
	const plugin: Plugin = {
		parsers: {
			babel: {
				...babelParsers.babel,
				parse() {
					throw error;
				},
			},
		},
	};
	const baseline = {
		parser: 'markdown',
		plugins: [plugin],
		printWidth: 80,
		tabWidth: 4,
	};
	const options = { ...baseline, plugins: [plugin, pluginMarkdownHTML] };
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	await expect(format(input, baseline)).rejects.toBe(error);
	await expect(format(input, options)).rejects.toBe(error);
});

test('keeps formatting in a sibling container after a formatter failure', async () => {
	const plugin = createFailingHTMLPlugin();
	const input =
		'> <p><img src="foo.png" alt="foo"><span>bar</span></p>\n\nfoo\n\n> <div><x-bad>baz</x-bad><br></div>\n';
	const baseline = {
		parser: 'markdown',
		plugins: [plugin],
		printWidth: 80,
		tabWidth: 4,
	};
	const options = { ...baseline, plugins: [plugin, pluginMarkdownHTML] };
	const plain = await format(input, baseline);
	const expectedOutput = plain.replace(
		'<img src="foo.png" alt="foo">',
		'<img src="foo.png" alt="foo" />'
	);
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(warn).toHaveBeenCalledTimes(2);
});

test('formats inline HTML beside a block that fails its input acceptance check', async () => {
	const input = 'See <b   >foo</b>.\n\n<p>\n\n<div>bar</div>\n\n</p>\n';
	const plain = await format(input, { parser: 'markdown' });
	const expectedOutput = plain.replace('<b   >foo</b>', '<b>foo</b>');

	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(formatWithNotices(output, options)).resolves.toStrictEqual({
		notices,
		output,
	});
	expect(notices).toHaveLength(1);
});

test('rejects the regions of a container whose HTML fails to format only together', async () => {
	const { html: parser } = pluginHTML.parsers;
	const plugin: Plugin = {
		parsers: {
			html: {
				...parser,
				parse(text, options) {
					// The markers stand for the Markdown between a container’s
					// blocks, so only their formatting together fails.
					if (text.includes('data-prettier-markdown-html')) {
						throw new Error('Foo');
					}

					return parser.parse(text, options);
				},
			},
		},
	};

	const { notices, output } = await formatWithNotices(
		'<div   >bar</div>\n\n> <div   >\n>\n> baz\n>\n> </div>\n',
		{ parser: 'markdown', plugins: [plugin, pluginMarkdownHTML] }
	);

	expect(output).toBe(
		'<div   >bar</div>\n\n> <div   >\n>\n> baz\n>\n> </div>\n'
	);
	expect(notices).toHaveLength(2);
});

test('removes properties that a failed layout added before trying again', async () => {
	const layOutInlineHTML = spyOnInlineLayout().mockImplementation(
		async (fragments) => {
			for (const { node } of fragments) {
				Object.assign(node, { foo: true });
			}

			await Promise.resolve();

			throw Object.assign(new Error('Bar'), {
				loc: { start: { column: 5, line: 1 } },
			});
		}
	);
	const input = 'foo <b   >bar</b>\n';
	const root = (await markdownParsers.markdown.parse(input, {
		originalText: input,
	} as unknown as ParserOptions)) as AST.RootNode;

	await layOutWithoutPrinting(root, { ...OPTIONS, originalText: input });

	expect(layOutInlineHTML).toHaveBeenCalledTimes(1);
	expect(
		root.children[0]!.children!.filter((node) => 'foo' in node)
	).toStrictEqual([]);
});

test('reports the enclosing region when embedded code fails to format in debug mode', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	const input =
		'<details>\n\n<div><style>a { color: </style></div>\n\n</details>\n';
	const options = { parser: 'markdown', plugins: [pluginMarkdownHTML] };
	let result: unknown;

	try {
		await format(input, options);
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(result, Error);

	expect(result.cause).toBeInstanceOf(SyntaxError);
	expect(result).toHaveProperty('loc.start', { column: 1, line: 1 });
});

test('restores nested HTML regions after their container’s formatter fails', async () => {
	const input =
		'<details><x-bad></x-bad>\n\n<div   >foo</div>\n\n</details>\n\n> <p   >bar</p>\n';
	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [createFailingHTMLPlugin(), pluginMarkdownHTML],
	});

	expect(output).toBe(expectedOutput);
	expect(notices).toHaveLength(2);
});

test('restores a rejected region alongside a region that failed acceptance', async () => {
	const input = '<div   ><x-bad>foo</x-bad>\n\nbar\n\n</div>\n\n</div>\n';

	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [createFailingHTMLPlugin(), pluginMarkdownHTML],
	});

	expect(output).toBe(input);
	expect(notices).toHaveLength(2);
});

test('formats the HTML outside a container whose layout fails', async () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	const options = {
		...OPTIONS,
		parser: 'markdown',
		plugins: [pluginMarkdownHTML],
	};

	const output = await format(
		'<span   >foo</span>\n\n- bar\n  <!-- Comment --><div>baz</div>\n  **qux**\n- quux\n\n- corge\n',
		options
	);
	const notices = [...warn.mock.calls];

	expect(output).toBe(
		'<span>foo</span>\n\n- bar\n  <!-- Comment --><div>baz</div>\n    **qux**\n- quux\n\n- corge\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test('returns a document with more paragraphs than one `push` call accepts', async () => {
	const root: AST.RootNode = {
		children: Array.from({ length: 130_000 }, () => ({
			children: [],
			type: 'paragraph',
		})),
		type: 'root',
	};

	const result = await preprocessMarkdown(root, OPTIONS, vi.fn());

	expect(result).toBe(root);
});
