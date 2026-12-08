import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, test } from 'vite-plus/test';
import findDocumentRegions from '../find-document-regions/index.ts';
import readRawHTML from '../read-raw-html/index.ts';
import renderRegionHTML, { locateHTMLOffset } from './index.ts';

async function readRegions(markdown: string): Promise<Regions.DocumentRegions> {
	const root = (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
	return findDocumentRegions(readRawHTML(root, markdown));
}

test('renders a block region’s HTML with the nested regions that it includes', async () => {
	const { regions } = await readRegions(
		'<details>\n\n<div>foo</div>\n\n</details>\n'
	);
	const [region] = regions;

	expect(renderRegionHTML(region!, () => true).html).toBe(
		'<details>\n<div>foo</div>\n</details>'
	);
	expect(renderRegionHTML(region!, () => false).html).toBe(
		'<details>\n</details>'
	);
});

test('renders a block region’s HTML with included regions nested 10,000 deep', () => {
	const container = {};
	const regions = Array.from(
		{ length: 10_000 },
		(_, index) =>
			({
				ancestors: [],
				container,
				fragments: [{ index, source: '<div>', tokens: [] }],
				kind: 'block',
				regions: [],
			}) as unknown as Regions.Region
	);

	for (const [index, region] of regions.entries()) {
		region.regions = regions.slice(index + 1, index + 2);
	}

	expect(renderRegionHTML(regions[0]!, () => true).html).toBe(
		Array.from({ length: 10_000 }, () => '<div>').join('\n')
	);
});

test('renders the HTML of a block region with 200,000 fragments', () => {
	const region = {
		ancestors: [],
		fragments: Array.from({ length: 200_000 }, (_, index) => ({
			index,
			source: '<div>',
			tokens: [],
		})),
		kind: 'block',
		regions: [],
	} as unknown as Regions.Region;

	expect(renderRegionHTML(region, () => true).html).toBe(
		Array.from({ length: 200_000 }, () => '<div>').join('\n')
	);
});

test('renders a region’s HTML inside the raw elements open around it', async () => {
	const { regions } = await readRegions(
		'<div>\n\n> <p>foo<br>bar</p>\n\n</div>\n'
	);
	const [region] = regions[0]!.regions;

	expect(renderRegionHTML(region!, () => true).html).toBe(
		'<div><p>foo<br>bar</p>'
	);
});

test('maps points in a region’s HTML back to the Markdown source', async () => {
	const { document, regions } = await readRegions(
		'<div>\n\n> <p>Before<br>After</p>\n\n</div>\n'
	);
	const [region] = regions[0]!.regions;
	const regionHTML = renderRegionHTML(region!, () => true);

	expect(
		locateHTMLOffset(regionHTML, { column: 1, line: 1 }, document)
	).toStrictEqual({ column: 3, line: 3, offset: 9 });
	expect(
		locateHTMLOffset(regionHTML, { column: 9, line: 1 }, document)
	).toStrictEqual({ column: 6, line: 3, offset: 12 });
	expect(
		locateHTMLOffset(regionHTML, { column: 19, line: 1 }, document)
	).toStrictEqual({ column: 16, line: 3, offset: 22 });
});

test('maps HTML positions back to Markdown after layout changes a fragment’s length', async () => {
	const input = '> <p>foo<br>\n> bar <span>baz</span></p>\n';
	const { document, regions } = await readRegions(input);
	const [region] = regions;

	region!.fragments[0]!.node.value =
		'<p>foo<br />\n  bar <span>baz</span></p>';
	const regionHTML = renderRegionHTML(region!, () => true);

	expect(regionHTML.html).toBe('<p>foo<br>\nbar <span>baz</span></p>');
	expect(
		locateHTMLOffset(regionHTML, { column: 5, line: 2 }, document)
	).toStrictEqual({ column: 7, line: 2, offset: input.indexOf('<span>') });
});
