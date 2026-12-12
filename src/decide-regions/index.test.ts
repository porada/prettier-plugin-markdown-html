import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import type { RegionDecisions } from './index.ts';
import * as pluginHTML from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { listRegions } from '../check-region-acceptance/index.ts';
import decideRegions, { listNotices, prepareLayout } from './index.ts';

async function parseMarkdown(markdown: string): Promise<AST.RootNode> {
	return (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
}

// Nest each region in its predecessor and use its depth as its offset.
function nestRegions(depth: number): Regions.Region[] {
	const regions = Array.from(
		{ length: depth },
		(_, index) =>
			({
				fragments: [
					{
						node: {
							position: { start: { offset: index } },
							type: 'html',
							value: '<div>',
						},
						tokens: [],
					},
				],
				isProtected: false,
				position: { offset: index },
				regions: [],
			}) as unknown as Regions.Region
	);

	for (const [index, region] of regions.entries()) {
		region.regions = regions.slice(index + 1, index + 2);
	}

	return regions;
}

async function decideMarkdown(
	markdown: string
): Promise<Awaited<ReturnType<typeof decideRegions>>> {
	return decideRegions(await parseMarkdown(markdown), {
		originalText: markdown,
	} as unknown as ParserOptions);
}

test('lists the HTML of rejected regions, including nested regions', async () => {
	const decisions = await decideMarkdown(
		'<details><span>\n\nfoo <b>bar</b>\n\n</details>\n\n<p>baz</p>\n'
	);
	const [outer, nested] = decisions.regions;
	const { rejectedNodes, rejectedRegions } = prepareLayout(decisions);

	expect(rejectedRegions.has(outer!)).toBe(true);
	expect(rejectedRegions.has(nested!)).toBe(true);
	expect(
		[...rejectedNodes].map((node) => (node as AST.HTMLNode).value)
	).toStrictEqual(['<details><span>', '<b>', '</b>', '</details>']);
	expect(listNotices(decisions).map(({ region }) => region)).toStrictEqual([
		outer,
	]);
});

test('gives no notices for rejected regions that ignore directives protect', async () => {
	const decisions = await decideMarkdown(
		'<!-- prettier-ignore -->\n<div></span></div>\n'
	);

	expect(decisions.problems.size).toBe(1);
	expect(listNotices(decisions)).toStrictEqual([]);
});

test('lists visible rejections in document order', async () => {
	const decisions = await decideMarkdown(
		'<details>\n\nIn <directory>, run it.\n\n</details>\n\n<div></em></div>\n'
	);

	expect(
		listNotices(decisions).map(({ region }) => region.position.line)
	).toStrictEqual([3, 7]);
});

test('reports where an extension starts when it reaches HTML past an ignore comment', async () => {
	const decisions = await decideMarkdown(
		'<div><!-- prettier-ignore -->\n\nfoo with <pre>\n\n</div>\n\n<b>bar</b>\n'
	);

	expect(listNotices(decisions).map(({ problem }) => problem)).toStrictEqual([
		{ kind: 'input', position: { column: 1, line: 1, offset: 0 } },
	]);
});

test('gives no notices when ignore comments silence every region an extension covers', async () => {
	const decisions = await decideMarkdown(
		'<div><!-- prettier-ignore -->\n\n<p><!-- prettier-ignore -->foo</p>\n'
	);

	expect(listNotices(decisions)).toStrictEqual([]);
});

test('parses each HTML input once for two nested `div` elements', async () => {
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});

	await decideMarkdown('<div>\n\n<div>\n\nfoo\n\n</div>\n\n</div>\n');
	const parsedHTML = parse.mock.calls.map(([text]) => text);

	expect(parsedHTML).not.toStrictEqual([]);
	expect(parsedHTML).toStrictEqual([...new Set(parsedHTML)]);
});

test('lists regions nested 10,000 deep in document order', () => {
	const regions = nestRegions(10_000);
	const decisions = {
		documentRegions: { regions: regions.slice(0, 1) },
		problems: new Map(),
	} as unknown as RegionDecisions;

	expect(
		listRegions(decisions.documentRegions).map(
			({ position }) => position.offset
		)
	).toStrictEqual(regions.map(({ position }) => position.offset));
});

test('lists the HTML of rejected regions nested 10,000 deep', () => {
	const regions = nestRegions(10_000);
	const fragments = regions.flatMap((region) => region.fragments);
	const decisions = {
		documentRegions: { document: { fragments } },
		owners: new Map(regions.map((region) => [region.fragments[0], region])),
		problems: new Map([
			[regions[0], { kind: 'input', position: regions[0]!.position }],
		]),
	} as unknown as RegionDecisions;

	expect(
		[...prepareLayout(decisions).rejectedNodes].map(
			(node) => node.position!.start.offset
		)
	).toStrictEqual(regions.map(({ position }) => position.offset));
});

test('lists the HTML of a rejected region with 200,000 fragments', () => {
	const fragments = Array.from({ length: 200_000 }, (_, index) => ({
		node: { position: { start: { offset: index } } },
	}));
	const region = {
		fragments,
		position: { offset: 0 },
		regions: [],
	} as unknown as Regions.Region;
	const decisions = {
		documentRegions: { document: { fragments } },
		owners: new Map(fragments.map((fragment) => [fragment, region])),
		problems: new Map([
			[region, { kind: 'open-elements', position: region.position }],
		]),
	} as unknown as RegionDecisions;

	expect([...prepareLayout(decisions).rejectedNodes]).toStrictEqual(
		fragments.map(({ node }) => node)
	);
});

test('lists the notice of a rejected region nested 10,000 deep', () => {
	const regions = nestRegions(10_000);
	const region = regions.at(-1)!;
	const decisions = {
		documentRegions: { regions: regions.slice(0, 1) },
		problems: new Map([
			[region, { kind: 'input', position: region.position }],
		]),
	} as unknown as RegionDecisions;

	expect(listNotices(decisions).map((notice) => notice.region)).toStrictEqual(
		[region]
	);
});

test('reports a rejected block with nested HTML beyond ignore directives', () => {
	// The outer block contains only an ignore directive. Its nested region
	// contains an ordinary HTML tag.
	const nested = {
		fragments: [{ node: { type: 'html', value: '<b>' }, tokens: [] }],
		isProtected: false,
		kind: 'inline',
		regions: [],
	} as unknown as Regions.Region;
	const region = {
		fragments: [
			{
				node: { type: 'html', value: '<!-- prettier-ignore -->' },
				tokens: [],
			},
		],
		isProtected: false,
		kind: 'block',
		position: { column: 1, line: 1, offset: 0 },
		regions: [nested],
	} as unknown as Regions.Region;
	const problem = { kind: 'input', position: region.position };
	const decisions = {
		documentRegions: { regions: [region] },
		problems: new Map([[region, problem]]),
	} as unknown as RegionDecisions;

	expect(listNotices(decisions)).toStrictEqual([{ problem, region }]);
});

test('names the raw elements open around a Markdown container', async () => {
	const root = await parseMarkdown('<div>\n\n> <p>foo</p>\n\n</div>\n');
	const decisions = await decideRegions(root, {
		originalText: '<div>\n\n> <p>foo</p>\n\n</div>\n',
	} as unknown as ParserOptions);

	expect(decisions.containerAncestors.get(root.children[1]!)).toStrictEqual([
		'div',
	]);
	expect(decisions.containerAncestors.get(root)).toStrictEqual([]);
});
