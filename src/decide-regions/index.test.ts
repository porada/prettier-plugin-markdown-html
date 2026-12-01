import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, test } from 'vite-plus/test';
import decideRegions, {
	findRegionAt,
	isRejected,
	listContainerAncestors,
	listNotices,
	listRegions,
	listRejectedNodes,
} from './index.ts';

async function parseMarkdown(markdown: string): Promise<AST.RootNode> {
	return (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
}

async function decideMarkdown(
	markdown: string
): Promise<Awaited<ReturnType<typeof decideRegions>>> {
	return decideRegions(await parseMarkdown(markdown), {
		originalText: markdown,
	} as ParserOptions);
}

test('lists the HTML of rejected regions, including nested regions', async () => {
	const decisions = await decideMarkdown(
		'<details><span>\n\nfoo <b>bar</b>\n\n</details>\n\n<p>baz</p>\n'
	);
	const [outer, nested] = listRegions(decisions);

	expect(isRejected(decisions, outer!)).toBe(true);
	expect(isRejected(decisions, nested!)).toBe(true);
	expect(
		[...listRejectedNodes(decisions)].map(
			(node) => (node as AST.HTMLNode).value
		)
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

test('finds the innermost region around a point', async () => {
	const decisions = await decideMarkdown(
		'<div>\n\nfoo <b>bar</b>\n\n</div>\n'
	);
	const [outer, inline] = listRegions(decisions);

	expect(
		findRegionAt(decisions.documentRegions.regions, { column: 5, line: 3 })
	).toBe(inline);
	expect(
		findRegionAt(decisions.documentRegions.regions, { column: 1, line: 1 })
	).toBe(outer);
	expect(
		findRegionAt(decisions.documentRegions.regions, { column: 1, line: 7 })
	).toBeUndefined();
});

test('names the raw elements open around a Markdown container', async () => {
	const root = await parseMarkdown('<div>\n\n> <p>foo</p>\n\n</div>\n');
	const decisions = await decideRegions(root, {
		originalText: '<div>\n\n> <p>foo</p>\n\n</div>\n',
	} as ParserOptions);

	expect(listContainerAncestors(decisions, root.children[1]!)).toStrictEqual([
		'div',
	]);
	expect(listContainerAncestors(decisions, root)).toStrictEqual([]);
});
