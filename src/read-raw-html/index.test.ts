import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test } from 'vite-plus/test';
import readRawHTML, { locateFragmentOffset, locateOffset } from './index.ts';

async function parseMarkdown(markdown: string): Promise<AST.RootNode> {
	return (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
}

async function readMarkdown(markdown: string): Promise<Regions.Document> {
	return readRawHTML(await parseMarkdown(markdown), markdown);
}

function nestOpenElements(depth: number): string {
	return Array.from({ length: depth }, (_, index) => {
		const prefix = '> '.repeat(index);

		return `${prefix}<div>\n${prefix}\n`;
	}).join('');
}

// Each input nests HTML the given number of levels deep.
const NESTING_CASES = [
	{
		nest: (depth: number) => `${'> '.repeat(depth)}<b>foo</b>\n`,
		nesting: 'block quotes',
	},
	{
		nest: (depth: number) => `${'- '.repeat(depth)}<b>foo</b>\n`,
		nesting: 'lists',
	},
	{
		nest: (depth: number) =>
			`${'*foo '.repeat(depth)}<b>bar</b>${'*'.repeat(depth)}\n`,
		nesting: 'emphasis',
	},
	{ nest: nestOpenElements, nesting: 'raw elements in block quotes' },
];

function describeContainer(container: Regions.Container): unknown {
	return {
		blocks: container.blocks.map(({ index, node }) => [index, node.value]),
		containers: container.containers.map((nested) => ({
			index: nested.index,
			...(describeContainer(nested) as object),
		})),
		inlines: container.inlines.map(({ fragments, index, node }) => [
			index,
			node.type,
			fragments.map((fragment) => fragment.node.value),
		]),
		kind: container.kind,
	};
}

test('reads the fragments of each Markdown container', async () => {
	const document = await readMarkdown(`# <img src="foo.png"> bar

<div>baz</div>

> <p>qux</p>
>
> - <b>quux</b>

| <i>corge</i> |
| --- |

    <s>grault</s>

[^1]: <u>garply</u>
`);

	expect(describeContainer(document.root)).toStrictEqual({
		blocks: [[1, '<div>baz</div>']],
		containers: [
			{
				blocks: [[0, '<p>qux</p>']],
				containers: [
					{
						blocks: [],
						containers: [],
						index: 1,
						inlines: [[0, 'paragraph', ['<b>', '</b>']]],
						kind: 'listItem',
					},
				],
				index: 2,
				inlines: [],
				kind: 'blockquote',
			},
		],
		inlines: [
			[0, 'heading', ['<img src="foo.png">']],
			[3, 'tableCell', ['<i>', '</i>']],
		],
		kind: 'root',
	});
	expect(document.fragments.map(({ node }) => node.value)).toStrictEqual([
		'<img src="foo.png">',
		'<div>baz</div>',
		'<p>qux</p>',
		'<b>',
		'</b>',
		'<i>',
		'</i>',
	]);
});

test('continues raw text across the HTML blocks of a container', async () => {
	const document = await readMarkdown(`<div><script>

<p>foo</p>

<p>bar</script>
`);

	expect(
		document.root.blocks.map(({ tokens }) =>
			tokens.map((token) =>
				token.kind === 'opaque' ? token.construct : token.name
			)
		)
	).toStrictEqual([['div', 'script'], ['raw-text'], ['raw-text', 'script']]);
});

test('locates tokens in the original Markdown', async () => {
	const input = '> <div>\n>\t<p>foo</p>\n> </div>\n';
	const document = await readMarkdown(input);
	const [fragment] = document.root.containers[0]!.blocks;

	expect(fragment!.tokens.map(({ position }) => position)).toStrictEqual([
		{ column: 3, line: 1, offset: 2 },
		{ column: 3, line: 2, offset: input.indexOf('<p>') },
		{ column: 9, line: 2, offset: input.indexOf('</p>') },
		{ column: 3, line: 3, offset: input.indexOf('</div>') },
	]);
	expect(locateFragmentOffset(document, fragment!, 0)).toStrictEqual({
		column: 3,
		line: 1,
		offset: 2,
	});
	expect(locateOffset(document, input.length)).toStrictEqual({
		column: 1,
		line: 4,
		offset: input.length,
	});
});

test('locates tags on later lines of inline HTML', async () => {
	const input = 'foo <a\n  href="bar">baz</a>\n';
	const document = await readMarkdown(input);
	const [fragment] = document.fragments;

	expect(locateFragmentOffset(document, fragment!, 6)).toStrictEqual({
		column: 4,
		line: 2,
		offset: input.indexOf('ref'),
	});
});

test('locates tokens after tabs in list items', async () => {
	const input = '- foo\n\t<details>\n';
	const document = await readMarkdown(input);
	const [fragment] = document.fragments;

	expect(fragment!.tokens.map(({ position }) => position)).toStrictEqual([
		{ column: 2, line: 2, offset: input.indexOf('<details>') },
	]);
});

test('records the source that ignore directives protect', async () => {
	const document = await readMarkdown(`- <!-- prettier-ignore -->
  <b>foo</b>

<!-- prettier-ignore-start -->
<i>bar</i>

<div>baz</div>

<!-- prettier-ignore-end -->

> <!-- prettier-ignore-start -->
> <u>qux</u>
> <!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->
<s>quux</s>
`);
	const [bold, , italic, , div] = document.fragments.filter(
		({ node }) => !node.value.startsWith('<!--')
	);
	const [listItem] = document.root.containers[0]!.node.children;

	expect(bold!.protection).toBe(bold!.block);

	const range = document.root.node.children.filter(
		(node) => document.protections.get(node) === italic!.protection
	);

	expect(italic!.protection).toBe(range[0]);
	expect(
		range.map((node) => [node.type, node.position!.start.line])
	).toStrictEqual([
		['html', 4],
		['paragraph', 5],
		['html', 7],
		['html', 9],
	]);
	expect(div!.protection).toBe(italic!.protection);
	expect(
		document.fragments
			.filter(({ protection }) => !protection)
			.map(({ node }) => node.value)
	).toStrictEqual([
		'<!-- prettier-ignore -->',
		'<!-- prettier-ignore-start -->',
		'<u>',
		'</u>',
		'<!-- prettier-ignore-end -->',
		'<!-- prettier-ignore-start -->',
		'<s>',
		'</s>',
	]);
	expect(document.protections.get(bold!.node)).toBe(bold!.protection);
	expect(document.protections.has(listItem!)).toBe(false);
});

test('keeps a range marker ignored when a separate directive targets it', async () => {
	const document = await readMarkdown(
		'<!-- prettier-ignore -->\n\n<!-- prettier-ignore-start -->\n\n<div>foo</div>\n\n<!-- prettier-ignore-end -->\n'
	);
	const [, start, content, end] = document.fragments;

	expect(start!.protection).toBe(start!.node);
	expect(end!.protection).toBe(start!.protection);
	expect(document.ignoredNodes).toStrictEqual(
		new Set([start!.node, content!.node])
	);
});

test('protects inline nodes after inline ignore directives', async () => {
	const document = await readMarkdown(
		'foo <!-- prettier-ignore --><b>bar</b> baz\n'
	);
	const [comment, opening, closing] = document.fragments;

	expect(comment!.protection).toBeUndefined();
	expect(opening!.protection).toBe(opening!.node);
	expect(closing!.protection).toBeUndefined();
});

test('protects the separating whitespace after an inline Markdown ignore directive', async () => {
	const document = await readMarkdown(
		'foo <!-- prettier-ignore --> </br> bar\n'
	);
	const [, closing] = document.fragments;

	expect(
		[...document.protections.keys()].map(({ type, value }) => [type, value])
	).toStrictEqual([['text', ' ']]);
	expect(closing!.protection).toBeUndefined();
});

test('locates the tokens of long HTML blocks in linear time', async () => {
	const rows = Array.from(
		{ length: 20_000 },
		(_, index) => `<tr><td>${index}</td></tr>`
	);
	const document = await readMarkdown(
		`<table>\n${rows.join('\n')}\n</table>\n`
	);
	const [fragment] = document.fragments;

	expect(fragment!.tokens.at(-1)!.position).toStrictEqual({
		column: 1,
		line: 20_002,
		offset: document.source.lastIndexOf('</table>'),
	});
});

test.each(NESTING_CASES)(
	'reads `children` at the same peak stack depth for 110 and 210 levels of $nesting',
	async ({ nest }) => {
		// V8 limits how many frames a stack trace lists.
		const v8Error = Error as ErrorConstructor & { stackTraceLimit: number };
		const { stackTraceLimit } = v8Error;
		v8Error.stackTraceLimit = Number.POSITIVE_INFINITY;
		onTestFinished(() => {
			v8Error.stackTraceLimit = stackTraceLimit;
		});

		const countFrames = async (markdown: string): Promise<number> => {
			const root = await parseMarkdown(markdown);
			const nodes: AST.Node[] = [root];
			let frameCount = 0;

			const recordFrames = (): void => {
				frameCount = Math.max(
					frameCount,
					new Error('foo').stack!.split('\n').length
				);
			};

			// Track the deepest stack seen when the reader accesses `children`.
			for (const node of nodes) {
				const { children } = node;

				if (!children) {
					continue;
				}

				nodes.push(...children);
				Object.defineProperty(node, 'children', {
					get() {
						recordFrames();

						return children;
					},
				});
			}

			readRawHTML(root, markdown);

			return frameCount;
		};

		const frameCount = await countFrames(nest(110));

		await expect(countFrames(nest(210))).resolves.toBe(frameCount);
	}
);
