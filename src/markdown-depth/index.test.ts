import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, test } from 'vite-plus/test';
import findNodeBeyondDepth from './index.ts';

function createChain(depth: number): { leaf: AST.Node; root: AST.Node } {
	const leaf: AST.Node = { type: 'text', value: 'foo' };
	let root = leaf;

	for (let level = 1; level < depth; level++) {
		root = { children: [root], type: 'blockquote' };
	}

	return { leaf, root };
}

test('finds no node in a tree as deep as the limit', () => {
	const { root } = createChain(3);

	expect(findNodeBeyondDepth(root, 3)).toBeUndefined();
});

test('counts the root and the leaf as levels', () => {
	const { leaf, root } = createChain(4);

	expect(findNodeBeyondDepth(root, 3)).toBe(leaf);
});

test('counts a list and its item as two levels in the parsed tree', async () => {
	const input = '> - - - *hello*\n';
	const root = (await pluginMarkdown.parsers.markdown.parse(input, {
		originalText: input,
	} as unknown as ParserOptions)) as AST.Node;

	expect(findNodeBeyondDepth(root, 11)).toBeUndefined();
	expect(findNodeBeyondDepth(root, 10)).toMatchObject({
		type: 'text',
		value: 'hello',
	});
});

test('finds the first node beyond the limit in source order', () => {
	const first: AST.Node = { type: 'text', value: 'foo' };
	const second: AST.Node = { type: 'text', value: 'bar' };
	const root: AST.Node = {
		children: [
			{ type: 'thematicBreak' },
			{ children: [first], type: 'emphasis' },
			{ children: [second], type: 'emphasis' },
		],
		type: 'root',
	};

	expect(findNodeBeyondDepth(root, 2)).toBe(first);
});

test('measures a tree deeper than recursion allows', () => {
	const { leaf, root } = createChain(1_000_000);

	expect(findNodeBeyondDepth(root, 999_999)).toBe(leaf);
});
