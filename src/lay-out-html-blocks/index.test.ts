import type { Options, ParserOptions, Plugin } from 'prettier';
import type { AST } from '../types/index.d.ts';
import { format } from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import * as pluginMarkdownHTML from '../index.ts';
import layOutHTMLBlocks from './index.ts';

const MARKDOWN_PARSER_NAMES = ['markdown', 'remark'] as const;
const OPTIONS = { printWidth: 80, tabWidth: 4 } as ParserOptions;

async function formatWithNotices(
	input: string
): Promise<{ notices: unknown[][]; output: string }> {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);

	try {
		const output = await format(input, FORMAT_OPTIONS);

		return { notices: [...warn.mock.calls], output };
	} finally {
		warn.mockRestore();
	}
}

const FORMAT_OPTIONS = {
	parser: 'markdown',
	plugins: [pluginMarkdownHTML],
	printWidth: 80,
	tabWidth: 4,
} satisfies Options;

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
		isListItem: false,
		isPrintedTight: false,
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

	const result = await layOutHTMLBlocks(createScope(children), OPTIONS);

	expect(result).toStrictEqual(children);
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

	await expect(
		layOutHTMLBlocks(
			createScope([opening, { type: 'code' }, closing]),
			OPTIONS
		)
	).rejects.toThrowErrorMatchingInlineSnapshot(`
		[SyntaxError: [prettier-plugin-markdown-html] Failed to format HTML with Prettier:

		Unexpected closing tag "span". It may happen when the tag has already been closed by another tag. For more info see https://www.w3.org/TR/html5/syntax.html#closing-elements-that-have-implied-end-tags]
	`);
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

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input);

	expect(formatted).toBe(input);
	expect(actualNotices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (4:5). Close `<li>` with `</li>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
});

test('rejects elements that end their HTML block open after HTML ignore directives', async () => {
	const input =
		'<ul><li><!-- prettier-ignore --><SPAN   >foo</SPAN><!-- prettier-ignore -->\n\n<li>bar</ul>\n';

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input);

	expect(formatted).toBe(input);
	expect(actualNotices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:5). Close `<li>` with `</li>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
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

test('rejects elements that close only through Prettier’s supplied closing tags across HTML blocks', async () => {
	const input = '<ruby>\nfoo\n\n<rp>\n\n<rt>\nbar\n</rt>\n</ruby>\n';

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input);

	expect(formatted).toBe(input);
	expect(actualNotices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (4:1). Close `<rp>` with `</rp>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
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

test('leaves blocks open when the HTML they take in reads the same after a blank line', async () => {
	const node: AST.HTMLNode = {
		position: { end: point(1), start: point(1) },
		type: 'html',
		value: '<!-- foo --><div>bar</div>',
	};
	const next: AST.HTMLNode = {
		position: { end: point(4), start: point(2) },
		type: 'html',
		value: '<!-- baz -->\n\n<div>qux</div>',
	};

	await layOutHTMLBlocks(createScope([node, next]), OPTIONS);

	expect(node.value).toBe('<!-- foo -->\n<div>bar</div>');
	expect(next.value).toBe('<!-- baz -->\n\n<div>qux</div>');
});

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

test('rejects HTML paragraphs that their HTML blocks leave open before footnote definitions', async () => {
	const input = '<div   id="foo"><p>bar\n\n[^1]: baz\n\n    qux\n\n</div>\n';

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input);

	expect(formatted).toBe(input);
	expect(actualNotices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:17). Close `<p>` with `</p>` in the same Markdown region, or escape `<` as `&lt;` if the tag is meant as text.',
		],
	]);
});

test('reports an element whose opening and closing blocks have separate ignore directives', async () => {
	const input =
		'<section>\n<!-- prettier-ignore --><DIV   class="foo">\n\nbar\n\n<!-- prettier-ignore -->\n</DIV>\n\n</section>\n';
	const expectedOutput = await format(input, {
		...FORMAT_OPTIONS,
		plugins: [],
	});

	const { notices, output } = await formatWithNotices(input);

	expect(output).toBe(expectedOutput);
	expect(notices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (2:25). An ignore directive covers only part of this `<DIV>` element. Keep the whole element inside or outside the ignored source.',
		],
	]);
});

test('rejects an HTML block that formatting would leave open before a Markdown ignore directive', async () => {
	const input =
		'<!-- Install --><div><p   >Run it</p></div>\n<!-- prettier-ignore -->\n<p   >Then</p>\n';
	const expectedNotices = [
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). After formatting, this HTML block would remain open in GitHub Flavored Markdown and include the Prettier ignore comment that follows. Add a blank line before the comment. Keep any `>` quote markers on that line.',
		],
	];

	const { notices, output } = await formatWithNotices(input);

	expect(output).toBe(input);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output);

	expect(secondOutput).toBe(output);

	expect(notices).toStrictEqual(expectedNotices);
	expect(secondNotices).toStrictEqual(expectedNotices);
});

test('rejects an HTML block whose formatting would separate an attribute ignore directive from its target', async () => {
	const input =
		'<pre>Install</pre><!-- prettier-ignore-attribute --><p   class = "note">Run it</p>\n';
	const expectedNotices = [
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). After formatting, the HTML that an ignore directive in this HTML block protects would start an HTML block of its own, so formatting the result again would change it.',
		],
	];

	const { notices, output } = await formatWithNotices(input);

	expect(output).toBe(input);

	const { notices: secondNotices, output: secondOutput } =
		await formatWithNotices(output);

	expect(secondOutput).toBe(output);

	expect(notices).toStrictEqual(expectedNotices);
	expect(secondNotices).toStrictEqual(expectedNotices);
});

test('rejects elements that close in HTML that a Markdown ignore directive protects', async () => {
	const input =
		'<DIV   class="foo">\n\nbar\n\n<!-- prettier-ignore -->\n</DIV>\n';

	const { notices: actualNotices, output: formatted } =
		await formatWithNotices(input);

	expect(formatted).toBe(input);
	expect(actualNotices).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). An ignore directive covers only part of this `<DIV>` element. Keep the whole element inside or outside the ignored source.',
		],
	]);
});

test.each(
	MARKDOWN_PARSER_NAMES.flatMap((parser) =>
		['<!-- bar -->', '<!-- bar --><!-- foo -->'].map((printedComment) => ({
			parser,
			printedComment,
		}))
	)
)(
	'formats accepted neighbors of a comment printed as `$printedComment` with the `$parser` parser',
	async ({ parser, printedComment }) => {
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
		const expectedNotices = [
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (3:1). No opening `<bad>` matches this `</bad>` in the same Markdown region.',
			],
			[
				'[prettier-plugin-markdown-html] Skipped HTML formatting (5:1). The plugin can’t match this HTML comment to its expected place in Prettier’s output.',
			],
		];
		const options = {
			...FORMAT_OPTIONS,
			parser,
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

		expect(notices).toStrictEqual(expectedNotices);
		expect(warn.mock.calls).toStrictEqual(expectedNotices);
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
					const { name } = path.node as { name?: string };

					if (!/^data-prettier-markdown-html-\d+$/.test(name ?? '')) {
						return printer.print(path, options, print, args);
					}

					// Each marker takes the id of its mirror in the skeleton
					const names = options.originalText.match(
						/data-prettier-markdown-html-\d+/g
					)!;

					return names.at(-1 - names.indexOf(name!))!;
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
	expect(warn.mock.calls).toStrictEqual([
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). The plugin can’t restore the Markdown between these HTML blocks to its original place after Prettier formats the HTML.',
		],
	]);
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
	const expectedNotices = [
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (1:1). The plugin can’t restore the Markdown between these HTML blocks to its original place after Prettier formats the HTML.',
		],
		[
			'[prettier-plugin-markdown-html] Skipped HTML formatting (3:1). The plugin can’t restore the Markdown between these HTML blocks to its original place after Prettier formats the HTML.',
		],
	];
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	expect(warn.mock.calls).toStrictEqual(expectedNotices);
});
