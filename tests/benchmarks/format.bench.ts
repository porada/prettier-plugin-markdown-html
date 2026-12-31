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
import TEST_MARKDOWN_PROJECT from './fixtures/project.md?raw';
import TEST_MARKDOWN_REJECTED from './fixtures/rejected.md?raw';

type FormatResult = Awaited<ReturnType<typeof formatWithNotices>>;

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

function repeat(text: string, count: number, separator = ''): string {
	return Array.from({ length: count }, (_, index) =>
		text.replaceAll('INDEX', String(index + 1))
	).join(separator);
}

function listWithFootnote(imageCount: number): string {
	const images = repeat(
		"<img src='step-INDEX.png'> Read the guide.",
		imageCount,
		'\n\n    '
	);

	return `- ${images}\n\n    # Install\n\n    [^1]: Run the installer from an empty directory and follow the instructions for your operating system.\n`;
}

async function checkBaseline(
	input: string,
	options: Options,
	result: FormatResult
): Promise<Options | undefined> {
	if (!baseline) {
		return;
	}

	const previous = { ...options, plugins: [baseline] };
	const expectedResult = await formatWithNotices(input, previous);

	expect(result).toStrictEqual(expectedResult);

	return previous;
}

async function measure(
	bench: Bench,
	input: string,
	options: Options,
	result: FormatResult
): Promise<void> {
	const previous = await checkBaseline(input, options, result);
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
	const settings = {
		iterations: 8,
		time: 500,
		warmupIterations: 2,
		warmupTime: 125,
	};

	if (!previous) {
		const { latency } = await candidate.run(settings);

		console.info(`Median ${latency.p50.toFixed(3)} ms`);
		return;
	}

	const reference = bench('baseline', async () => format(input, previous));

	// Vitest times one build at a time, so the order can skew the results.
	for (const [first, second] of [
		[reference, candidate],
		[candidate, reference],
	] as const) {
		const results = await bench.compare(first, second, settings);
		const before = results.get('baseline').latency.p50;
		const after = results.get('current').latency.p50;
		const delta = (after / before - 1) * 100;

		console.info(
			`Median (${first.name} first)  baseline ${before.toFixed(3)} ms → current ${after.toFixed(3)} ms (${delta.toFixed(1)}%)`
		);
	}
}

const readmeWithBadge = TEST_MARKDOWN_PROJECT.replace(
	'![Build passing](https://example.com/build.svg)',
	"<img src='https://example.com/build.svg' alt='Build passing' />"
);

const readmeWithHTML = readmeWithBadge
	.replace('`Enter`', "<kbd class='key'>Enter</kbd>")
	.replace('**Export**', "<strong class='button'>Export</strong>")
	.replace('**Save Preset**', "<strong class='button'>Save Preset</strong>")
	.replace('`Esc`', "<kbd class='key'>Esc</kbd>");

/* oxlint-disable-next-line vitest/consistent-each-for */
test.for([
	{
		name: 'formats a README without raw HTML',
		source: TEST_MARKDOWN_PROJECT,
		regions: 0,
	},
	{
		name: 'formats a README with one HTML region',
		source: readmeWithBadge,
		regions: 1,
	},
	{
		name: 'formats a README with five HTML regions',
		source: readmeWithHTML,
		regions: 5,
	},
	{
		name: 'preserves a README with five HTML regions on the second pass',
		source: readmeWithHTML,
		regions: 5,
		formatted: true,
	},
	{
		name: 'matches plain Prettier on the second pass over an ordered list with inline tags',
		source: repeat(
			"1. Press <kbd title='Step INDEX'>Enter</kbd> to continue.\n",
			40
		),
		regions: 40,
		formatted: true,
		proseWrap: 'always' as const,
	},
])('$name', async ({ formatted, proseWrap, regions, source }, { bench }) => {
	const plainOptions = { ...FORMAT_OPTIONS, proseWrap };
	const options = { ...plainOptions, plugins: [current] };

	// Each region has one opening tag, and only the attribute quotes change.
	const output = source.replaceAll(/='([^']+)'/g, '="$1"');
	const first = await formatWithNotices(source, options);

	expect(source.match(/<\w+ [\w-]+='/g) ?? []).toHaveLength(regions);
	expect(first).toStrictEqual({ notices: [], output });

	if (!formatted) {
		await measure(bench, source, options, first);
		return;
	}

	// The second pass alone can’t show whether the plugin skipped the HTML.
	await checkBaseline(source, options, first);
	const second = await formatWithNotices(output, options);

	expect(second).toStrictEqual(first);
	expect(second.output).toBe(await format(output, plainOptions));

	await measure(bench, output, options, second);
});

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
	const failures = repeat('<!-- Comment INDEX --> <b  >foo</b>\n\n', 40);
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
	const input = repeat(
		"<img\n  src='image-INDEX.png'>\n\nfoo <b   title='item-INDEX'>baz</b>\n\n",
		20
	);
	const options = { ...FORMAT_OPTIONS, plugins: [current] };
	const result = await formatWithNotices(input, options);
	const plain = await format(input, FORMAT_OPTIONS);

	// The plugin summarizes all notices after the first five.
	expect(result.notices).toHaveLength(6);
	expect(result.output).toBe(
		plain.replaceAll(/<b {3}title='(item-\d+)'>/g, '<b title="$1">')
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
		input: repeat(
			"- [ ] Read <b  title='foo-INDEX'>one</b> and <i  title='bar-INDEX'>two</i> before <kbd  title='baz-INDEX'>Enter</kbd>.\n",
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
