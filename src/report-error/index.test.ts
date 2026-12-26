import type { AST } from '../types/index.ts';
import { assert, expect, test } from 'vite-plus/test';
import {
	describeFormatterError,
	getFormatterFailure,
	getLayoutNode,
	reportFormatterFailure,
	reportUnsafeLayout,
} from './index.ts';

test('identifies the node of an attributed layout failure', () => {
	const node: AST.HTMLNode = {
		position: {
			end: { column: 7, line: 3 },
			start: { column: 2, line: 3 },
		},
		type: 'html',
		value: '<br/>',
	};
	let result: unknown;

	try {
		reportUnsafeLayout(node);
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(result, Error);

	expect(getLayoutNode(result)).toBe(node);
	expect(getFormatterFailure(result)).toBeUndefined();
	expect(result).toHaveProperty('loc.start', { column: 2, line: 3 });
});

test('keeps the formatter’s error as the cause', () => {
	const cause = new SyntaxError('Foo');
	let result: unknown;

	try {
		reportFormatterFailure({ cause });
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(result, SyntaxError);

	expect(getFormatterFailure(result)).toBe(result);
	expect(getFormatterFailure(new Error('Bar'))).toBeUndefined();
	expect(result.cause).toBe(cause);
});

test('keeps a formatter failure thrown as a string', () => {
	let result: unknown;

	try {
		reportFormatterFailure({ cause: 'Foo (1:2)\nBar' });
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(result, Error);

	expect(getFormatterFailure(result)).toBe(result);
	expect(result.cause).toBe('Foo (1:2)\nBar');
});

test('removes fragment coordinates and code frames from formatter diagnostics', () => {
	const codeFrame = '> 1 | bar\n    |  ^';
	const cause = Object.assign(new SyntaxError(`Foo (1:2)\n${codeFrame}`), {
		codeFrame,
	});

	expect(describeFormatterError(cause)).toBe('Foo');
	expect(describeFormatterError(new SyntaxError(cause.message))).toBe('Foo');
	expect(describeFormatterError('Foo (1:2)\nBar')).toBe('Foo\nBar');
});
