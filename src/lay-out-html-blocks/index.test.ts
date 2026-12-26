import type { Options, ParserOptions, Plugin } from 'prettier';
import type { AST } from '../types/index.ts';
import { format } from 'prettier';
import { printers as estreePrinters } from 'prettier/plugins/estree';
import * as pluginHTML from 'prettier/plugins/html';
import { assert, expect, onTestFinished, test, vi } from 'vite-plus/test';
import formatWithNotices from '../../tests/utilities/format-with-notices.ts';
import * as pluginMarkdownHTML from '../index.ts';
import { getFormatterFailure, getLayoutNode } from '../report-error/index.ts';
import layOutHTMLBlocks from './index.ts';

const FORMAT_OPTIONS = {
	parser: 'markdown',
	plugins: [pluginMarkdownHTML],
	printWidth: 80,
	tabWidth: 4,
} satisfies Options;

const OPTIONS = {
	plugins: [],
	printWidth: 80,
	tabWidth: 4,
} as unknown as ParserOptions;

function createScope(
	children: AST.Node[],
	overrides: Partial<AST.BlockScope> = {}
): AST.BlockScope {
	return {
		ancestors: [],
		blockFragments: new Set(children.filter(({ type }) => type === 'html')),
		children,
		endsOpenBlocks: true,
		formattedNodes: new WeakSet(),
		ignoredNodes: new Set(),
		prefixWidth: 0,
		...overrides,
	};
}

function html(value: string): AST.HTMLNode {
	return { type: 'html', value };
}

function point(line: number): AST.Point {
	return { column: 1, line };
}

test('lays out fragments that share elements across Markdown', async () => {
	const opening = html('<table>\n<tr>\n<td>\n<div>');
	const middle = html(
		'</div>\n</td>\n<td>\n<div>\n<div>\n<p>bar</p>\n</div>'
	);
	const closing = html('  </div>\n</td>\n</tr>\n</table>');
	const children = [
		opening,
		{ type: 'paragraph' },
		middle,
		{ type: 'paragraph' },
		closing,
	];

	const scope = createScope(children);

	await layOutHTMLBlocks(scope, OPTIONS);

	expect(scope.children).toBe(children);
	expect(opening.value).toBe(
		'<table>\n    <tr>\n        <td>\n            <div>'
	);
	expect(middle.value).toBe(
		'</div>\n        </td>\n        <td>\n            <div>\n                <div>\n                    <p>bar</p>\n                </div>'
	);
	expect(closing.value).toBe('</div>\n        </td>\n    </tr>\n</table>');
});

test('indents fragments for raw ancestors outside their container', async () => {
	const node = html('<p>\nfoo\n</p>\n<p>bar</p>');

	await layOutHTMLBlocks(
		createScope([node], { ancestors: ['div'] }),
		OPTIONS
	);

	expect(node.value).toBe('<p>foo</p>\n    <p>bar</p>');
});

test('separates the first tag of a non-block HTML block from its content', async () => {
	const node = html(
		'<span   title="foo" data-bar="baz" data-qux="quux" data-corge="grault" data-garply="waldo">\n**fred**\n</span>'
	);

	await layOutHTMLBlocks(createScope([node]), OPTIONS);

	expect(node.value).toBe(
		'<span title="foo" data-bar="baz" data-qux="quux" data-corge="grault" data-garply="waldo">\n    **fred**\n</span>'
	);
});

test('narrows the print width by the container prefix', async () => {
	const node = html('<p title="foo">bar baz qux</p>');

	await layOutHTMLBlocks(createScope([node], { prefixWidth: 10 }), {
		...OPTIONS,
		printWidth: 34,
	});

	expect(node.value).toBe('<p title="foo">\n    bar baz qux\n</p>');
});

test('keeps ignored fragments unchanged', async () => {
	const ignored = html('<div   id="foo">');
	const closing = html('</div>');

	await layOutHTMLBlocks(
		createScope([ignored, { type: 'paragraph' }, closing], {
			ignoredNodes: new Set([ignored]),
		}),
		OPTIONS
	);

	expect(ignored.value).toBe('<div   id="foo">');
	expect(closing.value).toBe('</div>');
});

test('reports HTML around Markdown blocks that Prettier’s HTML parser rejects', async () => {
	const opening = html('<div>');
	const closing = html('</span>');
	const scope = createScope([opening, { type: 'code' }, closing]);
	let result: unknown;

	try {
		await layOutHTMLBlocks(scope, OPTIONS);
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(result, SyntaxError);

	expect(getFormatterFailure(result)).toBe(result);
	expect(result.cause).toBeInstanceOf(SyntaxError);
});

test('rejects HTML when embedded formatting exposes a closing script tag', async () => {
	const input = '<div><script>const foo = "<\\/script>";</script></div>\n';
	const print = vi.fn(() => 'const foo = "</script>";');
	const plugin: Plugin = {
		printers: {
			estree: { ...estreePrinters.estree, print },
		},
	};
	const plain = await format(input, {
		parser: 'markdown',
		plugins: [plugin],
	});
	const { notices, output } = await formatWithNotices(input, {
		parser: 'markdown',
		plugins: [plugin, pluginMarkdownHTML],
	});

	expect(print).toHaveBeenCalled();
	expect(output).toBe(plain);
	expect(notices).toStrictEqual([
		[expect.stringContaining('Unexpected closing tag "script"')],
	]);
});

test.each([
	{
		input: '<!--[if IE]><p   class="foo">bar</p><![endif]-->\n\n<div   >baz</div>\n',
		output: '<!--[if IE]><p class="foo">bar</p><![endif]-->\n\n<div>baz</div>\n',
	},
	{
		input: '<div   >foo</div>\n\n<!--<!  [endif]-->\n\n<div   >bar</div>\n',
		output: '<div>foo</div>\n\n<!--<![endif]-->\n\n<div>bar</div>\n',
	},
])(
	'formats conditional comments directly before other HTML blocks',
	async ({ input, output: expectedOutput }) => {
		const output = await format(input, FORMAT_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, FORMAT_OPTIONS)).resolves.toBe(output);
	}
);

test('rejects elements that ignored fragments leave open', async () => {
	const input =
		'<ul   class="foo">\n\n<!-- prettier-ignore -->\n<li><li>bar\n\n</ul>\n';

	const { notices, output } = await formatWithNotices(input, FORMAT_OPTIONS);

	expect(output).toBe(input);
	expect(notices).toHaveLength(1);
});

test('keeps less-than signs that start no markup', async () => {
	const input = '<div   class="foo">bar < baz</div>\n';

	const output = await format(input, FORMAT_OPTIONS);

	expect(output).toBe('<div class="foo">bar < baz</div>\n');
	await expect(format(output, FORMAT_OPTIONS)).resolves.toBe(output);
});

test('keeps HTML paragraphs open around link reference definitions', async () => {
	const input = '<p   id="foo">\n\n[bar]: /baz\n\n</p>\n';

	const output = await format(input, FORMAT_OPTIONS);

	expect(output).toBe('<p id="foo">\n\n[bar]: /baz\n\n</p>\n');
	await expect(format(output, FORMAT_OPTIONS)).resolves.toBe(output);
});

test('rejects elements closed across HTML blocks only by Prettier’s supplied tags', async () => {
	const input = '<ruby>\nfoo\n\n<rp>\n\n<rt>\nbar\n</rt>\n</ruby>\n';

	const { notices, output } = await formatWithNotices(input, FORMAT_OPTIONS);

	expect(output).toBe(input);
	expect(notices).toHaveLength(1);
});

test('keeps first tags on one line when Prettier breaks their attribute values', async () => {
	const input =
		'<span style="color: red; background: blue; font-size: 12px; font-family: sans-serif; margin: 0 auto;">\nfoo\n</span>\n';

	const output = await format(input, FORMAT_OPTIONS);

	expect(output).toBe(
		'<span style="color: red; background: blue; font-size: 12px; font-family: sans-serif; margin: 0 auto">\n    foo\n</span>\n'
	);
	await expect(format(output, FORMAT_OPTIONS)).resolves.toBe(output);
});

test('reports a block failure before a later block can absorb an ignore directive', async () => {
	const first = html('<!-- Comment --> <b  >foo</b>');
	const next = html('<!-- Releases --><div>Release notes</div>');
	const directive = html('<!-- prettier-ignore -->');
	next.position = { end: point(3), start: point(3) };
	directive.position = { end: point(4), start: point(4) };

	const failures = await layOutHTMLBlocks(
		createScope([first, next, directive]),
		OPTIONS
	);

	expect(failures.map(getLayoutNode)).toStrictEqual([first]);
});

test.each([
	{
		input: '<div   >foo</div>',
		sibling: '<p   >bar</p>',
		siblingEnd: 2,
		start: 'an element',
	},
	{
		input: '<!-- foo --><div>bar</div>',
		sibling: '<!-- baz -->\n\n<div>qux</div>',
		siblingEnd: 4,
		start: 'a comment',
	},
])(
	'rejects a continuing block starting with $start before an adjacent HTML block',
	async ({ input, sibling, siblingEnd }) => {
		const node: AST.HTMLNode = {
			position: { end: point(1), start: point(1) },
			type: 'html',
			value: input,
		};
		const next: AST.HTMLNode = {
			position: { end: point(siblingEnd), start: point(2) },
			type: 'html',
			value: sibling,
		};

		let result: unknown;

		try {
			await layOutHTMLBlocks(createScope([node, next]), OPTIONS);
		} catch (error: unknown) {
			result = error;
		}

		assert.instanceOf(result, Error);

		expect(getLayoutNode(result)).toBe(node);
		expect(result).toHaveProperty('loc.start', point(1));
	}
);

test.each([
	{
		input: '<p   id="foo">\n\n[^1]: bar\n\n</p>\n',
		output: '<p id="foo">\n\n[^1]: bar\n\n</p>\n',
	},
	{
		input: '> <p   id="foo">\n>\n> [^1]: bar\n>\n> </p>\n',
		output: '> <p id="foo">\n>\n> [^1]: bar\n>\n> </p>\n',
	},
	{
		input: '- <p   id="foo">\n\n  [^1]: bar\n\n  </p>\n',
		output: '- <p id="foo">\n\n    [^1]: bar\n\n  </p>\n',
	},
	{
		input: '1.  > <p   id="foo">\n    >\n    > [^1]: bar\n    >\n    > </p>\n',
		output: '1.  > <p id="foo">\n    >\n    > [^1]: bar\n    >\n    > </p>\n',
	},
])(
	'keeps HTML paragraphs open around footnote definitions',
	async ({ input, output: expectedOutput }) => {
		const output = await format(input, FORMAT_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, FORMAT_OPTIONS)).resolves.toBe(output);
	}
);

test('rejects HTML paragraphs that HTML blocks leave open before footnote definitions', async () => {
	const input = '<div   id="foo"><p>bar\n\n[^1]: baz\n\n    qux\n\n</div>\n';

	const { notices, output } = await formatWithNotices(input, FORMAT_OPTIONS);

	expect(output).toBe(input);
	expect(notices).toHaveLength(1);
});

test('rejects HTML that formatting would leave open before a Markdown ignore directive', async () => {
	const input =
		'<!-- foo --><div><p   >bar</p></div>\n<!-- prettier-ignore -->\n<p   >baz</p>\n';

	const { notices, output } = await formatWithNotices(input, FORMAT_OPTIONS);

	expect(output).toBe(input);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, FORMAT_OPTIONS);

	expect(secondOutput).toBe(output);

	expect(notices).toHaveLength(1);
	expect(secondNotices).toHaveLength(1);
});

test('rejects formatting that separates an attribute ignore directive from its target', async () => {
	const input =
		'<pre>foo</pre><!-- prettier-ignore-attribute --><p   class = "bar">baz</p>\n';

	const { notices, output } = await formatWithNotices(input, FORMAT_OPTIONS);

	expect(output).toBe(input);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output, FORMAT_OPTIONS);

	expect(secondOutput).toBe(output);

	expect(notices).toHaveLength(1);
	expect(secondNotices).toHaveLength(1);
});

test('rejects elements that close in HTML that a Markdown ignore directive protects', async () => {
	const input =
		'<DIV   class="foo">\n\nbar\n\n<!-- prettier-ignore -->\n</DIV>\n';

	const { notices, output } = await formatWithNotices(input, FORMAT_OPTIONS);

	expect(output).toBe(input);
	expect(notices).toHaveLength(1);
});

test.each([
	{ printed: 'a different comment', printedComment: '<!-- bar -->' },
	{ printed: 'two comments', printedComment: '<!-- bar --><!-- foo -->' },
])(
	'formats accepted neighbors of a comment printed as $printed',
	async ({ printedComment }) => {
		const { html: printer } = pluginHTML.printers;
		const commentRewritingPlugin: Plugin = {
			parsers: { html: pluginHTML.parsers.html },
			printers: {
				html: {
					...printer,
					print(path, options, print, args) {
						return (path.node as { value?: string }).value ===
							' foo '
							? printedComment
							: printer.print(path, options, print, args);
					},
				},
			},
		};
		const input = `<div   class='first'>first</div>

</bad>

<!-- foo -->

<div   class='last'>last</div>
`;
		const expectedOutput = `<div class="first">first</div>

</bad>

<!-- foo -->

<div class="last">last</div>
`;
		const options = {
			...FORMAT_OPTIONS,
			plugins: [commentRewritingPlugin, pluginMarkdownHTML],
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

		expect(notices).toHaveLength(2);
		expect(warn).toHaveBeenCalledTimes(2);
	}
);

test('rejects a region whose Markdown markers the configured HTML printer reorders', async () => {
	const { html: parser } = pluginHTML.parsers;
	const { html: printer } = pluginHTML.printers;
	const markerSwappingPlugin: Plugin = {
		parsers: { html: parser },
		printers: {
			html: {
				...printer,
				print(path, options, print, args) {
					const { value } = path.node as { value?: string };

					if (
						!/^data-prettier-markdown-html-\d+$/.test(value ?? '')
					) {
						return printer.print(path, options, print, args);
					}

					// Each marker takes the ID of its mirror in the skeleton.
					const names = options.originalText.match(
						/data-prettier-markdown-html-\d+/g
					)!;

					return `<!--${names.at(-1 - names.indexOf(value!))!}-->`;
				},
			},
		},
	};
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	const input = '<div   >\n\nfoo\n\n<hr   >\n\nbar\n\n</div>\n';

	const output = await format(input, {
		...FORMAT_OPTIONS,
		plugins: [markerSwappingPlugin, pluginMarkdownHTML],
	});

	expect(output).toBe(input);
	expect(warn).toHaveBeenCalledTimes(1);
});

test('rejects both regions when their combined HTML print loses all markers', async () => {
	const { html: printer } = pluginHTML.printers;
	const markerRemovingPlugin: Plugin = {
		parsers: { html: pluginHTML.parsers.html },
		printers: {
			html: {
				...printer,
				print(path, options, print, args) {
					const { value } = path.node as { value?: string };

					if (
						options.originalText.includes('<div   >foo</div>') &&
						options.originalText.includes('<div   >bar</div>') &&
						/^data-prettier-markdown-html-\d+$/.test(value ?? '')
					) {
						return '';
					}

					return printer.print(path, options, print, args);
				},
			},
		},
	};
	const input = '<div   >foo</div>\n\n<div   >bar</div>\n';
	const options = {
		...FORMAT_OPTIONS,
		plugins: [markerRemovingPlugin, pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { ...options, plugins: [] });

	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	expect(warn).toHaveBeenCalledTimes(2);
});
