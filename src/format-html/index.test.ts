import { format } from 'prettier';
import * as pluginHTML from 'prettier/plugins/html';
import { assert, expect, test, vi } from 'vite-plus/test';
import createHTMLFormatter, {
	checkFormattedHTML,
	trimHTMLWhitespace,
	usesNativeHTML,
} from './index.ts';

vi.mock(import('prettier'), async (importActual) => {
	const actual = await importActual();

	return {
		...actual,
		format: vi.fn(async (text: string) => {
			await Promise.resolve();
			return text;
		}),
	};
});

test('formats HTML', async () => {
	const output = await createHTMLFormatter()('foo');

	expect(output).toBe('foo');
	expect(format).toHaveBeenCalledExactlyOnceWith('foo', {
		endOfLine: 'lf',
		filepath: undefined,
		parser: 'html',
		plugins: [pluginHTML],
	});
});

test('overrides line endings, appends plugins, and omits parser options', async () => {
	const formatHTML = createHTMLFormatter({
		checkIgnorePragma: true,
		endOfLine: 'crlf',
		plugins: ['prettier-plugin-bar'],
		printer: vi.fn(),
	});
	const output = await formatHTML('foo');

	expect(output).toBe('foo');
	expect(format).toHaveBeenCalledExactlyOnceWith('foo', {
		endOfLine: 'lf',
		filepath: undefined,
		parser: 'html',
		plugins: [pluginHTML, 'prettier-plugin-bar'],
	});
});

test('passes the Markdown file path', async () => {
	const formatHTML = createHTMLFormatter({ filepath: 'foo/bar.md' });
	const output = await formatHTML('foo');

	expect(output).toBe('foo');
	expect(format).toHaveBeenCalledExactlyOnceWith('foo', {
		endOfLine: 'lf',
		filepath: 'foo/bar.md',
		parser: 'html',
		plugins: [pluginHTML],
	});
});

test('removes HTML extensions from file paths', async () => {
	const formatHTML = createHTMLFormatter({ filepath: 'foo/bar.htm.html' });
	const output = await formatHTML('foo');

	expect(output).toBe('foo');
	expect(format).toHaveBeenCalledExactlyOnceWith('foo', {
		endOfLine: 'lf',
		filepath: 'foo/bar',
		parser: 'html',
		plugins: [pluginHTML],
	});
});

test('keeps non-ASCII whitespace at the ends of formatted HTML', async () => {
	const output = await createHTMLFormatter()(
		'\t\n\f\r \u00A0foo\u3000\t\n\f\r '
	);

	expect(output).toBe('\u00A0foo\u3000');
});

test('trims only HTML whitespace', () => {
	expect(trimHTMLWhitespace(' \u000Bfoo\uFEFF\n')).toBe('\u000Bfoo\uFEFF');
	expect(trimHTMLWhitespace('\t\n\f\r ')).toBe('');
});

test('allows native HTML registrations and excludes unresolved plugins', () => {
	expect(usesNativeHTML({})).toBe(true);
	expect(usesNativeHTML({ plugins: [pluginHTML] })).toBe(true);
	expect(usesNativeHTML({ plugins: ['prettier-plugin-foo'] })).toBe(false);
	expect(usesNativeHTML({ plugins: [new URL('file:///foo.mjs')] })).toBe(
		false
	);
});

test('preserves the parser error when formatted HTML is invalid', async () => {
	let result: unknown;

	try {
		await checkFormattedHTML('<p></span></p>');
	} catch (error: unknown) {
		result = error;
	}

	assert.instanceOf(result, SyntaxError);

	expect(result.cause).toBeInstanceOf(SyntaxError);
});
