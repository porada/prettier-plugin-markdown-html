import type { AST } from '../types/index.d.ts';
import { expect, test } from 'vite-plus/test';
import {
	readHTMLBlockText,
	readLinesFromContentEdge,
	recordHTMLBlockText,
} from './index.ts';

function createNode(type: string, start: number, end: number): AST.Node {
	return {
		position: {
			end: { column: 1, line: 1, offset: end },
			start: { column: 1, line: 1, offset: start },
		},
		type,
	};
}

test('removes container prefixes from continuation lines', () => {
	const source = '> - foo\n>   bar\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 4, 15),
		[createNode('blockquote', 0, 15), createNode('listItem', 2, 15)]
	);

	expect(result).toStrictEqual([
		{ hasPrefixes: true, text: 'foo' },
		{ hasPrefixes: true, text: 'bar' },
	]);
});

test('removes the indentation before list markers from continuation lines', () => {
	const source = '- > foo\n  >   - bar\n  >       baz\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 16, 33),
		[
			createNode('listItem', 0, 33),
			createNode('blockquote', 2, 33),
			createNode('listItem', 14, 33),
		]
	);

	expect(result).toStrictEqual([
		{ hasPrefixes: true, text: 'bar' },
		{ hasPrefixes: true, text: '  baz' },
	]);
});

test('preserves the remaining tab columns at a list item’s content edge', () => {
	const source = '- foo\n\n\t  bar\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 10, 13),
		[createNode('listItem', 0, 13)]
	);

	expect(result).toStrictEqual([{ hasPrefixes: true, text: '    bar' }]);
});

test('starts list item content one column after markers before indented code', () => {
	const source = '-     foo\n\n  bar\n     baz\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 13, 25),
		[createNode('listItem', 0, 25)]
	);

	expect(result).toStrictEqual([
		{ hasPrefixes: true, text: 'bar' },
		{ hasPrefixes: true, text: '   baz' },
	]);
});

test('starts list item content one column after markers on otherwise blank lines', () => {
	const source = '-   \n  foo\n   bar\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 7, 17),
		[createNode('listItem', 0, 17)]
	);

	expect(result).toStrictEqual([
		{ hasPrefixes: true, text: 'foo' },
		{ hasPrefixes: true, text: ' bar' },
	]);
});

test('marks lazy continuation lines in block quotes and preserves their indentation', () => {
	const source = '> foo\n  bar\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 2, 11),
		[createNode('blockquote', 0, 11)]
	);

	expect(result).toStrictEqual([
		{ hasPrefixes: true, text: 'foo' },
		{ hasPrefixes: false, text: '  bar' },
	]);
});

test('marks lazy continuation lines in list items and preserves their indentation', () => {
	const source = '  1) foo\n    bar\n';

	const result = readLinesFromContentEdge(
		source,
		createNode('paragraph', 5, 16),
		[createNode('listItem', 2, 16)]
	);

	expect(result).toStrictEqual([
		{ hasPrefixes: true, text: 'foo' },
		{ hasPrefixes: false, text: '    bar' },
	]);
});

test('expands indentation tabs at their original columns', () => {
	const source = '- foo\n\n  \t\tbar\n';
	const end = source.length - 1;
	const node = createNode('code', 11, end);
	const containers = [createNode('listItem', 0, end)];

	expect(readLinesFromContentEdge(source, node, containers)).toStrictEqual([
		{ hasPrefixes: true, text: '      bar' },
	]);
});

test('expands only indentation tabs in a block quote inside a list item', () => {
	const source = '- > foo\n\t>\tbar\tbaz\n';
	const end = source.length - 1;

	expect(
		readLinesFromContentEdge(source, createNode('paragraph', 4, end), [
			createNode('listItem', 0, end),
			createNode('blockquote', 2, end),
		])
	).toStrictEqual([
		{ hasPrefixes: true, text: 'foo' },
		{ hasPrefixes: true, text: '  bar\tbaz' },
	]);
});

test('reads from the start of the line when a list item lacks a position and marker', () => {
	expect(
		readLinesFromContentEdge('foo', createNode('paragraph', 0, 3), [
			{ type: 'listItem' },
		])
	).toStrictEqual([{ hasPrefixes: true, text: 'foo' }]);
});

test('returns `undefined` when the node has no source position', () => {
	expect(readLinesFromContentEdge('foo', {}, [])).toBeUndefined();
});

test('reads recorded HTML with indentation expanded', () => {
	const source = '- foo\n\n  \t<!-- bar -->\n  \t<!-- baz -->\n';
	const node = {
		...createNode('html', 9, 38),
		value: '\t<!-- bar -->\n\t<!-- baz -->',
	} as AST.HTMLNode;

	recordHTMLBlockText(source, node, [createNode('listItem', 0, 38)]);

	expect(readHTMLBlockText(node)).toBe('  <!-- bar -->\n  <!-- baz -->');
});

test('falls back to the node value for a copy of a recorded HTML block', () => {
	const source = '> \t<div>foo</div>';
	const node = {
		...createNode('html', 3, source.length),
		value: '\t<div>foo</div>',
	} as AST.HTMLNode;
	const unrecorded = { ...node };

	recordHTMLBlockText(source, node, [
		createNode('blockquote', 0, source.length),
	]);

	expect(readHTMLBlockText(unrecorded)).toBe('\t<div>foo</div>');
});

test('falls back to the node value when the HTML block has no source position', () => {
	const node: AST.HTMLNode = { type: 'html', value: '<div>foo</div>' };

	recordHTMLBlockText('<div>bar</div>', node, []);

	expect(readHTMLBlockText(node)).toBe('<div>foo</div>');
});
