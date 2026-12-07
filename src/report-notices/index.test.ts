import { assert, expect, onTestFinished, test, vi } from 'vite-plus/test';
import reportNotices from './index.ts';

const POSITION = { column: 2, line: 3, offset: 10 };

function createInputNotices(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		problem: {
			kind: 'input' as const,
			position: { column: 1, line: index + 1 },
		},
	}));
}

test('reports a notice for each kind of rejection', () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	reportNotices(
		[
			{ problem: { kind: 'input', position: { column: 1, line: 1 } } },
			{ problem: { kind: 'nesting', position: { column: 1, line: 2 } } },
			{
				problem: {
					kind: 'open-elements',
					position: { column: 1, line: 3 },
				},
			},
			{
				problem: {
					cause: new SyntaxError('Foo'),
					kind: 'unformattable',
					position: { column: 1, line: 4 },
				},
			},
			{
				problem: {
					cause: new TypeError('Bar'),
					kind: 'unsafe-layout',
					position: { column: 1, line: 5 },
				},
			},
		],
		{ filepath: 'foo.md' }
	);

	expect(warn.mock.calls).toMatchInlineSnapshot(`
		[
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (1:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (2:1). The Markdown syntax tree is more than 100 levels deep.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (3:1). More than 100 HTML elements remain open after this block.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (4:1). Prettier couldn’t format the HTML:

		Foo",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (5:1). The plugin couldn’t verify the formatted Markdown layout.",
		  ],
		]
	`);
});

test('reports nothing without rejected regions', () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	reportNotices([], {});

	expect(warn).not.toHaveBeenCalled();
});

test('lists all five notices without an overflow count', () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});
	const notice = { problem: { kind: 'input' as const, position: POSITION } };
	reportNotices([notice], {});
	const [individualNotice] = warn.mock.calls;
	warn.mockClear();

	reportNotices(
		Array.from({ length: 5 }, () => notice),
		{}
	);

	expect(warn.mock.calls).toStrictEqual(
		Array.from({ length: 5 }, () => individualNotice)
	);
});

test('counts one notice beyond the first five as a single region', () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	reportNotices(createInputNotices(6), { filepath: 'foo.md' });

	expect(warn.mock.calls).toMatchInlineSnapshot(`
		[
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (1:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (2:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (3:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (4:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (5:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\`. 1 more region.",
		  ],
		]
	`);
});

test('counts several notices beyond the first five as regions', () => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	reportNotices(createInputNotices(8), { filepath: 'foo.md' });

	expect(warn.mock.calls).toMatchInlineSnapshot(`
		[
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (1:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (2:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (3:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (4:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\` (5:1). The plugin can’t format this markup in its Markdown context.",
		  ],
		  [
		    "[prettier-plugin-markdown-html] Skipped HTML formatting in \`foo.md\`. 3 more regions.",
		  ],
		]
	`);
});

test.each([
	{ cause: new SyntaxError('Foo'), kind: 'unformattable' },
	{ cause: new TypeError('Foo'), kind: 'unsafe-layout' },
] as const)(
	'throws the first `$kind` rejection when `PRETTIER_DEBUG` is set',
	(problem) => {
		vi.stubEnv('PRETTIER_DEBUG', 'true');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
		onTestFinished(() => {
			warn.mockRestore();
		});
		let result: unknown;

		try {
			reportNotices(
				[
					{ problem: { ...problem, position: POSITION } },
					{
						problem: {
							kind: 'input',
							position: { column: 1, line: 5 },
						},
					},
				],
				{}
			);
		} catch (error: unknown) {
			result = error;
		}

		assert.instanceOf(result, Error);

		expect(result.cause).toBe(problem.cause);
		expect(result).toHaveProperty('loc.start', { column: 2, line: 3 });
		expect(warn).not.toHaveBeenCalled();
	}
);
