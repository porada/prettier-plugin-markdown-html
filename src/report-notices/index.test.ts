import type { Notice } from '../decide-regions/index.ts';
import { assert, expect, onTestFinished, test, vi } from 'vite-plus/test';
import reportNotices from './index.ts';

const POSITION = { column: 2, line: 3, offset: 10 };

test.each<Notice>([
	{ kind: 'input', position: POSITION },
	{ kind: 'nesting', position: POSITION },
	{ kind: 'open-elements', position: POSITION },
	{ kind: 'unsafe-layout', position: POSITION },
	{
		cause: new SyntaxError('Foo'),
		kind: 'unformattable',
		position: POSITION,
	},
])('reports a notice for a $kind rejection', (problem) => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	reportNotices([{ problem }], {});

	expect(warn).toHaveBeenCalledTimes(1);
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

test.each([
	{ count: 6, remaining: 1 },
	{ count: 8, remaining: 3 },
])('counts the overflow from $count notices', ({ count, remaining }) => {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});
	const notices = Array.from({ length: count }, (_, index) => ({
		problem: {
			kind: 'input' as const,
			position: { column: 1, line: index + 1 },
		},
	}));
	const filepath = 'foo.md';

	reportNotices(notices, { filepath });

	expect(warn).toHaveBeenCalledTimes(6);
	expect(
		warn.mock.calls
			.slice(0, 5)
			.map(([message]) =>
				typeof message === 'string'
					? /\(\d+:\d+\)/.exec(message)?.[0]
					: undefined
			)
	).toStrictEqual(['(1:1)', '(2:1)', '(3:1)', '(4:1)', '(5:1)']);
	expect(warn).toHaveBeenLastCalledWith(
		expect.stringMatching(new RegExp(String.raw`\b${remaining}\b`))
	);
	expect(warn).toHaveBeenLastCalledWith(expect.stringContaining(filepath));
});

test.each([
	{ cause: new SyntaxError('Foo'), kind: 'unformattable' },
	{ cause: new TypeError('Foo'), kind: 'unsafe-layout' },
] as const)(
	'throws the first $kind rejection when `PRETTIER_DEBUG` is set',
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
