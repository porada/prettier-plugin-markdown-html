import type { Options, Plugin } from 'prettier';
import type { Bench } from 'vite-plus/test';
import { format } from 'prettier';
import { expect, onTestFinished, test } from 'vite-plus/test';
import * as current from '../../dist/index.mjs';
import formatWithNotices from '../utilities/format-with-notices.ts';
import TEST_MARKDOWN_BLOCKS from './fixtures/blocks.md?raw';
import TEST_MARKDOWN_INLINE from './fixtures/inline.md?raw';
import TEST_MARKDOWN_MIXED from './fixtures/mixed.md?raw';
import TEST_MARKDOWN_NESTED from './fixtures/nested.md?raw';
import TEST_MARKDOWN_PLAIN from './fixtures/plain.md?raw';
import TEST_MARKDOWN_REJECTED from './fixtures/rejected.md?raw';

const baselinePath: string | undefined = import.meta.env.BENCHMARK_BASELINE;

const baseline: Plugin | undefined =
	baselinePath === undefined
		? undefined
		: await import(/* @vite-ignore */ baselinePath);

const FORMAT_OPTIONS = {
	parser: 'markdown',
	printWidth: 80,
	tabWidth: 4,
};

function listWithFootnote(imageCount: number): string {
	const images = Array.from(
		{ length: imageCount },
		() => "<img src='install.png'> Read the guide."
	).join('\n\n    ');

	return `- ${images}\n\n    # Install\n\n    [^1]: Run the installer from an empty directory and follow the instructions for your operating system.\n`;
}

async function measure(
	bench: Bench,
	input: string,
	options: Options,
	result: Awaited<ReturnType<typeof formatWithNotices>>
): Promise<void> {
	const previous = baseline && {
		...options,
		plugins: [baseline],
	};

	if (previous) {
		const expectedResult = await formatWithNotices(input, previous);

		/* oxlint-disable-next-line vitest/no-conditional-expect */
		expect(result).toStrictEqual(expectedResult);
	}

	const notices = new Set(result.notices.map(([message]) => message));

	if (notices.size > 0) {
		// Avoid printing or recording the expected warning on every iteration.
		const { warn } = console;

		console.warn = (...args: unknown[]) => {
			if (args.length !== 1 || !notices.has(args[0])) {
				warn(...args);
			}
		};

		onTestFinished(() => {
			console.warn = warn;
		});
	}

	const candidate = bench('current', async () => format(input, options));

	if (!previous) {
		const { latency } = await candidate.run();

		console.info(`Median ${latency.p50.toFixed(3)} ms`);
		return;
	}

	const reference = bench('baseline', async () => format(input, previous));

	// Vitest times one build at a time, so the order can skew the results.
	for (const [first, second] of [
		[reference, candidate],
		[candidate, reference],
	] as const) {
		const results = await bench.compare(first, second, {
			time: 500,
			warmupTime: 125,
		});
		const before = results.get('baseline').latency.p50;
		const after = results.get('current').latency.p50;
		const delta = (after / before - 1) * 100;

		console.info(
			`Median (${first.name} first)  baseline ${before.toFixed(3)} ms → current ${after.toFixed(3)} ms (${delta.toFixed(1)}%)`
		);
	}
}

/* oxlint-disable-next-line vitest/consistent-each-for */
test.for([
	{
		name: 'Markdown without HTML',
		input: TEST_MARKDOWN_PLAIN,
		notices: 0,
	},
	{
		name: 'Markdown inside a fenced code block',
		input: `~~~md\n${TEST_MARKDOWN_MIXED}\n~~~\n`,
		notices: 0,
	},
	{
		name: 'a paragraph with rejected HTML',
		input: TEST_MARKDOWN_REJECTED,
		notices: 1,
	},
	{
		name: 'a heading before a hidden definition',
		input: '- 1. foo  \n=\n\n     [guide]:\f/u\n\n\t<br>\n',
		notices: 1,
	},
	{
		name: 'nested ordered lists that realign',
		input: '1. - foo\n2. > 1. <p   >bar baz</p>\n',
		notices: 1,
		printWidth: 24,
		proseWrap: 'always' as const,
		tabWidth: 5,
	},
	{
		name: 'unchanged inline tags in an ordered list',
		input: '1. Press <kbd>Enter</kbd> to continue.\n'.repeat(40),
		notices: 0,
		proseWrap: 'always' as const,
	},
	{
		name: 'an inline tag in an ordered list that realigns',
		input: '1. - a\n2. <br> [x]\n\n[x]: /u\n',
		notices: 1,
		printWidth: 13,
		proseWrap: 'always' as const,
	},
	{
		name: 'a shorter image tag in a list that becomes loose',
		input: "- <img src='guide.png'      alt=''> Read more\n- # Guide\n  ***\n\n  [guide]: /guide\n",
		notices: 1,
		printWidth: 37,
		proseWrap: 'always' as const,
	},
	{
		name: 'a task whose image can create a link definition',
		input: "- [ ] [guide]: /guide <img src='guide.png' alt='Installation instructions for the application'> Install\n- [guide]\n",
		notices: 1,
		proseWrap: 'always' as const,
	},
	{
		name: 'a task whose comment can hide a link definition',
		input: '- {{x}}\n  2. Build\n  2. [ ] Test\n     <!-- Comment -->\n  2. [r]: /docs\n\nSee [r].\n',
		notices: 1,
	},
])(
	'matches plain Prettier for $name',
	async ({ input, name: _name, notices, ...settings }, { bench }) => {
		const plainOptions = { ...FORMAT_OPTIONS, ...settings };
		const options = { ...plainOptions, plugins: [current] };
		const result = await formatWithNotices(input, options);

		expect(result.notices).toHaveLength(notices);
		expect(result.output).toBe(await format(input, plainOptions));

		await measure(bench, input, options, result);
	}
);

test('formats a block after independent block failures', async ({ bench }) => {
	const failures = '<!-- Comment --> <b  >foo</b>\n\n'.repeat(40);
	const input = `${failures}<div class='bar'>baz</div>\n`;
	const options = { ...FORMAT_OPTIONS, plugins: [current] };
	const result = await formatWithNotices(input, options);

	expect(result.notices).toHaveLength(6);
	expect(result.output).toBe(input.replace("'bar'", '"bar"'));

	await measure(bench, input, options, result);
});

test('formats an independent block beside two rejected block boundaries', async ({
	bench,
}) => {
	const input =
		"<p class='foo'>bar</p>\n\n<script>const baz = \"</pre>\";</script>\n\n<!-- Comment --><div class='qux'>quux</div>\n<!-- prettier-ignore -->\n";
	const options = { ...FORMAT_OPTIONS, plugins: [current] };
	const result = await formatWithNotices(input, options);
	const plain = await format(input, FORMAT_OPTIONS);

	expect(result.notices).toHaveLength(2);
	expect(result.output).toBe(plain.replace("'foo'", '"foo"'));

	await measure(bench, input, options, result);
});

test('formats a preformatted block beside rejected list HTML', async ({
	bench,
}) => {
	const input =
		"1. <!-- Comment --><span>\n   text\n   <pre>bar</pre></span>\n   more\n2. next\n\n<pre   id='example'>foo\n\nbar</pre>\n";
	const options = { ...FORMAT_OPTIONS, plugins: [current] };
	const result = await formatWithNotices(input, options);
	const plain = await format(input, FORMAT_OPTIONS);

	expect(result.notices).toHaveLength(1);
	expect(result.output).toBe(
		plain.replace("<pre   id='example'>foo", '<pre id="example">\nfoo')
	);

	await measure(bench, input, options, result);
});

test('formats inline tags between rejected images', async ({ bench }) => {
	const input =
		"<img\n  src='foo'>\n\nfoo <b   title='bar'>baz</b>\n\n".repeat(20);
	const options = { ...FORMAT_OPTIONS, plugins: [current] };
	const result = await formatWithNotices(input, options);
	const plain = await format(input, FORMAT_OPTIONS);

	// The plugin summarizes all notices after the first five.
	expect(result.notices).toHaveLength(6);
	expect(result.output).toBe(
		plain.replaceAll("<b   title='bar'>", '<b title="bar">')
	);

	await measure(bench, input, options, result);
});

/* oxlint-disable-next-line vitest/consistent-each-for */
test.for([
	{
		name: 'a mix of Markdown and HTML',
		input: TEST_MARKDOWN_MIXED,
	},
	{
		name: 'several tags in unchecked task items',
		input: "- [ ] Read <b  title='foo'>one</b> and <i  title='bar'>two</i> before <kbd  title='baz'>Enter</kbd>.\n".repeat(
			12
		),
	},
	{
		name: 'a standalone image in an ordered list that realigns',
		input: "1. - a\n2. <img\n       src='guide.png'\n       alt='Guide'\n   />\n",
		proseWrap: 'always' as const,
	},
	{
		name: 'a leading image before a heading and a footnote that wraps',
		input: listWithFootnote(1),
		proseWrap: 'always' as const,
	},
	{
		name: 'repeated image paragraphs before a heading and a footnote that wraps',
		input: listWithFootnote(48),
		proseWrap: 'always' as const,
	},
	{
		name: 'leading images in a tight list with a link definition',
		input: "- <img src='guide.png'> Read the guide.\n- <img src='demo.png'> Try the demo.\n\n    [demo]: /demo\n",
		proseWrap: 'always' as const,
	},
	{
		name: 'a list paragraph followed by tab-indented HTML',
		input: "- Read the guide.\n\n\t<div class='note'>Details</div>\n",
	},
	{
		name: 'a nested list paragraph followed by tab-indented HTML',
		input: "10. 1. Read the guide.\n\n\t<div class='note'>Details</div>\n",
	},
	{
		name: 'independent HTML blocks',
		input: TEST_MARKDOWN_BLOCKS,
	},
	{
		name: 'inline tags in wrapped prose',
		input: TEST_MARKDOWN_INLINE,
		proseWrap: 'always' as const,
	},
	{
		name: 'nested HTML around Markdown',
		input: TEST_MARKDOWN_NESTED,
	},
])('formats $name', async ({ input, proseWrap }, { bench }) => {
	const options = { ...FORMAT_OPTIONS, plugins: [current], proseWrap };
	const result = await formatWithNotices(input, options);

	// Plain Prettier keeps at least one attribute per region in single quotes.
	const attributes = input.match(/[\w-]+='[^']+'/g);

	expect(result.notices).toStrictEqual([]);
	expect.assert(attributes);
	expect(result.output.match(/[\w-]+="[^"]+"/g)).toStrictEqual(
		attributes.map((attribute) => attribute.replaceAll("'", '"'))
	);

	await measure(bench, input, options, result);
});
