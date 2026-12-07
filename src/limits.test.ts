import type { Options, Plugin } from 'prettier';
import { format } from 'prettier';
import {
	parsers as markdownParsers,
	printers as markdownPrinters,
} from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import * as pluginMarkdownHTML from './index.ts';

async function formatWithNotices(
	input: string,
	options: Options
): Promise<{ notices: unknown[][]; output: string }> {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);

	try {
		const output = await format(input, options);

		return { notices: [...warn.mock.calls], output };
	} finally {
		warn.mockRestore();
	}
}

// Include the root, paragraph, and text node in the requested depth.
const NESTING_CASES = [
	{
		nest: (depth: number) => `${'> '.repeat(depth - 3)}foo\n`,
		nesting: 'block quotes',
	},
	{
		nest: (depth: number) =>
			`${'> '.repeat((depth - 3) % 2)}${'- '.repeat(Math.floor((depth - 3) / 2))}foo\n`,
		nesting: 'lists',
	},
	{
		nest: (depth: number) =>
			`${'*foo '.repeat(depth - 3)}bar${'*'.repeat(depth - 3)}\n`,
		nesting: 'emphasis',
	},
];

function nestInBlockQuotes(depth: number): string {
	return NESTING_CASES[0]!.nest(depth);
}

function quoteBeyondDepthLimit(markdown: string): string {
	return markdown.replaceAll(/^(?=[\s\S])/gmu, '> '.repeat(101));
}

// Use unformatted tags to tell whether rejection reaches the later HTML.
const LATER_HTML =
	'\n\nPara <b   class="x">ok</b>.\n\n<p   class=\'y\'>later</p>\n';

// Nest `div` elements in separate HTML blocks around the content. The marker
// starts a block quote or list item, and the prefix continues it.
function nestInHTMLBlocks(
	count: number,
	{
		attributes = '',
		content = 'foo',
		isClosed = true,
		marker = '',
		prefix = marker,
	}: {
		attributes?: string;
		content?: string;
		isClosed?: boolean;
		marker?: string;
		prefix?: string;
	} = {}
): string {
	const lines = [
		...Array.from({ length: count }, () => `<div${attributes}>`),
		content,
		...Array.from({ length: isClosed ? count : 0 }, () => '</div>'),
	];

	return lines
		.map(
			(line, index) =>
				`${index === 0 ? marker : prefix}${line}\n${prefix.trimEnd()}\n`
		)
		.join('');
}

function sliceBetween(text: string, start: string, end: string): string {
	return text.slice(text.indexOf(start), text.indexOf(end));
}

function openParagraphsInDiv(count: number, closingTag: string): string {
	return `<div   class="foo">\n${'<p>Item\n'.repeat(count)}<p>Line${closingTag}</p>\n\nText\n\n</div>\n\nOther <b   >bold</b>.\n`;
}

test.each(NESTING_CASES)(
	'formats HTML in a syntax tree 100 levels deep through $nesting',
	async ({ nest }) => {
		const input = `<div   class="foo">bar</div>\n\n${nest(100)}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const plainOutput = await format(input, { parser: 'markdown' });
		const expectedOutput = plainOutput.replace(
			'<div   class="foo">',
			'<div class="foo">'
		);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each(NESTING_CASES)(
	'leaves HTML to plain Prettier 101 levels deep through $nesting',
	async ({ nest }) => {
		const input = `<div   class="foo">bar</div>\n\n${nest(101)}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	}
);

test.each(['auto', 'off'] as const)(
	'prints front matter beyond the depth limit with `%s` embedded formatting',
	async (embeddedLanguageFormatting) => {
		const input = `---\ntitle:   foo\n---\n\n<div   class="bar">baz</div>\n\n${nestInBlockQuotes(101)}`;
		const baseline = {
			embeddedLanguageFormatting,
			parser: 'markdown' as const,
		};
		const options = { ...baseline, plugins: [pluginMarkdownHTML] };

		const expectedOutput = await format(input, baseline);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	}
);

test('reports nothing for embedded Markdown beyond the depth limit', async () => {
	const input = `<div   class="foo">bar</div>\n\n\`\`\`md\n${nestInBlockQuotes(101)}\`\`\`\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const plainOutput = await format(input, { parser: 'markdown' });
	const expectedOutput = plainOutput.replace(
		'<div   class="foo">',
		'<div class="foo">'
	);

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('reports nothing beyond the depth limit for a partial range', async () => {
	const input = `<div   class="foo">bar</div>\n\n${nestInBlockQuotes(101)}`;
	const range = { rangeEnd: 10, rangeStart: 0 };
	const options = {
		...range,
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, {
		...range,
		parser: 'markdown',
	});

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	expect(notices).toStrictEqual([]);
});

test.each([
	{ content: 'no HTML', head: '' },
	{ content: 'literal markup', head: '`<b   >foo</b>`\n\n' },
	{
		content: 'protected HTML',
		head: '<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\n',
	},
	{
		content: 'an ignore directive before Markdown',
		head: '<!-- prettier-ignore -->\nRead *this*.\n\n',
	},
	{
		content: 'HTML after an inline ignore comment',
		head: 'Press <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n',
	},
	{
		content: 'a range comment in a paragraph',
		head: 'Read <!-- prettier-ignore-end --> here.\n\n',
	},
	{
		content: 'protected HTML beside HTML after an inline ignore comment',
		head: '<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\nPress <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n',
	},
	{
		content: 'split HTML with an ignore comment',
		head: "<div class='download'><!-- prettier-ignore -->\n\nRead *this*.\n\n</div>\n\n",
	},
	{
		content: 'HTML nested in a region with an ignore comment',
		head: '<div><!-- prettier-ignore -->\n\n<p   class="foo">bar</p>\n\n> Press <kbd   >S</kbd> to save.\n\n</div>\n\n',
	},
	{
		content: 'split HTML in one ignored range',
		head: "<!-- prettier-ignore-start -->\n<div class='download'>\n\nRead *this*.\n\n</div>\n\n<!-- prettier-ignore-end -->\n\n",
	},
	{
		content: 'more than 100 open elements in one ignored range',
		head: `<!-- prettier-ignore-start -->\n${'<div>\n\n'.repeat(101)}${'</div>\n\n'.repeat(101)}<!-- prettier-ignore-end -->\n\n`,
	},
	{
		content: 'more than 100 open elements with an ignore comment',
		head: `<div><!-- prettier-ignore -->\n\n${'<div>\n\n'.repeat(100)}${'</div>\n\n'.repeat(101)}`,
	},
	{
		// The outer `div` holds no ignore comment of its own. The fallback region
		// covers the comment in the next `div`.
		content:
			'more than 100 open elements with an ignore comment in an inner element',
		head: `<div>\n\n<div><!-- prettier-ignore -->\n\n${'<div>\n\n'.repeat(100)}${'</div>\n\n'.repeat(102)}`,
	},
	{
		content: 'a range around an unclosed `div`',
		head: '<!-- prettier-ignore-start -->\n<div>\n\n<!-- prettier-ignore-end -->\n\nPlain prose.\n\n',
	},
	{
		// Prettier rejects `</br>`. Before correction, the later `</p>` closes
		// a different paragraph in the same block. The block quote stays inside
		// the paragraph with the ignore comment.
		content: 'HTML that corrections join to ignore comments',
		head: [
			'<div>',
			'',
			'<p>Draft<!-- prettier-ignore -->',
			'',
			'</div>',
			'',
			'<p>Line</br><p>Line</br><div></div>',
			'',
			'</p>',
			'',
			'> <div>',
			'>',
			'> <p>Draft<!-- prettier-ignore -->',
			'>',
			'> </div>',
			'>',
			'> <p>Line</br><p>Line</br><div></div>',
			'>',
			'> </p>',
			'',
			'',
		].join('\n'),
	},
])('reports nothing beyond the depth limit for $content', async ({ head }) => {
	const input = `${head}${nestInBlockQuotes(101)}`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		content: 'protected HTML beside independent HTML',
		head: '<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\nSee <a   href="#baz">baz</a>.\n\nPress <kbd   >S</kbd>.\n\n',
	},
	{
		content: 'split HTML with a directive before its opening block',
		head: "<!-- prettier-ignore -->\n<div class='download'>\n\nRead *this*.\n\n</div>\n\n",
	},
	{
		content: 'split HTML with a directive before each block',
		head: "<!-- prettier-ignore -->\n<div class='download'>\n\nRead *this*.\n\n<!-- prettier-ignore -->\n</div>\n\n",
	},
	{
		content: 'split HTML with an ignored range around each block',
		head: "<!-- prettier-ignore-start -->\n<div class='download'>\n\n<!-- prettier-ignore-end -->\n\nRead *this*.\n\n<!-- prettier-ignore-start -->\n</div>\n\n<!-- prettier-ignore-end -->\n\n",
	},
	{
		content: 'HTML around a nested region with an ignore comment',
		head: '<div   class="foo">\n\n<p><!-- prettier-ignore --><kbd   >S</kbd></p>\n\n</div>\n\n',
	},
	{
		content: 'HTML around a block quote with an ignore comment',
		head: '<div   class="foo">\n\n> Press <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n</div>\n\n',
	},
	{
		content: 'ignore comment text in an attribute',
		head: '<div title="<!-- prettier-ignore -->">bar</div>\n\n',
	},
	{
		content: 'ignore comment text in a script',
		head: '<script>\n<!-- prettier-ignore -->\n</script>\n\n',
	},
	{
		content: 'a range comment embedded in HTML',
		head: '<div><!-- prettier-ignore-start --><kbd   >S</kbd></div>\n\n',
	},
	{
		content: 'raw text that a paragraph leaves open',
		head: 'Run <script>\n\nfoo\n\n',
	},
	{
		content: 'more than 100 open elements',
		head: `${'<div>\n\n'.repeat(101)}${'</div>\n\n'.repeat(101)}`,
	},
])(
	'reports skipped HTML once beyond the depth limit for $content',
	async ({ head }) => {
		const input = `${head}${nestInBlockQuotes(101)}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });
		const expectedNotices = [
			[
				expect.stringContaining(
					'The Markdown syntax tree is more than 100 levels deep.'
				),
			],
		];

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
	}
);

test.each([
	...[
		{
			input: `<div><!-- prettier-ignore -->${LATER_HTML}`,
			shape: 'HTML after an ignored unclosed `div`',
		},
		{
			input: '<div>\n\n<section><!-- prettier-ignore -->\n\nPlain prose.\n',
			shape: 'an unclosed `div` around an ignored `section`',
		},
		{
			input: `<div   class="a">\n\n<section   class="b"><!-- prettier-ignore -->${LATER_HTML}`,
			shape: 'HTML after a `div` and an ignored `section`',
		},
		{
			input: `<div><!-- prettier-ignore -->\n\n<section>${LATER_HTML}`,
			shape: 'HTML after an ignored `div` and a `section`',
		},
		{
			input: `<div><!-- prettier-ignore --></div><!-- open${LATER_HTML}`,
			shape: 'HTML after an unfinished comment',
		},
		{
			input: '> <div><!-- prettier-ignore -->\n>\n> Para <b   class="x">ok</b>.\n\nAfter <i   class="z">x</i>.\n',
			shape: 'an ignored unclosed `div` in a block quote',
		},
		{
			input: '<div>\n\nPlain prose.\n',
			shape: 'prose after an unclosed `div`',
		},
		{
			input: '<div>\n\n<p   class="y"><!-- prettier-ignore -->x</p>\n',
			shape: 'ignored HTML after an unclosed `div`',
		},
		{
			input: `<!-- prettier-ignore -->\n<div>${LATER_HTML}`,
			shape: 'HTML after a directive-protected `div`',
		},
		{
			input: `<div>\n\n<span><!-- prettier-ignore --></span>${LATER_HTML}`,
			shape: 'HTML after a `div` and an ignored `span`',
		},
		{
			input: `Para <!-- prettier-ignore --> with <pre>${LATER_HTML}`,
			shape: 'HTML after an ignored paragraph opening `pre`',
		},
		{
			input: 'Para with <pre>\n',
			shape: 'a paragraph opening `pre`',
		},
		{
			input: 'Para with <pre>x</pre> and <b   class="x">ok</b>.\n',
			shape: 'a paragraph with a closed `pre`',
		},
		{
			input: '<div   >\n\n<!-- prettier-ignore -->\n<p   >foo\n',
			shape: 'a directive-protected `p` after a `div`',
		},
		{
			input: `<div><!-- prettier-ignore --></div>${LATER_HTML}`,
			shape: 'HTML after an ignored closed `div`',
		},
		{
			input: `</div><!-- prettier-ignore -->${LATER_HTML}`,
			shape: 'HTML after an ignored stray closing tag',
		},
		{
			input: '<section>\n\n<div><!-- prettier-ignore -->\n\n</section>\n\nPara <b   class="x">ok</b>.\n',
			shape: 'HTML after an ignored `div` in a `section`',
		},
		{
			input: '<span><!-- prettier-ignore -->\n\nPara with <pre>\n\n</span>\n',
			shape: 'a paragraph opening `pre` in an ignored `span`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n\nAfter <b   class="x">ok</b>.\n',
			shape: 'HTML after an ignored `div` holding `pre`',
		},
		{
			input: '<div>\n\nPara <!-- prettier-ignore --> with <pre>\n\n</div>\n',
			shape: 'an ignored paragraph opening `pre` in a `div`',
		},
		{
			input: '<!-- prettier-ignore-start -->\n<div>\n<!-- prettier-ignore-end -->\n\nPlain prose.\n',
			shape: 'a range that ends inside an unclosed `div`',
		},
		{
			input: '<!-- prettier-ignore-start -->\n<div>\n\n<!-- prettier-ignore-end -->\n\nPlain prose.\n',
			shape: 'a range around an unclosed `div`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\n<!-- prettier-ignore-start -->\n<p   class="y">x</p>\n\nPara <b   class="x">ok</b>.\n\n<!-- prettier-ignore-end -->\n',
			shape: 'an ignored range after an ignored `div`',
		},
		{
			input: 'Release <pre>notes</br>\n======================\n\nAfter <b   class="x">ok</b>.\n',
			shape: 'HTML after a setext heading opening `pre`',
		},
		{
			input: 'Release <!-- prettier-ignore --> <pre>notes</br>\n======================\n\nAfter <b   class="x">ok</b>.\n',
			shape: 'HTML after an ignored setext heading',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<p   class="y">x</p>\n',
			shape: 'HTML in a block that an unfinished comment reaches',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\n<svg>\n',
			shape: 'an unclosed `svg` after an ignored `div`',
		},
	].map((row) => ({
		...row,
		expectedNotices: [
			[
				expect.stringContaining(
					'The Markdown syntax tree is more than 100 levels deep.'
				),
			],
		],
		notice: 'one notice',
	})),
	...[
		{
			input: 'Para <!-- prettier-ignore --> with <pre>\n',
			shape: 'an ignored paragraph opening `pre`',
		},
		{
			input: 'Para <!-- prettier-ignore --> with <pre>\n\nPlain prose.\n',
			shape: 'prose after an ignored paragraph opening `pre`',
		},
		{
			input: 'Para with <pre><!-- prettier-ignore -->\n',
			shape: 'a paragraph with an ignored `pre`',
		},
		{
			input: 'Para with <pre><!-- prettier-ignore -->\n\nPlain prose.\n',
			shape: 'prose after a paragraph with an ignored `pre`',
		},
		{
			input: '<!-- prettier-ignore -->\n<div>\n\nPlain prose.\n',
			shape: 'prose after a directive-protected `div`',
		},
		{
			input: '<!-- prettier-ignore -->\n<div>\n\n<!-- prettier-ignore -->\n<p   class="y">later</p>\n',
			shape: 'protected HTML after a protected `div`',
		},
		{
			input: '<!-- prettier-ignore -->\n<div>\n\n<p   class="y"><!-- prettier-ignore -->x</p>\n',
			shape: 'ignored HTML after a protected `div`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n',
			shape: 'an ignored unclosed `div`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\nPlain prose.\n',
			shape: 'prose after an ignored unclosed `div`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\n<p   class="y"><!-- prettier-ignore -->x</p>\n',
			shape: 'ignored HTML after an ignored `div`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\n<!-- prettier-ignore -->\n<p   class="y">x</p>\n',
			shape: 'protected HTML after an ignored `div`',
		},
		{
			input: '<!-- prettier-ignore -->\n<div>\n',
			shape: 'a directive-protected unclosed `div`',
		},
		{
			input: `<div><!-- prettier-ignore -->${LATER_HTML}\n</div>\n`,
			shape: 'HTML in an ignored paired `div`',
		},
		{
			input: 'Para <!-- prettier-ignore --> with <pre>x</pre> and <b   class="x">ok</b>.\n',
			shape: 'a paragraph with an ignored closed `pre`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\n<section><!-- prettier-ignore -->\n\nPara <b   class="x">ok</b>.\n\n</section>\n',
			shape: 'an ignored `section` in an ignored `div`',
		},
		{
			input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n',
			shape: 'an ignored `div` holding `pre`',
		},
		{
			input: 'Release <pre>notes</br>\n======================\n',
			shape: 'a setext heading opening `pre`',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore -->\n',
			shape: 'a directive after an unfinished comment',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-start -->\n',
			shape: 'a range start after an unfinished comment',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-end -->\n',
			shape: 'a range end after an unfinished comment',
		},
	].map((row) => ({
		...row,
		expectedNotices: [],
		notice: 'no notice',
	})),
])(
	'gives $notice for $shape beyond the depth limit',
	async ({ expectedNotices, input }) => {
		const quotedInput = quoteBeyondDepthLimit(input);
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(quotedInput, {
			parser: 'markdown',
		});

		const { notices, output } = await formatWithNotices(
			quotedInput,
			options
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
	}
);

test('throws for HTML beyond the depth limit when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = `<div   class="foo">bar</div>\n\n${nestInBlockQuotes(101)}`;

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).rejects.toThrowErrorMatchingInlineSnapshot(
		`[Error: [prettier-plugin-markdown-html] \`PRETTIER_DEBUG\` stopped formatting (3:197). The Markdown syntax tree is more than 100 levels deep.]`
	);
});

test('prints ignored HTML beyond the depth limit in debug mode', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = `<!-- prettier-ignore -->\n<div   class="foo">bar</div>\n\nPress <!-- prettier-ignore --><kbd   >S</kbd> to save.\n\n${nestInBlockQuotes(101)}`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each(
	[
		{
			input: 'Release <pre>notes</br>\n======================\n',
			shape: 'a setext heading opening `pre`',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore -->\n',
			shape: 'a directive after an unfinished comment',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-start -->\n',
			shape: 'a range start after an unfinished comment',
		},
		{
			input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<!-- prettier-ignore-end -->\n',
			shape: 'a range end after an unfinished comment',
		},
	].flatMap(({ input, shape }) => [
		{ depth: 'within the depth limit', input, shape },
		{
			depth: 'beyond the depth limit',
			input: quoteBeyondDepthLimit(input),
			shape,
		},
	])
)('raises nothing for $shape $depth in debug mode', async ({ input }) => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, { parser: 'markdown' });

	await expect(format(input, options)).resolves.toBe(expectedOutput);
});

test('reports nothing beyond the depth limit when Prettier’s printer fails', async () => {
	const error = new Error('foo');
	const print = vi
		.spyOn(markdownPrinters.mdast, 'print')
		.mockImplementation(() => {
			throw error;
		});
	onTestFinished(() => {
		print.mockRestore();
	});
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});

	// A fresh plugin copies the failing print function into its printer.
	vi.resetModules();
	const plugin: Plugin = await import('./index.ts');
	const input = `<div   class="foo">bar</div>\n\n${nestInBlockQuotes(101)}`;

	await expect(
		format(input, { parser: 'markdown', plugins: [plugin] })
	).rejects.toBe(error);
	expect(warn).not.toHaveBeenCalled();
});

test('prints without formatted HTML using plain Prettier’s frames per level', async () => {
	// V8 limits how many frames a stack trace lists.
	const v8Error = Error as ErrorConstructor & { stackTraceLimit: number };
	const { stackTraceLimit } = v8Error;
	v8Error.stackTraceLimit = Number.POSITIVE_INFINITY;
	onTestFinished(() => {
		v8Error.stackTraceLimit = stackTraceLimit;
	});
	const { print: nativePrint } = markdownPrinters.mdast;
	let frameCount = 0;
	const print = vi
		.spyOn(markdownPrinters.mdast, 'print')
		.mockImplementation(function (this: unknown, ...params) {
			frameCount = Math.max(
				frameCount,
				new Error('foo').stack!.split('\n').length
			);

			return nativePrint.apply(this, params);
		});
	onTestFinished(() => {
		print.mockRestore();
	});

	// Reload the plugin so its printer picks up the spy.
	vi.resetModules();
	const plugin: Plugin = await import('./index.ts');
	const nativePlugin: Plugin = {
		parsers: {
			markdown: { ...markdownParsers.markdown, astFormat: 'foo' },
		},
		printers: { foo: { ...markdownPrinters.mdast } },
	};

	const countFrames = async (input: string, countedPlugin: Plugin) => {
		frameCount = 0;
		await format(input, { parser: 'markdown', plugins: [countedPlugin] });

		return frameCount;
	};

	const html = '<div   class="foo">bar</div>\n\n';
	const nativeGrowth =
		(await countFrames(nestInBlockQuotes(111), nativePlugin)) -
		(await countFrames(nestInBlockQuotes(101), nativePlugin));
	const growthWithinLimit =
		(await countFrames(nestInBlockQuotes(100), plugin)) -
		(await countFrames(nestInBlockQuotes(90), plugin));
	const growthBeyondLimit =
		(await countFrames(`${html}${nestInBlockQuotes(111)}`, plugin)) -
		(await countFrames(`${html}${nestInBlockQuotes(101)}`, plugin));

	expect(growthWithinLimit).toBe(nativeGrowth);
	expect(growthBeyondLimit).toBe(nativeGrowth);
});

test('formats block quotes 300 levels deep as plain Prettier does', async () => {
	const input = `${'> '.repeat(300)}<b   >hello</b>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};
	const expectedOutput = await format(input, { parser: 'markdown' });

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test('formats HTML blocks with 100 elements open at once', async () => {
	const input = nestInHTMLBlocks(100, { attributes: "   class='foo'" });
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toContain('<div class="foo">');
	expect(output).not.toContain("'foo'");
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each([
	{
		closing: 'without closing tags',
		count: 100,
		isClosed: false,
		position: '1:1',
	},
	{
		closing: 'without closing tags',
		count: 101,
		isClosed: false,
		position: '201:1',
	},
	{
		closing: 'with closing tags',
		count: 101,
		isClosed: true,
		position: '201:1',
	},
	{
		closing: 'with closing tags',
		count: 3000,
		isClosed: true,
		position: '201:1',
	},
	{
		closing: 'without closing tags',
		count: 3000,
		isClosed: false,
		position: '201:1',
	},
])(
	'leaves $count elements open to plain Prettier $closing',
	async ({ count, isClosed, position }) => {
		const input = nestInHTMLBlocks(count, {
			attributes: "   class='foo'",
			isClosed,
		});
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([
			[expect.stringContaining(`(${position})`)],
		]);
	}
);

test.each([
	{
		elements: 'elements that a later tag closes in their HTML block',
		input: `<ul   class='foo'>\n${'<li>bar\n'.repeat(149)}<li>bar</li>\n\nbaz\n\n</ul>\n`,
	},
	{
		elements: 'sibling elements',
		input: "<div   class='foo'>\n\nbar\n\n</div>\n\n".repeat(150),
	},
	{
		elements: 'void elements',
		input: `<div   class='foo'>\n\n${"<img   src='bar'>\n\n".repeat(150)}</div>\n`,
	},
])(
	'formats more than 100 $elements in a Markdown container',
	async ({ input }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toContain('class="foo"');
		expect(output).not.toContain("'");
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	}
);

test.each([
	{ container: 'block quote', marker: '> ', position: '85:3', prefix: '> ' },
	{ container: 'list item', marker: '- ', position: '85:3', prefix: '  ' },
])(
	'counts elements open around a $container toward the limit',
	async ({ marker, position, prefix }) => {
		const input = [
			'<div>'.repeat(60),
			'',
			'Capped:',
			'',
			nestInHTMLBlocks(41, {
				attributes: "   class='foo'",
				marker,
				prefix,
			}),
			'Sibling:',
			'',
			nestInHTMLBlocks(40, {
				attributes: "   class='bar'",
				marker,
				prefix,
			}),
			'End.',
			'',
			'</div>'.repeat(60),
			'',
		].join('\n');
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(sliceBetween(output, 'Capped:', 'Sibling:')).toBe(
			sliceBetween(expectedOutput, 'Capped:', 'Sibling:')
		);
		expect(sliceBetween(output, 'Sibling:', 'End.')).toContain(
			'class="bar"'
		);
		expect(sliceBetween(output, 'Sibling:', 'End.')).not.toContain("'bar'");
		expect(output.slice(0, output.indexOf('Capped:'))).not.toBe(
			expectedOutput.slice(0, expectedOutput.indexOf('Capped:'))
		);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([
			[expect.stringContaining(`(${position})`)],
		]);
	}
);

test('leaves every region of a container beyond the limit to plain Prettier', async () => {
	const input = `<p   class='foo'>bar</p>\n\n${nestInHTMLBlocks(101, {
		content:
			"> <b   >baz</b>\n\n- <i   >qux</i>\n\nSee <a   href='#quux'>quux</a>.",
	})}`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const expectedOutput = await format(input, { parser: 'markdown' });

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([[expect.stringContaining('(203:1)')]]);
});

test('corrects closing tags only outside a container beyond the limit', async () => {
	const input = `${nestInHTMLBlocks(101, {
		content: '<p>Line</br></p>',
		marker: '- ',
		prefix: '  ',
	})}- <p>Line</br></p>\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const plainOutput = await format(input, { parser: 'markdown' });
	const lastTag = plainOutput.lastIndexOf('</br>');
	const expectedOutput = `${plainOutput.slice(0, lastTag)}<br />${plainOutput.slice(lastTag + '</br>'.length)}`;

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toHaveLength(1);
});

test.each([
	...[
		{
			html: 'no ignore comment',
			input: nestInHTMLBlocks(101, { attributes: "   class='bar'" }),
		},
		{
			html: 'ignore comment text in an attribute',
			input: `<div title="<!-- prettier-ignore -->">bar</div>\n\n${nestInHTMLBlocks(101)}`,
		},
		{
			html: 'ignore comment text in a script',
			input: `<script>\n<!-- prettier-ignore -->\n</script>\n\n${nestInHTMLBlocks(101)}`,
		},
		{
			html: 'protected HTML beside unprotected HTML',
			input: `<!-- prettier-ignore-start -->\n${nestInHTMLBlocks(101)}<!-- prettier-ignore-end -->\n\nbar <b   >baz</b>\n`,
		},
	].map((row) => ({ ...row, notice: 'one notice', noticeCount: 1 })),
	...[
		{
			html: 'an ignore comment in the first element of 100',
			input: `<div><!-- prettier-ignore -->\n\n${nestInHTMLBlocks(99)}</div>\n`,
		},
		{
			html: 'an ignore comment in the first element',
			input: `<div><!-- prettier-ignore -->\n\n${nestInHTMLBlocks(100)}</div>\n`,
		},
		{
			html: 'an ignore comment in an earlier independent element',
			input: `<p><!-- prettier-ignore --><b   >bar</b></p>\n\n${nestInHTMLBlocks(101)}`,
		},
		{
			html: 'an ignore comment in a nested block quote',
			input: nestInHTMLBlocks(101, {
				content: '> <b>bar<!-- prettier-ignore --></b>',
			}),
		},
		{
			html: 'an ignore comment in a nested paragraph',
			input: nestInHTMLBlocks(101, {
				content: '- See <!-- prettier-ignore --><b   >bar</b>.',
			}),
		},
		{
			html: 'a list item that a directive protects',
			input: `<!-- prettier-ignore -->\n${nestInHTMLBlocks(101, { marker: '- ', prefix: '  ' })}\n<p   class='foo'>bar</p>\n`,
		},
		{
			html: 'HTML that a range protects',
			input: `<!-- prettier-ignore-start -->\n${nestInHTMLBlocks(101)}<!-- prettier-ignore-end -->\n\nbar\n`,
		},
	].map((row) => ({ ...row, notice: 'no notice', noticeCount: 0 })),
])(
	'gives $notice beyond the open element limit for $html',
	async ({ input, noticeCount }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const plainOutput = await format(input, { parser: 'markdown' });
		const expectedOutput = plainOutput.replace(
			"<p   class='foo'>",
			'<p class="foo">'
		);

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(noticeCount);
	}
);

test.each(['</br>', '</span>'])(
	'limits 150 unclosed paragraphs before `%s`',
	async (tag) => {
		const input = openParagraphsInDiv(150, tag);
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([[expect.stringContaining('(101:1)')]]);
	}
);

test('corrects `</br>` after 80 unclosed paragraphs', async () => {
	const input = openParagraphsInDiv(80, '</br>');
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		`<div class="foo">\n${'  <p>Item</p>\n'.repeat(80)}  <p>Line<br /></p>\n\nText\n\n</div>\n\nOther <b>bold</b>.\n`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('rejects `</span>` after 80 unclosed paragraphs', async () => {
	const input = openParagraphsInDiv(80, '</span>');
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const plainOutput = await format(input, { parser: 'markdown' });
	const expectedOutput = plainOutput.replace(
		'Other <b   >bold</b>.',
		'Other <b>bold</b>.'
	);

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([[expect.stringContaining('(2:1)')]]);
});

test('formats 150 paragraphs the HTML parser closes', async () => {
	const input = openParagraphsInDiv(150, '<br />');
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		`<div class="foo">\n${'  <p>Item</p>\n'.repeat(150)}  <p>Line<br /></p>\n\nText\n\n</div>\n\nOther <b>bold</b>.\n`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test('formats a block quote within the limit after a correction', async () => {
	const input = `<div   class="foo">\n${'<p>Item\n'.repeat(99)}<p>Line</br></p>\n\n> <section   class='inside'>\n>\n> Quoted text\n>\n> </section>\n\n</div>\n\nOther <b   >bold</b>.\n`;
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginMarkdownHTML],
	};

	const { notices, output } = await formatWithNotices(input, options);

	expect(output).toBe(
		`<div class="foo">\n${'  <p>Item</p>\n'.repeat(99)}  <p>Line<br /></p>\n\n> <section class="inside">\n>\n> Quoted text\n>\n> </section>\n\n</div>\n\nOther <b>bold</b>.\n`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(notices).toStrictEqual([]);
});

test.each(
	[
		{
			depth: 'within the depth limit',
			nesting: '',
			reason: 'More than 100 HTML elements remain open after this block.',
		},
		{
			depth: 'beyond the depth limit',
			nesting: `\n${nestInBlockQuotes(101)}`,
			reason: 'The Markdown syntax tree is more than 100 levels deep.',
		},
	].flatMap(({ reason, ...depth }) =>
		[
			{
				expectedNotices: [],
				notice: 'no notice',
				paragraph: 'Read the notes.',
				text: 'plain prose',
			},
			{
				expectedNotices: [],
				notice: 'no notice',
				paragraph: 'Read <!-- prettier-ignore-start --> the notes.',
				text: 'an inline `prettier-ignore-start`',
			},
			{
				expectedNotices: [],
				notice: 'no notice',
				paragraph: 'Read <!-- prettier-ignore-end --> the notes.',
				text: 'an inline `prettier-ignore-end`',
			},
			{
				expectedNotices: [[expect.stringContaining(reason)]],
				notice: 'one notice',
				paragraph: 'Read <!-- foo --> the notes.',
				text: 'an ordinary inline comment',
			},
		].map((row) => ({ ...row, ...depth }))
	)
)(
	'gives $notice for $text between ignored ranges $depth',
	async ({ expectedNotices, nesting, paragraph }) => {
		const input = `<!-- prettier-ignore-start -->\n\n${'<div>\n\n'.repeat(101)}<!-- prettier-ignore-end -->\n\n${paragraph}\n\n<!-- prettier-ignore-start -->\n\n${'</div>\n\n'.repeat(101)}<!-- prettier-ignore-end -->\n${nesting}`;
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginMarkdownHTML],
		};

		const expectedOutput = await format(input, { parser: 'markdown' });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual(expectedNotices);
	}
);

test('throws for elements open beyond the limit when `PRETTIER_DEBUG` is set', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	await expect(
		format(nestInHTMLBlocks(101), {
			parser: 'markdown',
			plugins: [pluginMarkdownHTML],
		})
	).rejects.toThrowErrorMatchingInlineSnapshot(
		`[Error: [prettier-plugin-markdown-html] \`PRETTIER_DEBUG\` stopped formatting (201:1). More than 100 HTML elements remain open after this block.]`
	);
});

test('formats elements open beyond the limit around an ignore comment in debug mode', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const input = `<div><!-- prettier-ignore -->\n\n${nestInHTMLBlocks(100)}</div>\n`;

	const expectedOutput = await format(input, { parser: 'markdown' });

	await expect(
		format(input, { parser: 'markdown', plugins: [pluginMarkdownHTML] })
	).resolves.toBe(expectedOutput);
});
