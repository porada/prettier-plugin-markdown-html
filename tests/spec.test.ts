import type { Options, Plugin } from 'prettier';
import { format } from 'prettier';
import {
	assert,
	describe,
	expect,
	onTestFinished,
	test,
	vi,
} from 'vite-plus/test';
import * as pluginMarkdownHTML from '../src/index.ts';
import formatWithNotices from './utilities/format-with-notices.ts';

const SPEC_EXAMPLE_OPTIONS = {
	parser: 'markdown',
	plugins: [pluginMarkdownHTML],
	printWidth: 80,
	tabWidth: 4,
} satisfies Options;

const UNCLOSED_DIV_REASON =
	'No matching closing tag for `<div>` in this Markdown container’s HTML blocks';

const WRAPPING_OPTIONS = {
	...SPEC_EXAMPLE_OPTIONS,
	proseWrap: 'always',
} satisfies Options;

// Use unformatted tags to tell whether rejection reaches the later HTML.
const LATER_HTML =
	'\n\nfoo <b   class="bar">baz</b>.\n\n<p   class=\'qux\'>quux</p>\n';

describe('Overview', () => {
	// Check this section’s example from `SPEC.md`.
	test('formats a project README header', async () => {
		const input = `<p align="center"><img src="https://prettier.io/icon.png" alt=""></p>
<h1 align="center">Prettier</h1>
<p align="center">Format code in your editor.<br>Check it on the command line.</p>
`;
		const expectedOutput = `<p align="center"><img src="https://prettier.io/icon.png" alt="" /></p>
<h1 align="center">Prettier</h1>
<p align="center">
    Format code in your editor.<br />Check it on the command line.
</p>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Formatting Scope', () => {
	// Check this section’s example from `SPEC.md`.
	test('formats HTML in prose and block quotes but not code spans', async () => {
		const input = `Press <kbd class='key'>⌘</kbd>+<kbd class='key'>S</kbd> to save the file.

> <p align='center'><b>Tip:</b> enable format on save in your editor.</p>

Write \`<kbd class='key'>\` to style a key.
`;
		const expectedOutput = `Press <kbd class="key">⌘</kbd>+<kbd class="key">S</kbd> to save the file.

> <p align="center"><b>Tip:</b> enable format on save in your editor.</p>

Write \`<kbd class='key'>\` to style a key.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats HTML with the `remark` parser as with the `markdown` parser', async () => {
		const input = `<p align='center'><img src='logo.svg' alt='Logo' width='120'></p>

Press <kbd class='key'>⌘</kbd>+<kbd class='key'>S</kbd> to save the file.

- <details><summary>Shortcuts</summary>
  <p>Press <KBD>Esc</KBD> to close the dialog.</p></details>
`;
		const options = { ...SPEC_EXAMPLE_OPTIONS, parser: 'remark' };
		const expectedOutput = await format(input, SPEC_EXAMPLE_OPTIONS);

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('formats inline and block HTML while leaving code spans literal', async () => {
		const input = `foo <span   title = "bar">**baz**</span>

> <div   class = "qux">
> <p>quux</p>
> </div>

\`<span title = "corge">grault</span>\`
`;
		const expectedOutput = `foo <span title="bar">**baz**</span>

> <div class="qux">
>     <p>quux</p>
> </div>

\`<span title = "corge">grault</span>\`
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('leaves HTML that the reference renderer reads in math to Prettier', async () => {
		const input = '$$\n<b   >foo</b>\n$$\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
	});

	test('leaves HTML that the reference renderer reads in frontmatter to Prettier', async () => {
		const input = '---\ntitle: <b   >foo</b>\n---\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
	});

	test.each([
		{
			context: 'at the root',
			input: "#Release   <kbd title='shortcut'>S</kbd>\n=====\n\n# Save <kbd   >S</kbd> ###\n",
		},
		{
			context: 'in a list item',
			input: "- Release <kbd title='shortcut'>S</kbd>\n  -----\n\n  ## Save <kbd   >S</kbd> ##\n",
		},
		{
			context: 'in a block quote inside a list item',
			input: "- > Release <kbd title='shortcut'>S</kbd>\n  > =====\n  >\n  > ### Save <kbd   >S</kbd> ###\n",
		},
	])('formats ATX but not setext headings $context', async ({ input }) => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlFragmentSingleAttributePerLine: true,
		};
		const plain = await format(input, { ...options, plugins: [] });
		const expectedOutput = plain.replace('<kbd   >', '<kbd>');

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('keeps raw HTML in a setext heading that later reparses as a paragraph', async () => {
		const input = 'Read <kbd   >S</kbd> ~~~foo bar for setup\n===\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 23 };
		const plainOptions = { ...options, plugins: [] };
		const plain = await format(input, plainOptions);
		const expectedNextOutput = await format(
			plain.replace('<kbd   >', '<kbd>'),
			plainOptions
		);

		const { notices, output } = await formatWithNotices(input, options);

		// The next pass reads plain Prettier’s output as a paragraph.
		expect(output).toBe(plain);
		await expect(format(output, options)).resolves.toBe(expectedNextOutput);
		expect(notices).toStrictEqual([]);
	});

	test('formats later HTML when a setext heading closes its textarea', async () => {
		const input =
			"Release notes <textarea>Keep this</textarea>\n---\n\n<p   class='note'>Keep   this</p>\n";
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replace(
			"<p   class='note'>Keep   this</p>",
			'<p class="note">Keep this</p>'
		);

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('formats raw HTML in a document whose frontmatter Prettier changes', async () => {
		const input = "---\ntitle: 'foo'\n---\n\n<div   >bar</div>\n";
		const expectedOutput = '---\ntitle: "foo"\n---\n\n<div>bar</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps raw HTML in image text with nested brackets', async () => {
		const input = '![[foo] <b   >bar</b>](baz.png)\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test.each([
		{
			input: 'Read the [<span   class="label value">guide</span>] and press <kbd   >S</kbd>.\n\n[<span   class="label value">guide</span>]: https://prettier.io\n',
			kind: 'shortcut',
		},
		{
			input: 'Read the [<span   class="label value">guide</span>][] and press <kbd   >S</kbd>.\n\n[<span   class="label value">guide</span>]: https://prettier.io\n',
			kind: 'collapsed',
		},
	])(
		'rejects a paragraph where Prettier wraps HTML in a $kind reference label',
		async ({ input }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth: 30 };
			const expectedOutput = await format(input, {
				...options,
				plugins: [],
			});

			expect(expectedOutput).toContain(
				'[<span class="label\nvalue">guide</span>]'
			);

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'in a block quote',
			input: '> See <img src="foo.png"> [<span data-label="new york">map</span>][] in the docs.\n\n[<span data-label="new york">map</span>]: /docs\n',
			printWidth: 69,
		},
		{
			context: 'at the document root',
			input: 'See <img src="foo.png"> [<span data-label="new york">map</span>][] in the docs.\n\n[<span data-label="new york">map</span>]: /docs\n',
			printWidth: 67,
		},
	])(
		'rejects formatting that would wrap HTML in a reference label $context',
		async ({ input, printWidth }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth };
			const expectedOutput = await format(input, {
				...options,
				plugins: [],
			});

			expect(expectedOutput).toContain(
				'[<span data-label="new york">map</span>][]\n'
			);

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			input: 'See <img src="foo.png"> [<span data-label="new york">map</span>] in the docs.\n\n[<span data-label="new york">map</span>]: /docs\n',
			kind: 'shortcut',
			output: 'See <img src="foo.png" /> [<span data-label="new york">map</span>]\nin the docs.\n\n[<span data-label="new york">map</span>]: /docs\n',
			printWidth: 66,
		},
		{
			input: 'See <img src="foo.png"> [<span data-label="new york">map</span>][] in the docs.\n\n[<span data-label="new york">map</span>]: /docs\n',
			kind: 'collapsed',
			output: 'See <img src="foo.png" /> [<span data-label="new york">map</span>][]\nin the docs.\n\n[<span data-label="new york">map</span>]: /docs\n',
			printWidth: 68,
		},
	])(
		'formats HTML beside a $kind reference label that stays on one line',
		async ({ input, output: expectedOutput, printWidth }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth };

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toStrictEqual([]);
		}
	);

	test.each([
		{
			context: 'a full reference link',
			input: '[<b   >Prettier</b>][home]\n\n[home]: https://prettier.io\n',
			output: '[<b>Prettier</b>][home]\n\n[home]: https://prettier.io\n',
		},
		{
			context: 'an inline link near a URL in angle brackets',
			input: "[<img src='foo.png'>](foo)\n\n[foo]: <https://example.com>\n[bar]: /bar\n",
			output: '[<img src="foo.png" />](foo)\n\n[foo]: https://example.com\n[bar]: /bar\n',
		},
		{
			context: 'brackets without a link reference definition',
			input: '[<b   >Prettier</b>]\n',
			output: '[<b>Prettier</b>]\n',
		},
	])(
		'formats raw HTML in $context',
		async ({ input, output: expectedOutput }) => {
			const output = await format(input, SPEC_EXAMPLE_OPTIONS);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);

	test.each([
		{
			context: 'from collapsed reference syntax',
			input: 'Press [<kbd class=\'key\'>Esc</kbd>][] to close the dialog.\n\n[<kbd class="key">Esc</kbd>]: #shortcuts\n',
		},
		{
			context: 'from shortcut reference syntax',
			input: 'Press [<kbd class=\'key\'>Esc</kbd>] to close the dialog.\n\n[<kbd class="key">Esc</kbd>]: #shortcuts\n',
		},
		{
			context: 'by adding a slash to a void tag',
			input: 'Read the [release<br>notes][] first.\n\n[release<br />notes]: /changelog\n',
		},
		{
			context: 'at the start of a paragraph',
			input: '[<kbd class=\'key\'>Esc</kbd>] closes the dialog.\n\n[<kbd class="key">Esc</kbd>]: #shortcuts\n',
		},
	])(
		'rejects HTML formatting that would create a reference link $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);
			const secondPass = await formatWithNotices(
				output,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(secondPass.output).toBe(output);
			expect(notices).toHaveLength(1);
			expect(secondPass.notices).toHaveLength(1);
		}
	);

	test.each([
		{ effect: 'create', tag: '<br />' },
		{ effect: 'remove', tag: '<br>' },
	])(
		'rejects edits that would $effect a link defined inside math',
		async ({ tag }) => {
			const input = `See [a<br>b].\n\n$$\n\n[a${tag}b]: /link\n\n$$\n`;
			const plain = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(plain);
			expect(notices).toHaveLength(1);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);

	test.each([
		{
			context: 'with an escaped bracket',
			input: 'Use [items\\[0\\]<br>value].\n\n$$\n\n[items\\[0\\]<br />value]: /link\n\n$$\n',
		},
		{
			context: 'in the text of an inline link',
			input: 'See [guide][a<br>b](u).\n\n$$\n\n[a<br />b]: /link\n\n$$\n',
		},
		{
			context: 'spanning a Liquid block',
			input: 'See [a\n{% x %}\n<br> b].\n\n[a {% x %} <br /> b]: /link\n',
		},
		{
			context: 'that starts inside a Liquid expression',
			input: 'Use {{ [a }} <br> b].\n\n$$\n\n[a }} <br /> b]: /link\n\n$$\n',
		},
	])('preserves a potential reference label $context', async ({ input }) => {
		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});

	test('rejects formatting that would link bracketed text wrapped onto its own line', async () => {
		const input =
			'Press [<kbd class=\'key\'>Esc</kbd>][] to close the dialog.\n\n[<kbd class="key">Esc</kbd>]: #shortcuts\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 30 };
		const expectedOutput = await format(input, { ...options, plugins: [] });

		expect(expectedOutput).toContain("\n[<kbd class='key'>Esc</kbd>][]\n");

		const { notices, output } = await formatWithNotices(input, options);
		const secondPass = await formatWithNotices(output, options);

		expect(output).toBe(expectedOutput);
		expect(secondPass.output).toBe(output);
		expect(notices).toHaveLength(1);
		expect(secondPass.notices).toHaveLength(1);
	});

	test('leaves HTML in a matching reference label as plain Prettier prints it', async () => {
		const input =
			'Press [<kbd class=key>Esc</kbd>][] or <kbd   class=key>Q</kbd> to close the dialog.\n\n[<kbd class=key>Esc</kbd>]: #shortcuts\n';
		const expectedOutput =
			'Press [<kbd class=key>Esc</kbd>][] or <kbd class="key">Q</kbd> to close the dialog.\n\n[<kbd class=key>Esc</kbd>]: #shortcuts\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('formats raw HTML between single dollar signs as inline HTML', async () => {
		const input = 'foo $<b   >bar</b>$ baz\n';
		const expectedOutput = 'foo $<b>bar</b>$ baz\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('leaves HTML that the reference renderer reads in Liquid tags to Prettier', async () => {
		const input = '{% <b   >foo</b> %}\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
	});

	test('leaves HTML that the reference renderer reads in wiki links to Prettier', async () => {
		const input = '[[<b   >foo</b>]]\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
	});

	test('keeps indented markup after apparent footnote definitions as literal code', async () => {
		const input = `[^foo]: bar

    <div title = "baz">qux</div>
`;
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('formats HTML around a footnote containing a block quote', async () => {
		const input =
			"<div   class='foo'>\n\n[^note]:\n    > <p   class='bar'>baz</p>\n\n</div>\n";

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			`<div class="foo">\n\n[^note]: > <p   class='bar'>baz</p>\n\n</div>\n`
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('leaves raw HTML in footnote definitions to Prettier', async () => {
		const input = '<div></div>\n\n[^foo]: bar <b   >baz</b>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
	});

	test.each([
		{
			input: 'Title <svg><path /></svg>\n===\n',
			markup: 'SVG',
			site: 'a setext heading',
		},
		{
			input: 'Text[^1]\n\n[^1]: Note <svg><path /></svg>\n',
			markup: 'SVG',
			site: 'a footnote definition',
		},
		{
			input: "Text[^1]\n\n[^1]: Note <b  class='foo'>bold</b>\n",
			markup: 'a `b` element',
			site: 'a footnote definition',
		},
	])(
		'leaves $markup in $site to Prettier without a notice',
		async ({ input }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('pads table columns to the width of formatted HTML', async () => {
		const input = '| foo | <b   >bar</b> |\n| --- | --- |\n';
		const expectedOutput = '| foo | <b>bar</b> |\n| --- | ---------- |\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('leaves fenced markup as Prettier prints it when Prettier rewrites the fence', async () => {
		const input = '~~~foo `bar`\n<div   >baz</div>\n~~~\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// A second pass formats the markup that plain Prettier’s fence exposes.
		expect(output).toBe(expectedOutput);
	});

	test('keeps ignored HTML in footnote definitions unchanged', async () => {
		const input =
			'[^1]: foo\n\n    <!-- prettier-ignore -->\n    <pre>\n      bar\n    </pre>\n\nbaz[^1]\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});
});

describe('Document Regions', () => {
	// Check this section’s example from `SPEC.md`.
	test('formats each region around an unclosed placeholder independently', async () => {
		const input = `<details><summary>Install Prettier</summary>

In <project-directory>, type \`npm install --save-dev --save-exact prettier\` and press <KBD>Enter</KBD>.

<div><a href='https://prettier.io/docs/install'>Installation guide</a></div>

</details>

Try the options in the <A href='https://prettier.io/playground'>playground</A>.
`;
		const expectedOutput = `<details>
    <summary>Install Prettier</summary>

In <project-directory>, type \`npm install --save-dev --save-exact prettier\` and press <KBD>Enter</KBD>.

<div><a href="https://prettier.io/docs/install">Installation guide</a></div>

</details>

Try the options in the <a href="https://prettier.io/playground">playground</a>.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps Markdown between HTML blocks inside their shared element', async () => {
		const input = `<details>
<summary>foo</summary>

**bar**

</details>
`;
		const expectedOutput = `<details>
    <summary>foo</summary>

**bar**

</details>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('accepts raw elements that enclose a Markdown container completely', async () => {
		const input = '<div   >\n\n> foo\n\n</div>\n';
		const expectedOutput = '<div>\n\n> foo\n\n</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects overlapping pairs across four HTML blocks as one region', async () => {
		const input =
			'<div   >\n\n<span   >\n\n</div>\n\n</span   >\n\nfoo <kbd   >bar</kbd>\n';
		const expectedOutput =
			'<div   >\n\n<span   >\n\n</div>\n\n</span   >\n\nfoo <kbd>bar</kbd>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Block HTML', () => {
	// Check this section’s example from `SPEC.md`.
	test('moves an indented HTML block to the content edge', async () => {
		const input = `## Try the playground

  <p align="center">
  <a href="https://prettier.io/playground">Open the Prettier playground</a>
  </p>

Paste a snippet to compare the source with the formatted code.
`;
		const expectedOutput = `## Try the playground

<p align="center">
    <a href="https://prettier.io/playground">Open the Prettier playground</a>
</p>

Paste a snippet to compare the source with the formatted code.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('measures bullet list markers as Prettier prints them', async () => {
		const input =
			'- <div id="foo" data-bar="baz" data-qux="quux" data-corge="grault">garply</div>\n';

		await expect(format(input, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(input);
	});

	const singleDigitItems = Array.from(
		{ length: 10 },
		(_, index) => `${index}. foo\n`
	).join('');

	test.each([
		{
			context:
				'keeps HTML on one line when the tenth list item also starts with `1.`',
			input: '1. foo\n1. bar\n1. baz\n1. qux\n1. quux\n1. corge\n1. grault\n1. garply\n1. waldo\n1. <div   id="foo" data-bar="baz" data-qux="quux" data-corge="grault">garply</div>\n',
			output: '1. foo\n1. bar\n1. baz\n1. qux\n1. quux\n1. corge\n1. grault\n1. garply\n1. waldo\n1. <div id="foo" data-bar="baz" data-qux="quux" data-corge="grault">garply</div>\n',
			printWidth: 80,
		},
		{
			context: 'wraps HTML at `10.` in a list starting at `0.`',
			input: `${singleDigitItems}10. <p   >bar baz</p>\n`,
			output: `${singleDigitItems}10. <p>\n        bar baz\n    </p>\n`,
			printWidth: 17,
		},
	])('$context', async ({ input, output: expectedOutput, printWidth }) => {
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('measures nested containers in list items as Prettier prints them', async () => {
		const input =
			'- foo\n  - <div   title="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">bar</div>\n';
		const expectedOutput =
			'- foo\n    - <div title="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">\n          bar\n      </div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('measures list numbers up to the largest that Prettier prints', async () => {
		const input = '999999999. foo\n999999999. <div   >bar</div>\n';
		const expectedOutput = '999999999. foo\n999999999. <div>bar</div>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 25 };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('formats HTML blocks at the document root as Prettier formats HTML', async () => {
		const input =
			'<div   id = "foo" class="bar baz"><p>qux <b>quux</b>   corge</p><ul><li>grault<li>garply</ul></div>\n';
		const expectedOutput = await format(input, {
			parser: 'html',
			printWidth: 80,
			tabWidth: 4,
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('reports a blank line that would separate formatted HTML blocks', async () => {
		const input =
			'<div onclick="md`# Heading\n<div>Text</div>`">Open</div>\n\n<p   >Neighbor</p>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replace('<p   >', '<p>');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'after a paragraph line',
			input: "Start with the defaults and adjust them for your project.\n<div><a href='https://prettier.io/docs/options'>Formatting options</a></div>\n",
			output: 'Start with the defaults and adjust them for your project.\n<div><a href="https://prettier.io/docs/options">Formatting options</a></div>\n',
		},
		{
			context: 'beside the text of a tight list item',
			input: "1. Choose the options your project needs\n   <div><a href='https://prettier.io/docs/options'>Formatting options</a></div>\n2. Save them in `.prettierrc`\n",
			output: '1. Choose the options your project needs\n   <div><a href="https://prettier.io/docs/options">Formatting options</a></div>\n2. Save them in `.prettierrc`\n',
		},
		{
			context: 'in a loose list',
			input: "- <div   class='note'>Install Prettier</div>\n\n- Add a configuration file\n- Format on save\n",
			output: '- <div class="note">Install Prettier</div>\n\n- Add a configuration file\n- Format on save\n',
		},
		{
			context: 'before a thematic break in a list item',
			input: "- Read the <a   href='https://prettier.io/docs/options'>options</a>\n  ***\n\n- Save them\n",
			output: '- Read the <a href="https://prettier.io/docs/options">options</a>\n\n    ***\n\n- Save them\n',
		},
	])(
		'keeps the blank lines that plain Prettier prints around HTML $context',
		async ({ input, output: expectedOutput }) => {
			const output = await format(input, SPEC_EXAMPLE_OPTIONS);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);

	test('wraps HTML after a nested list when indented code follows the outer list', async () => {
		const input =
			"-    - Install\n\n     <p class='tip'>Help</p>\n\n    npm test\n";
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 26 };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(
			'-    - Install\n\n     <p class="tip">\n         Help\n     </p>\n\n    npm test\n'
		);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{
			context: 'beside a nested list whose marker Prettier pads',
			input: '- - Read the guide\n\n  <div   class="note">Docs</div>\n',
		},
		{
			context: 'beside a nested ordered list whose marker Prettier pads',
			input: '* 1. Install the extension\n\n  <div   class="note">Docs</div>\n',
		},
		{
			context:
				'after a paragraph beside a nested list whose marker Prettier pads',
			input: '- - Read the guide\n\n  More text\n\n  <div   class="note">Docs</div>\n',
		},
	])(
		'rejects an HTML block that Prettier would print outside its list item $context',
		async ({ input }) => {
			// Once plain Prettier moves the block outside the list item, the
			// plugin can format its HTML on the next pass.
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				await format(input, {
					...SPEC_EXAMPLE_OPTIONS,
					plugins: [],
				})
			);
			expect(notices).toHaveLength(1);
		}
	);
});

describe('Fragment Indentation', () => {
	test('formats HTML in a block quote indented by three spaces', async () => {
		const input = "   > <p  align='center'>foo</p>\n";
		const expectedOutput = '> <p align="center">foo</p>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	// Check this section’s example from `SPEC.md`.
	test('indents tags by their raw HTML nesting across Markdown', async () => {
		const input = `<table>
<tr>
<td>

**Before**: \`const ready=true\`

</td>
<td>

**After**: \`const ready = true;\`

</td>
</tr>
</table>
`;
		const expectedOutput = `<table>
    <tr>
        <td>

**Before**: \`const ready=true\`

</td>
        <td>

**After**: \`const ready = true;\`

</td>
    </tr>
</table>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps whitespace-only lines in preformatted content', async () => {
		const input = '<pre>   \n\tfoo   \n  bar</pre>\n';
		const expectedOutput = '<pre>\n   \n\tfoo   \n  bar</pre>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('indents later lines for raw ancestors outside their container', async () => {
		const input = `<div>

> <p>
> foo
> </p>
> <p>bar</p>

- <p>baz</p>
  <p>qux</p>

</div>
`;
		const expectedOutput = `<div>

> <p>foo</p>
>     <p>bar</p>

- <p>baz</p>
      <p>qux</p>

</div>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		{
			context: 'after a wide list marker',
			input: "-   Foo\n      <div  class='foo'>bar</div>\n",
			output: '- Foo\n  <div class="foo">bar</div>\n',
		},
		{
			context: 'after a tab-indented continuation line',
			input: '- Read the guide\n\t<details><summary>More</summary></details>\n',
			output: '- Read the guide\n  <details><summary>More</summary></details>\n',
		},
		{
			context: 'after a tab-indented line following a blank line',
			input: '- Read the guide\n\n\t<div   class="note">Docs</div>\n',
			output: '- Read the guide\n\n  <div class="note">Docs</div>\n',
		},
		{
			context: 'indented past the checkbox of a task item',
			input: '- [x] Install\n    <details><summary>More</summary></details>\n',
			output: '- [x] Install\n  <details><summary>More</summary></details>\n',
		},
		{
			context: 'after a block quote at the same indentation',
			input: '- > Install\n  <ul   class="steps"></ul>\n',
			output: '- > Install\n  <ul class="steps"></ul>\n',
		},
		{
			context: 'in an ordered list item',
			input: '1. Install the extension.\n\n\t<div   class="note">Docs</div>\n',
			output: '1. Install the extension.\n\n   <div class="note">Docs</div>\n',
		},
	])(
		'moves a later HTML block in a list item to its content edge $context',
		async ({ input, output: expectedOutput }) => {
			const output = await format(input, SPEC_EXAMPLE_OPTIONS);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);
});

describe('Block Boundaries', () => {
	// Check this section’s example from `SPEC.md`.
	test('keeps the complete opening tag on the first line of an HTML block', async () => {
		const input = `<a href="https://opencollective.com/prettier" title="Support Prettier on Open Collective">
  <img src="https://prettier.io/icon.png" width="48" alt="Sponsor Prettier">
</a>
`;
		const expectedOutput = `<a href="https://opencollective.com/prettier" title="Support Prettier on Open Collective">
    <img src="https://prettier.io/icon.png" width="48" alt="Sponsor Prettier" />
</a>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	const anchorInput =
		"<a href='https://prettier.io' title='Prettier'>\n</a>\n";
	const anchorOutput =
		'<a href="https://prettier.io" title="Prettier">\n</a>\n';

	test.each([
		{
			input: "<search class='foo' title='bar'>\n</search>\n",
			options: { singleAttributePerLine: true } satisfies Options,
			output: '<search class="foo" title="bar">\n</search>\n',
			subject: 'an empty search element with forced attribute breaks',
		},
		{
			input: anchorInput,
			options: {
				htmlWhitespaceSensitivity: 'ignore',
				singleAttributePerLine: true,
			} satisfies Options,
			output: anchorOutput,
			subject: 'an empty anchor with forced attribute breaks',
		},
		{
			input: anchorInput,
			options: {
				htmlWhitespaceSensitivity: 'ignore',
				printWidth: 40,
			} satisfies Options,
			output: anchorOutput,
			subject: 'an empty anchor at a narrow print width',
		},
		{
			input: `> ## Prettier
>
> <a href='https://prettier.io' title='Prettier'>
> </a>
>
> Read the **guide**.

<div   id='foo'>Ready</div>
`,
			options: {
				htmlWhitespaceSensitivity: 'ignore',
				singleAttributePerLine: true,
			} satisfies Options,
			output: `> ## Prettier
>
> <a href="https://prettier.io" title="Prettier">
> </a>
>
> Read the **guide**.

<div id="foo">Ready</div>
`,
			subject: 'an empty anchor between Markdown blocks in a quote',
		},
	])(
		'keeps the tags of $subject on separate lines',
		async ({ input, options: settings, output: expectedOutput }) => {
			const options = { ...SPEC_EXAMPLE_OPTIONS, ...settings };

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toStrictEqual([]);
		}
	);

	test.each([
		{
			input: `<span>

para

<pre>bar</pre></span>
<!-- prettier-ignore -->
<p class='baz'>qux</p>

<div   id='foo'>Ready</div>
`,
			context:
				'before an ignore directive under strict whitespace sensitivity',
			options: { htmlWhitespaceSensitivity: 'strict' } as const,
		},
		{
			input: `<div><section>

para

<pre>first
  second

third</pre></section></div>
<!-- prettier-ignore -->
<p class='baz'>qux</p>

<div   id='foo'>Ready</div>
`,
			context:
				'before an ignore directive after multi-line preformatted text',
		},
		{
			input: `<div><section>

para

<!-- Comment
  foo

 bar --></section></div>
<!-- prettier-ignore -->
<p class='baz'>qux</p>

<div   id='foo'>Ready</div>
`,
			context:
				'before an ignore directive after a multi-line HTML comment',
		},
		{
			input: '<span>\n\npara\n\n<pre>bar</pre></span>\n<pre>baz\n\nqux</pre>\n',
			context: 'before a multi-line preformatted block',
			neighbor: '<pre>baz\n\nqux</pre>\n',
			formattedNeighbor: '<pre>\nbaz\n\nqux</pre>\n',
		},
		{
			input: "- <!-- Comment --><span>\n  text\n  <pre>bar</pre></span>\n  more\n- next\n\n<div   id='foo'>Ready</div>\n",
			context: 'before Markdown in a tight list item',
		},
	])(
		'rejects an HTML region that would leave a block open $context',
		async ({
			formattedNeighbor = '<div id="foo">Ready</div>\n',
			input,
			neighbor = "<div   id='foo'>Ready</div>\n",
			options: settings,
		}) => {
			const options = { ...SPEC_EXAMPLE_OPTIONS, ...settings };
			const plain = await format(input, { ...options, plugins: [] });

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(plain.replace(neighbor, formattedNeighbor));
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects layouts that would expose HTML block content as Markdown', async () => {
		const input = '<script>\n\nfoo\n\n</script><b>bar</b>\n\nbaz\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects a layout that turns a `>` after `</textarea>` into a block quote', async () => {
		const input = '<textarea>\nValue\n</textarea> >\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps tags that the parsers read differently on one line', async () => {
		const input =
			'<hgroup   class="foo-bar-baz-qux-quux" id="corge-grault-garply-waldo" title="fred">\n<h1>plugh</h1>\n</hgroup>\n';
		const expectedOutput =
			'<hgroup class="foo-bar-baz-qux-quux" id="corge-grault-garply-waldo" title="fred">\n    <h1>plugh</h1>\n</hgroup>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects layouts that would turn a block into a raw text block', async () => {
		const input = '<pre/>\n\nfoo\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	const adjacentBlockInput =
		"<div>\n\nfoo <!-- prettier-ignore -->\\\n    <div>bar</div>\n<p   >baz</p>\n\n</div>\n\n<section   id='qux'>quux</section>\n";

	test.each([
		{
			context: 'at the document root',
			input: adjacentBlockInput,
			rejections: 1,
		},
		{
			context: 'in a block quote',
			input: "> <div>\n>\n> foo\\\n>     <div>bar</div>\n> <p   >baz</p>\n>\n> </div>\n>\n> <section   id='qux'>quux</section>\n",
			rejections: 2,
		},
	])(
		'rejects a block that would merge into preceding HTML $context',
		async ({ input, rejections }) => {
			const plain = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});
			const expectedOutput = plain.replace(
				"<section   id='qux'>",
				'<section id="qux">'
			);

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			// Prettier reads both elements as one HTML block on the next pass.
			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				expectedOutput.replace('<p   >baz</p>', '    <p>baz</p>')
			);
			expect(notices).toHaveLength(rejections);
		}
	);

	test('formats a block separated from preceding HTML by a blank line', async () => {
		const input = adjacentBlockInput.replace('\n<p', '\n\n<p');
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain
			.replace('<p   >baz</p>', '<p>baz</p>')
			.replace("<section   id='qux'>", '<section id="qux">');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{
			context: 'paragraph',
			input: '<!-- Badges --> <div align="center"><img src="badge.svg"></div>\nThe project formats Markdown.\n',
		},
		{
			context: 'heading',
			input: '<pre>npm install prettier</pre> <p   align="center">Ready</p>\n## Usage\n',
		},
		{
			context: 'paragraph in a list item',
			input: '- Install Prettier.\n\n  <!-- Comment --><div   class="tip">Ready</div>\n  Run the formatter.\n\n- Format the project.\n',
		},
	])(
		'rejects a fragment that would split before a separate $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects a fragment that would split before a Liquid tag', async () => {
		const input =
			'<!-- Badges --> <div align="center"><img src="badge.svg"></div>\n{% include footer.html %}\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			})
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'with valid inline HTML',
			input: '- Install the extension.\n\n  <!-- logo --> <div align="center"><img src="logo.svg"></div>\n  - Press <kbd>Enter</kbd> to run it.\n',
			noticeCount: 1,
		},
		{
			context: 'with unclosed placeholders',
			input: '- Install the extension.\n\n  <!-- logo --> <div align="center"><img src="logo.svg"></div>\n  - Copyright <year> <holder>\n',
			noticeCount: 2,
		},
	])(
		'rejects a fragment that would split before a nested list item $context',
		async ({ input, noticeCount }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(noticeCount);
		}
	);

	test('rejects HTML that GitHub Flavored Markdown reads as paragraph text', async () => {
		const input = '<search>Find the docs</search>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'at the document root',
			input: 'Search the documentation:\n<search   class="docs">\n<input type="search"> <button>Go</button>\n</search>\n',
		},
		{
			context: 'in a block quote',
			input: '> Search the documentation:\n> <search   class="docs">\n> <input type="search"> <button>Go</button>\n> </search>\n',
		},
	])(
		'rejects an HTML block that only Prettier lets interrupt a paragraph $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'a paragraph that it interrupts in both parsers',
			input: 'Search the documentation:\n<div   class="docs">\n<input type="search"> <button>Go</button>\n</div>\n',
			output: 'Search the documentation:\n<div class="docs"><input type="search" /> <button>Go</button></div>\n',
		},
		{
			context: 'a block quote',
			input: '> Search the documentation.\n<search   class="docs">\n<input type="search"> <button>Go</button>\n</search>\n',
			output: '> Search the documentation.\n\n<search class="docs">\n    <input type="search" /> <button>Go</button>\n</search>\n',
		},
	])(
		'formats an HTML block on the line after $context',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('rejects a one-line HTML block led by a comment that formatting would break', async () => {
		const input =
			'<!-- sponsors --><a href="https://example.com/sponsor"><img src="https://example.com/sponsor.png" width="60px" alt="Sponsor" /></a><!-- sponsors -->\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			})
		);
		expect(notices).toHaveLength(1);
	});
});

describe('Inline HTML', () => {
	// Check this section’s example from `SPEC.md`.
	test('formats an inline tag on one physical line', async () => {
		const input = `See <a href='https://prettier.io/docs/cli' target="_blank" rel="noreferrer">the CLI reference</a> for details.
`;
		const expectedOutput = `See <a href="https://prettier.io/docs/cli" target="_blank" rel="noreferrer">the CLI reference</a> for details.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out inline tags from the content edge of their containers', async () => {
		const input =
			'> - foo\n>\n>   bar<span   title="baz" data-description="qux" data-label="quux" data-value="corge">grault</span>\n';
		const expectedOutput = `> - foo
>
>     bar<span title="baz" data-description="qux" data-label="quux" data-value="corge">grault</span>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects a paragraph whose inline tag has a significant newline', async () => {
		const paragraph = "See the <span title='one\ntwo'>guide</span>.\n";
		const input = `Press <kbd   >S</kbd>.\n\n${paragraph}`;
		const plain = await format(paragraph, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = `Press <kbd>S</kbd>.\n\n${plain}`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{ location: 'text', tag: "<kbd\n  title='Toggle'>[x]</kbd>" },
		{ location: 'an attribute', tag: "<kbd\n  title='[X]'>foo</kbd>" },
	])(
		'keeps tasks unchecked despite a second marker in $location',
		async ({ tag }) => {
			const input = `- [ ] Press ${tag} to close\n`;
			const plain = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(plain);
			expect(notices).toHaveLength(1);
		}
	);

	test('keeps a checked marker on the first line when wrapping prose', async () => {
		const input = `- [ ] ${'a'.repeat(46)} bbbbbbbb <b id=a>k</b> [x] foo\n`;
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			proseWrap: 'always' as const,
		};
		const plain = await format(input, { ...options, plugins: [] });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);
	});

	test.each([
		['form feed', '\f'],
		['vertical tab', '\v'],
	])('keeps a task checked when a %s follows `[ ]`', async (_, space) => {
		const input = `- [ ]${space}<img src=x> [x]\n`;
		const options = { ...WRAPPING_OPTIONS, printWidth: 21 };
		const plain = await format(input, { ...options, plugins: [] });
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test.each([
		{
			effect: 'put a split checkbox on one line',
			input: '- [\n  ]\f<kbd   id="x"   >k</kbd>\n',
			printWidth: 24,
		},
		{
			effect: 'move the text below a checkbox',
			input: '- \v[ ] <img   src=x>\n',
			printWidth: 20,
		},
		{
			effect: 'split a checkbox across lines',
			input: '- [ ]\v<img src=x>\n',
			printWidth: 18,
		},
	])('rejects edits that would $effect', async ({ input, printWidth }) => {
		const options = { ...WRAPPING_OPTIONS, printWidth };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});

	test('preserves a link definition after extra space following a checkbox', async () => {
		const input = '- [ ]  [a]:u\n  <br   >\n\n[a]\n\n[a]: v\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 18 };
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe('- [ ] [a]:u\n      <br   >\n\n[a]\n\n[a]: v\n');
		expect(notices).toHaveLength(1);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('formats a visible label after extra space following a checkbox', async () => {
		const input = '- [ ]  [WIP]: update the guide <br   >\n';
		const expected = '- [ ] [WIP]: update the guide <br />\n';

		await expect(format(input, WRAPPING_OPTIONS)).resolves.toBe(expected);
	});

	test('formats later paragraphs when it preserves a checkbox in the first', async () => {
		const input = '- [ ]\f<img src=x> [x]\n\n    bar <b   >x</b>\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 21 };
		const plain = await format(input, { ...options, plugins: [] });
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(plain.replace('<b   >', '<b>'));
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'a block quote',
			input: "> [ ] Press <kbd\n> title='T'>[x]</kbd> foo\n",
			output: '> [ ] Press <kbd title="T">[x]</kbd> foo\n',
		},
		{
			context: 'an ordinary list item',
			input: "- Press <kbd\n  title='T'>[x]</kbd> to close\n",
			output: '- Press <kbd title="T">[x]</kbd> to close\n',
		},
	])(
		'joins a split tag before a checked marker in $context',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('joins split tags in unchecked items without a checked marker', async () => {
		const input = "- [ ] Press <kbd\n  title='Toggle'>foo</kbd> to close\n";
		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			'- [ ] Press <kbd title="Toggle">foo</kbd> to close\n'
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('leaves a leading link to Prettier when it wraps in a task’s second paragraph', async () => {
		const input = "- [ ] foo\n\n  <a\n  href='foo'>\n  bar</a>\n";
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			await format(output, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
	});

	test('lays out inline tags after task list checkboxes', async () => {
		const input =
			'- [ ] foo<span   title="bar" data-description="baz" data-label="qux" data-value="qu">corge</span>\n';
		const expectedOutput = `- [ ] foo<span title="bar" data-description="baz" data-label="qux" data-value="qu">corge</span>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out leading tags with a break opportunity after them', async () => {
		const input =
			'<span   title="foo" data-description="bar baz qux quux corge" data-label="grault"> **garply** waldo</span>\n';
		const expectedOutput =
			'<span title="foo" data-description="bar baz qux quux corge" data-label="grault"> **garply** waldo</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats tags after task list checkboxes like tags after text', async () => {
		const input = '- [ ] <br   >\n';
		const expectedOutput = '- [ ] <br />\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out inline tags in task items whose text starts like a list item', async () => {
		const input =
			'- [ ] 1. foo\n      bar <span   title="baz" data-label="aaaaaaaaaaaaaaaaaaaaaaaaaaaa">qux</span>\n';
		const expectedOutput =
			'- [ ] 1. foo\n      bar <span title="baz" data-label="aaaaaaaaaaaaaaaaaaaaaaaaaaaa">qux</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out inline tags in task items whose text starts with emphasis', async () => {
		const input =
			'- [ ] **foo** bar <span   title="ttttttttttttttttttttttttttttttttttttt">baz</span>\n';
		const expectedOutput =
			'- [ ] **foo** bar <span title="ttttttttttttttttttttttttttttttttttttt">baz</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out inline tags in task items whose text starts on the next line', async () => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			printWidth: 42,
			proseWrap: 'never',
		} as const;
		const input = '- [ ] \n  **foo** <span   title="bar">baz</span>\n';
		const expectedOutput = '- [ ] **foo** <span title="bar">baz</span>\n';

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('lays out inline tags in task items with spaces after their checkboxes', async () => {
		const input =
			'- [ ]  ## foo bar <span   title="tttttttttttttttttttttttttttttttttttttt">baz</span>\n';
		const expectedOutput =
			'- [ ] ## foo bar <span title="tttttttttttttttttttttttttttttttttttttt">baz</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out inline tags in paragraphs that continue lazily with equals signs', async () => {
		const input =
			'> foo <span   title="bar" data-description="baz" data-label="qux" data-value="quux" id="corge">grault</span> garply\n===\n';
		const expectedOutput =
			'> foo <span title="bar" data-description="baz" data-label="qux" data-value="quux" id="corge">grault</span> garply\n> \\===\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out leading tags with backslash hard breaks attached', async () => {
		const input =
			'<span   title="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb">\\\nfoo</span>\n';
		const expectedOutput =
			'<span title="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb">\\\nfoo</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps inline tags with whitespace before their closing tags on one line', async () => {
		const input =
			'foo<span   title="ttttttttttttttttttttttttttttttttttttttttttttttttttt">bar </span> baz\n';
		const expectedOutput =
			'foo<span title="ttttttttttttttttttttttttttttttttttttttttttttttttttt">bar </span> baz\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps inline selects on one line when they fit', async () => {
		const input =
			'foo <select   name="bar"><option>baz</option></select> qux\n';
		const expectedOutput =
			'foo <select name="bar"><option>baz</option></select> qux\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps inline lists on one line when they fit', async () => {
		const input = '- foo <ul   class="bar"><li>baz</li></ul> qux\n';
		const expectedOutput = '- foo <ul class="bar"><li>baz</li></ul> qux\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps inline selects before whitespace on one line when their tags fit', async () => {
		const input =
			'foo <select   class="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"> <option>bar</option></select>\n';
		const expectedOutput =
			'foo <select class="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"> <option>bar</option></select>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('normalizes attributes of inline selects', async () => {
		const input =
			'foo <select   NAME="bar" DISABLED><option>baz</option></select> qux\n';
		const expectedOutput =
			'foo <select name="bar" disabled><option>baz</option></select> qux\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Line Breaks', () => {
	const referenceImage = '![bar <i>baz</i>][qux]';
	const referenceDefinition = '\n\n[qux]: /quux\n';
	const equalityParagraph =
		'JavaScript compares both the type and the value of its operands when you write === <abbr title=StrictEqualityComparisonOperatorForJavaScriptValuesInCode>strict equality</abbr> in code reviews.';

	// Formatting shortens the link, which moves literal text after it.
	const spacedLink = "<a href='foo'   title='bar'>link</a>";
	const formattedLink = '<a href="foo" title="bar">link</a>';
	const literalTail = 'element for media files here.';

	// Check this section’s example from `SPEC.md`.
	test('keeps a link on the line of a leading inline image', async () => {
		const input = `<img src="https://prettier.io/icon.png" width="16" alt=""> [Read about formatting options](https://prettier.io/docs/options)
`;
		const expectedOutput = `<img src="https://prettier.io/icon.png" width="16" alt="" /> [Read about formatting options](https://prettier.io/docs/options)
`;

		const output = await format(input, WRAPPING_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, WRAPPING_OPTIONS)).resolves.toBe(output);
	});

	test.each([
		{
			context: 'at the root',
			marker: '===',
			prefix: '',
			printWidth: 80,
		},
		{
			context: 'in a list item',
			marker: '=',
			prefix: '- ',
			printWidth: 80,
		},
		{
			context: 'in a block quote',
			marker: '---',
			prefix: '> ',
			printWidth: 82,
		},
	])(
		'rejects a paragraph that wrapping would make a heading $context',
		async ({ marker, prefix, printWidth }) => {
			const paragraph = `${prefix}${equalityParagraph.replace('===', marker)}\n`;
			const input = `Press <kbd   >S</kbd>.\n\n${paragraph}\nPress <kbd   >Q</kbd>.\n`;
			const options = { ...WRAPPING_OPTIONS, printWidth };
			const plain = await format(input, { ...options, plugins: [] });

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(plain.replaceAll('<kbd   >', '<kbd>'));
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects a paragraph that would split before a lazy setext underline', async () => {
		const input = `> ${equalityParagraph.replace('===', '=')}\\\n---\\\n===\n`;
		const plain = await format(input, { ...WRAPPING_OPTIONS, plugins: [] });

		const { notices, output } = await formatWithNotices(
			input,
			WRAPPING_OPTIONS
		);

		expect(output).toBe(plain);
		await expect(format(output, WRAPPING_OPTIONS)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	});

	test('formats a wrapped paragraph whose first line remains part of it', async () => {
		const input = `${equalityParagraph.replace('===', 'now')}\n`;
		const expectedOutput = await format(
			input.replace(
				'title=StrictEqualityComparisonOperatorForJavaScriptValuesInCode',
				'title="StrictEqualityComparisonOperatorForJavaScriptValuesInCode"'
			),
			{ ...WRAPPING_OPTIONS, plugins: [] }
		);

		const { notices, output } = await formatWithNotices(
			input,
			WRAPPING_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, WRAPPING_OPTIONS)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{ element: 'hr', printWidth: 34, tag: '<hr class=foo>' },
		{ element: 'source', printWidth: 36, tag: '<source srcset=foo>' },
	])(
		'rejects a paragraph that would wrap `$element` into a block',
		async ({ printWidth, tag }) => {
			const paragraph = `See illustration ${tag} and [setup](setup.md).\n`;
			const input = `Press <kbd   >S</kbd>.\n\n${paragraph}\nPress <kbd   >Q</kbd>.\n`;
			const options = { ...WRAPPING_OPTIONS, printWidth };
			const plain = await format(paragraph, { ...options, plugins: [] });
			const expectedOutput = `Press <kbd>S</kbd>.\n\n${plain}\nPress <kbd>Q</kbd>.\n`;

			const { notices, output } = await formatWithNotices(input, options);

			expect(plain).toBe(
				`See illustration ${tag}\nand [setup](setup.md).\n`
			);
			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'an opening tag',
			paragraph: `Use ${spacedLink} a a a <source ${literalTail}\n`,
			plain: `Use ${spacedLink} a a\na <source ${literalTail}\n`,
			printWidth: 44,
		},
		{
			context: 'a closing tag',
			paragraph: `Use ${spacedLink} a a a </source ${literalTail}\n`,
			plain: `Use ${spacedLink} a a\na </source ${literalTail}\n`,
			printWidth: 44,
		},
		{
			context: 'a tag name ending in a form feed',
			paragraph: `Use ${spacedLink} a a a <div\fx ${literalTail}\n`,
			plain: `Use ${spacedLink} a a\na <div\fx ${literalTail}\n`,
			printWidth: 44,
		},
		{
			context: 'a block quote',
			paragraph: `> Use ${spacedLink} a a a <source ${literalTail}\n`,
			plain: `> Use ${spacedLink} a a\n> a <source ${literalTail}\n`,
			printWidth: 46,
		},
		{
			context: 'a lazy block quote line',
			paragraph: `> Use ${spacedLink} a\na a <source ${literalTail}\n`,
			plain: `> Use ${spacedLink} a a\n> a <source ${literalTail}\n`,
			printWidth: 46,
		},
		{
			context: 'a list item',
			paragraph: `- Use ${spacedLink} a a a <source ${literalTail}\n`,
			plain: `- Use ${spacedLink} a a\n  a <source ${literalTail}\n`,
			printWidth: 46,
		},
		{
			context: 'a wide list marker',
			paragraph: `10. Use ${spacedLink} a a a <source ${literalTail}\n`,
			plain: `10. Use ${spacedLink} a a\n    a <source ${literalTail}\n`,
			printWidth: 48,
		},
		{
			context: 'a lazy line of a list item in a block quote',
			paragraph: `> - Use ${spacedLink} a\n> a a <source ${literalTail}\n`,
			plain: `> - Use ${spacedLink} a a\n>   a <source ${literalTail}\n`,
			printWidth: 48,
		},
	])(
		'rejects a paragraph if wrapping starts a block at $context',
		async ({ paragraph, plain, printWidth }) => {
			const input = `Press <kbd   >S</kbd>.\n\n${paragraph}\nPress <kbd   >Q</kbd>.\n`;
			const options = { ...WRAPPING_OPTIONS, printWidth };
			const expectedOutput = `Press <kbd>S</kbd>.\n\n${plain}\nPress <kbd>Q</kbd>.\n`;

			const { notices, output } = await formatWithNotices(input, options);

			await expect(
				format(paragraph, { ...options, plugins: [] })
			).resolves.toBe(plain);
			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'in a list item',
			input: '- See <img src="foo.png"> <source>poster\n\n\t<!-- prettier-ignore -->\n',
			printWidth: 42,
		},
		{
			context: 'in a list item in a block quote',
			input: '> - See <img src="foo.png"> <source>poster\n>\n> \t<!-- prettier-ignore -->\n',
			printWidth: 44,
		},
		{
			context: 'inside code in a shortcut reference label',
			input: '- See <img src="foo.png"> [`npm run <source>`]\n\n\t<!-- prettier-ignore -->\n\n[`npm run <source>`]: /docs\n',
			printWidth: 46,
		},
		{
			context: 'inside code in a collapsed reference label',
			input: '- See <img src="foo.png"> [`npm run <source>`][]\n\n\t<!-- prettier-ignore -->\n\n[`npm run <source>`]: /docs\n',
			printWidth: 48,
		},
	])(
		'rejects a paragraph that Prettier would wrap without list indentation $context',
		async ({ input, printWidth }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth };
			const expectedOutput = await format(input, {
				...options,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'in a code span',
			input: '- Press <kbd   >Ctrl</kbd> to stop, then run `npm run\n  build` again.\n',
			output: '- Press <kbd>Ctrl</kbd> to stop, then run `npm run\nbuild` again.\n',
		},
		{
			context: 'in a code span in a block quote',
			input: '> Press <kbd   >Ctrl</kbd> to stop, then run `npm run\n> build` again.\n',
			output: '> Press <kbd>Ctrl</kbd> to stop, then run `npm run\nbuild` again.\n',
		},
		{
			context: 'in a code span in emphasis',
			input: '- *Run `npm run\n  build`* after you press <kbd   >Ctrl</kbd>.\n',
			output: '- _Run `npm run\nbuild`_ after you press <kbd>Ctrl</kbd>.\n',
		},
		{
			context: 'in a code span in link text',
			input: '- Press <kbd   >Ctrl</kbd> and see [`npm run\n  build`](/docs/build).\n',
			output: '- Press <kbd>Ctrl</kbd> and see [`npm run\nbuild`](/docs/build).\n',
		},
		{
			context: 'in a code span in a full reference link',
			input: '- Press <kbd   >Ctrl</kbd> and see [`npm run\n  build`][docs].\n\n[docs]: /docs/build\n',
			output: '- Press <kbd>Ctrl</kbd> and see [`npm run\nbuild`][docs].\n\n[docs]: /docs/build\n',
		},
		{
			context: 'in a link title',
			input: '- Press <kbd   >Ctrl</kbd> and read [the guide](/guide "Build\n  steps").\n',
			output: '- Press <kbd>Ctrl</kbd> and read [the guide](/guide "Build\nsteps").\n',
		},
		{
			context: 'in an image title',
			input: '- Press <kbd   >Ctrl</kbd> as in ![the dialog](/dialog.png "Build\n  steps").\n',
			output: '- Press <kbd>Ctrl</kbd> as in ![the dialog](/dialog.png "Build\nsteps").\n',
		},
		{
			context: 'in an image description',
			input: '- Press <kbd   >Ctrl</kbd> as in ![the build\ndialog](/dialog.png).\n',
			output: '- Press <kbd>Ctrl</kbd> as in ![the build\ndialog](/dialog.png).\n',
		},
		{
			context: 'in a reference image description',
			input: '- Press <kbd   >Ctrl</kbd> as in ![the build\ndialog][dialog].\n\n[dialog]: /dialog.png\n',
			output: '- Press <kbd>Ctrl</kbd> as in ![the build\ndialog][dialog].\n\n[dialog]: /dialog.png\n',
		},
		{
			context:
				'in a code span that Prettier prints without list indentation',
			input: '- See <img src="foo.png"> <b   >poster</b> `npm run\n  build`\n\n\t<!-- prettier-ignore -->\n',
			output: '- See <img src="foo.png" /> <b>poster</b> `npm run\nbuild`\n\n  <!-- prettier-ignore -->\n',
		},
	])(
		'formats a paragraph that continues without prefixes after a break $context',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test.each([
		{
			context: 'a tag that cannot interrupt a paragraph',
			input: `Use ${spacedLink} a a a <span ${literalTail}\n`,
			output: `Use ${formattedLink} a a a\n<span ${literalTail}\n`,
			printWidth: 44,
		},
		{
			context: 'a form feed before the tag',
			input: `Use ${spacedLink} a a a \f<source ${literalTail}\n`,
			output: `Use ${formattedLink} a a a\n\f<source ${literalTail}\n`,
			printWidth: 44,
		},
		{
			context: 'an escaped tag',
			input: `Use ${spacedLink} a a a \\<source ${literalTail}\n`,
			output: `Use ${formattedLink} a a a\n\\<source ${literalTail}\n`,
			printWidth: 44,
		},
		{
			context: 'a task item line indented past its content',
			input: `- [ ] Use ${spacedLink} a a a <source ${literalTail}\n`,
			output: `- [ ] Use ${formattedLink} a a a\n      <source ${literalTail}\n`,
			printWidth: 50,
		},
	])(
		'formats wrapped text that stays inline after $context',
		async ({ input, output: expectedOutput, printWidth }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth };

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toStrictEqual([]);
		}
	);

	test('keeps plain Prettier’s wrap of a paragraph without raw HTML', async () => {
		const paragraph = `Use the link a a a a <source ${literalTail}\n`;
		const input = `Press <kbd   >S</kbd>.\n\n${paragraph}`;
		const options = { ...WRAPPING_OPTIONS, printWidth: 26 };
		const plain = await format(paragraph, { ...options, plugins: [] });

		const { notices, output } = await formatWithNotices(input, options);

		expect(plain).toBe(
			'Use the link a a a a\n<source element for media\nfiles here.\n'
		);
		expect(output).toBe(`Press <kbd>S</kbd>.\n\n${plain}`);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('rejects a paragraph that plain Prettier also wraps into a block', async () => {
		const input = `10. Use ${spacedLink} a a a <source ${literalTail}\n`;
		const options = { ...WRAPPING_OPTIONS, printWidth: 16 };
		const plain = await format(input, { ...options, plugins: [] });

		const { notices, output } = await formatWithNotices(input, options);

		expect(plain).toBe(
			`10. Use\n    ${spacedLink}\n    a a a\n    <source\n    element for\n    media files\n    here.\n`
		);
		expect(output).toBe(plain);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	});

	test('formats a tag that can start a continuation line', async () => {
		const input =
			'See illustration <br class=foo> and [setup](setup.md).\n';
		const expectedOutput =
			'See illustration\n<br class="foo" /> and\n[setup](setup.md).\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 32 };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('keeps mixed-case CDATA inside a formatted inline attribute', async () => {
		const input =
			"foo bar <img srcset='<![cdata[ 1x, baz.png 2x' alt='qux'>\n\nAfter **bold**\n";
		const expectedOutput =
			'foo bar <img srcset="<![cdata[ 1x, baz.png 2x" alt="qux" />\n\nAfter **bold**\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			printWidth: 30,
			tabWidth: 1,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test.each([
		{
			context: 'a collapsed image tag',
			input: "<img\n  src='foo.png'>\f\n**bold**\n",
		},
		{
			context: 'a space after a collapsed tag',
			input: "<meta\n  name='foo'> \f\n**bold**\n",
		},
	])(
		'rejects a form feed that starts an HTML block after $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'a collapsed image tag',
			prefix: "<img\n  src='foo.png'>\f\n",
		},
		{
			context: 'a space after a collapsed tag',
			prefix: "<meta\n  name='foo'> \f\n",
			proseWrap: 'preserve' as const,
		},
		{
			context: 'an opening tag paired across the image',
			prefix: "<span\n  id='foo'>\f\n",
			closing: '</span>',
		},
		{
			context: 'an already complete tag',
			prefix: "<img src='foo.png'>\f\n",
		},
		{
			context: 'a collapsed tag in a quoted list',
			prefix: "> - <img\n>     src='foo.png'>\f\n>   ",
		},
	])(
		'rejects a block start before a reference image after $context',
		async ({ closing = '', prefix, proseWrap }) => {
			const input = `${prefix}${referenceImage}${closing}${referenceDefinition}`;
			const options = { ...SPEC_EXAMPLE_OPTIONS, proseWrap };
			const expectedOutput = await format(input, {
				...options,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(1);
		}
	);

	test('keeps a complete tag on the second line of a paragraph', async () => {
		const input = "Intro\n<img\n  src='foo.png'>\f\n**bold**\n";
		const expectedOutput = 'Intro\n<img src="foo.png" />\f\n**bold**\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			proseWrap: 'preserve',
		} satisfies Options;

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('keeps an inline tag after a task checkbox before a reference image', async () => {
		const input = `> - [x] <img\n>         src='foo.png'>\f\n>       ${referenceImage}${referenceDefinition}`;
		const expectedOutput = `> - [x] <img src="foo.png" />\f\n>       ${referenceImage}${referenceDefinition}`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('keeps a search tag inside an inline attribute before a reference image', async () => {
		const input = `<img srcset='<search 1x, foo.png 2x' alt='corge'> ${referenceImage}${referenceDefinition}`;
		const expectedOutput = `<img srcset="<search 1x, foo.png 2x" alt="corge" /> ${referenceImage}${referenceDefinition}`;
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			printWidth: 30,
			tabWidth: 1,
		};

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('rejects a paragraph if an inline `search` tag would become a block', async () => {
		const input = 'Intro text\n    <search  id="foo">Site</search>\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			proseWrap: 'preserve',
		} satisfies Options;

		const expectedOutput = await format(input, {
			...options,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	});

	test('formats raw HTML before text like a delimiter row when wrapping prose', async () => {
		const input = 'foo <b   >bar</b> :---\n';
		const expectedOutput = 'foo <b>bar</b> :---\n';

		const output = await format(input, WRAPPING_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, WRAPPING_OPTIONS)).resolves.toBe(output);
	});

	test.each([
		{
			context: 'with a form feed beside a pipe',
			input: 'Shows the status icons <img src=foo> -\f|\n',
		},
		{
			context: 'with a vertical tab beside a pipe',
			input: 'Shows the status icons <img src=foo> -\v|\n',
		},
		{
			context: 'with a form feed before its hyphens',
			input: 'Show the status icons <img src=foo> \f---\n',
		},
		{
			context: 'with a vertical tab before its hyphens',
			input: 'Show the status icons <img src=foo> \v---\n',
		},
		{
			context: 'in a list item',
			input: '- Show the status icon <img src=foo> -\f|\n',
		},
		{
			context: 'in a block quote',
			input: '> Show the menu icons <img src=foo> \v---\n',
		},
		{
			context: 'on a later line',
			input: 'The toolbar lists each of the buttons\nand shows their status <img src=foo> -\f|\n',
		},
		{
			context: 'with two cells and a form feed before the pipe',
			input: 'Name | Show the icons <img src=foo> -\f|-\n',
		},
		{
			context: 'with two cells and a form feed after the pipe',
			input: 'Name | Show the icons <img src=foo> -|\f-\n',
		},
	])(
		'rejects a paragraph if wrapping would start a delimiter row $context',
		async ({ input }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth: 40 };
			const plain = await format(input, { ...options, plugins: [] });

			const first = await formatWithNotices(input, options);
			const second = await formatWithNotices(first.output, options);

			expect(plain).toBe(input);
			expect(first.output).toBe(plain);
			expect(second.output).toBe(first.output);
			expect(first.notices).toHaveLength(1);
			expect(second.notices).toHaveLength(1);
		}
	);

	test('formats wrapped text that starts with a hyphen and a form feed', async () => {
		const input = 'Shows the status icons <img src=foo> -\fx\n';
		const expectedOutput =
			'Shows the status icons <img src="foo" />\n-\fx\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 40 };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('joins line breaks after leading tags that fit on one line', async () => {
		const input = '<span\n    title="foo">\nbar</span>\n';
		const expectedOutput = '<span title="foo"> bar</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects layouts that leave leading tags alone before hard line breaks', async () => {
		const input = '<span\n    title="foo">  \nbar</span>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps backslash hard breaks after leading tags', async () => {
		const input = '<span\n    title="foo">\\\nbar</span>\n';
		const expectedOutput = '<span title="foo">\\\nbar</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('joins soft breaks after leading tags without changing their layout', async () => {
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 40 };
		const input =
			'<span\n    title="foo" class="bar">\n**baz** qux quux</span>\n';
		const expectedOutput =
			'<span title="foo" class="bar"> **baz** qux quux</span>\n';

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('lays out inline tags in task items whose text starts like a heading', async () => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			proseWrap: 'always',
		} as const;
		const input =
			'- [ ] ## Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor <span   title="foo" data-description="bar" data-label="baz">qux</span> quux\n';
		const expectedOutput =
			'- [ ] ## Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod\n      tempor\n      <span title="foo" data-description="bar" data-label="baz">qux</span> quux\n';

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('keeps line breaks inside links after leading tags', async () => {
		const input = '<span   >[  \nfoo](bar)</span>\n';
		const expectedOutput = '<span>[  \nfoo](bar)</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lays out inline tags regardless of their line breaks in the source', async () => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			printWidth: 70,
			proseWrap: 'always',
		} as const;
		const expectedOutput =
			'foo bar baz qux quux corge grault garply waldo fred plugh xyzzy\n<span title="thud">foo</span>\n';

		const output = await format(
			'foo bar baz qux quux corge grault garply waldo fred plugh xyzzy <span title="thud">foo</span>\n',
			options
		);
		const splitOutput = await format(
			'foo bar baz qux quux corge grault garply waldo fred plugh xyzzy <span\n    title="thud">foo</span>\n',
			options
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(splitOutput).toBe(expectedOutput);
	});

	test('rejects a paragraph if wrapping would start an HTML comment block', async () => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			proseWrap: 'always',
		} as const;
		const input =
			'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor <!-- foo --> incididunt\n';
		const expectedOutput = await format(input, { ...options, plugins: [] });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	});

	test('keeps content after leading tags when wrapping prose', async () => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			proseWrap: 'always',
		} as const;
		const input =
			'<span   title="foo bar baz qux quux corge grault garply waldo fred plugh"> **xyzzy** thud</span>\n';
		const expectedOutput =
			'<span title="foo bar baz qux quux corge grault garply waldo fred plugh"> **xyzzy**\nthud</span>\n';

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test.each(['pre', 'script', 'style', 'textarea'])(
		'keeps the line break before a `</%s>` tag in a paragraph',
		async (name) => {
			const input = `Copyright <year>\n</${name}> tail\n`;

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(input);
			expect(notices).toHaveLength(1);
		}
	);

	test('keeps inline comments after hard line breaks inside links', async () => {
		const input = '[foo  \n](bar)<!-- baz -->\n';

		await expect(format(input, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(input);
	});

	test.each([
		{
			context: 'after a hyphen',
			input: 'Use the dark logo - <source srcset="dark.png"> in the header\n',
			printWidth: 20,
		},
		{
			context: 'after a number sign',
			input: 'Use the dark logo # <source srcset="dark.png"> in the header\n',
			printWidth: 20,
		},
		{
			context: 'after a hyphen in a short paragraph',
			input: 'Steps - <source srcset="dark.png">\n',
			printWidth: 8,
		},
	])(
		'rejects a layout that starts a line with a `source` tag $context',
		async ({ input, printWidth }) => {
			const options = { ...WRAPPING_OPTIONS, printWidth };

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(
				await format(input, { ...options, plugins: [] })
			);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects a paragraph that starts with a tag that starts an HTML block in GFM', async () => {
		const input = '<source srcset="dark.png"> in the header.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});

	test('rejects a tag after a hard line break that starts an HTML block in GFM', async () => {
		const input = 'Watch the clip\\\n<source src="foo.mp4"> now.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});
});

describe('Standalone Tags', () => {
	// Check this section’s example from `SPEC.md`.
	test('prints a standalone void tag across lines', async () => {
		const input = `<img src="https://prettier.io/icon.png"
     width="64" alt="Prettier">
`;
		const expectedOutput = `<img
    src="https://prettier.io/icon.png"
    width="64"
    alt="Prettier"
/>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		{
			context: 'in a block quote',
			input: '> <img src="https://prettier.io/icon.png"\n>      width="64" alt="Prettier">\n',
			output: '> <img\n>     src="https://prettier.io/icon.png"\n>     width="64"\n>     alt="Prettier"\n> />\n',
		},
		{
			context: 'in a list item',
			input: '- <img src="https://prettier.io/icon.png"\n  width="64" alt="Prettier">\n',
			output: '- <img\n      src="https://prettier.io/icon.png"\n      width="64"\n      alt="Prettier"\n  />\n',
		},
		{
			context:
				'when the tag and its only attribute exceed the print width',
			input: '<img\n    src="https://raw.githubusercontent.com/prettier/prettier/main/website/static/icon.png">\n',
			output: '<img\n    src="https://raw.githubusercontent.com/prettier/prettier/main/website/static/icon.png"\n/>\n',
		},
	])(
		'splits a standalone void tag across lines $context',
		async ({ input, output: expectedOutput }) => {
			const output = await format(input, SPEC_EXAMPLE_OPTIONS);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);

	test.each([
		['double', 'src="guide.png"'],
		['single', "src='guide.png'"],
	])(
		'formats a standalone image with %s quotes when list markers realign',
		async (_, source) => {
			const input = `1. - a\n2. <img\n       ${source}\n       alt="Guide"\n   />\n`;
			const { notices, output } = await formatWithNotices(
				input,
				WRAPPING_OPTIONS
			);

			expect(notices).toStrictEqual([]);
			expect(output).toBe(
				'1.  - a\n2. <img\n       src="guide.png"\n       alt="Guide"\n   />\n'
			);
			await expect(format(output, WRAPPING_OPTIONS)).resolves.toBe(
				'1.  - a\n2.  <img\n        src="guide.png"\n        alt="Guide"\n    />\n'
			);
		}
	);

	test('supports `htmlFragmentBracketSameLine` on standalone void tags', async () => {
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlFragmentBracketSameLine: true,
		};
		const input =
			'<img src="https://prettier.io/icon.png"\n     width="64" alt="Prettier">\n';
		const expectedOutput =
			'<img\n    src="https://prettier.io/icon.png"\n    width="64"\n    alt="Prettier" />\n';

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test.each([
		{
			context: 'with one attribute when the tag fits on one line',
			input: '<img\n    src="https://prettier.io/icon.png">\n',
		},
		{
			context: 'with a line break in an attribute value',
			input: '<img src="https://prettier.io/icon.png"\n    alt="Prettier\nlogo">\n',
		},
	])('rejects a standalone void tag $context', async ({ input }) => {
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
	});

	test('rejects a single-attribute tag that fits the full HTML width in a block quote', async () => {
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 20 };
		const input = '> <img\n>   src="ab.png">\n';
		const expectedOutput = await format(input, { ...options, plugins: [] });

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toHaveLength(1);
	});

	test('splits a single-attribute tag wider than the full HTML width in a block quote', async () => {
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 18 };
		const input = '> <img\n>   src="ab.png">\n';
		const expectedOutput = '> <img\n>     src="ab.png"\n> />\n';

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});
});

describe('Single Lines', () => {
	// Check this section’s example from `SPEC.md`.
	test('keeps tags on one line in headings and table rows', async () => {
		const input = `# <img src="https://prettier.io/icon.png" width="32" alt=""> Editor setup

| Editor | Setup |
| --- | --- |
| Web IDE | <a href='https://prettier.io/docs/editors' title='Editor integration'>Setup guide</a> |
`;
		const expectedOutput = `# <img src="https://prettier.io/icon.png" width="32" alt="" /> Editor setup

| Editor  | Setup                                                                                 |
| ------- | ------------------------------------------------------------------------------------- |
| Web IDE | <a href="https://prettier.io/docs/editors" title="Editor integration">Setup guide</a> |
`;
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlFragmentSingleAttributePerLine: true,
		} satisfies Options;

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('keeps inline HTML in headings and table rows on one line', async () => {
		const input = `# foo <span   title="bar"   class="baz">qux</span>

| quux |
| - |
| <span   title="corge grault"   class="garply">waldo</span> |

![fred <span title = "plugh">xyzzy</span>](thud)
`;

		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlFragmentSingleAttributePerLine: true,
		} satisfies Options;

		const expectedOutput = `# foo <span title="bar" class="baz">qux</span>

| quux                                                   |
| ------------------------------------------------------ |
| <span title="corge grault" class="garply">waldo</span> |

![fred <span title = "plugh">xyzzy</span>](thud)
`;

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});
});

describe('Content Preservation', () => {
	// Check this section’s example from `SPEC.md`.
	test('keeps text in an HTML block literal', async () => {
		const input = `<a href="https://prettier.io/docs/install">
**Install Prettier locally**
</a>
`;
		const expectedOutput = `<a href="https://prettier.io/docs/install">
    **Install Prettier locally**
</a>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats table syntax as HTML text in a block that runs to a blank line', async () => {
		const input =
			'<div>\n</div>\n| bar | baz |\n|---|---|\n| <b   >qux</b> | quux |\n';
		const expectedOutput =
			'<div></div>\n| bar | baz | |---|---| | <b>qux</b> | quux |\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps lone brackets inside comments in HTML blocks', async () => {
		const input = '<div   ><span><!-- foo\n>\nbar --></span></div>\n';
		const expectedOutput =
			'<div>\n    <span\n        ><!-- foo\n>\nbar --></span\n    >\n</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps a comment’s lone bracket when its formatted fragment would split', async () => {
		const input = '<div><span>\n\n<!-- foo\n>\nbar --></span></div>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);
	});

	test('keeps the opening tag of an HTML block on its own line', async () => {
		const input = `<span   title = "foo"   class = "bar">
**baz**
</span>
`;
		const expectedOutput = `<span title="foo" class="bar">
    **baz**
</span>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects a region where the HTML formatter adds a blank line in a comment', async () => {
		const input =
			'<!--[if IE]>\n<script type="text/markdown">\n# Heading\nText.\n</script>\n<![endif]-->\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'after the checkbox paragraph',
			input: '- [ ] Note\n\n  <pre   title="Setup" class="output">one\n  two\n  </pre>\n',
			options: { singleAttributePerLine: true },
		},
		{
			context: 'between Markdown blocks',
			input: '- [x] Install\n\n  <div   class="note">\n  <pre>npm install\n    --save-dev prettier</pre>\n  </div>\n\n  Then format.\n',
			options: {},
		},
	])(
		'rejects a task item HTML block indented by the checkbox width $context',
		async ({ input, options: rowOptions }) => {
			const options = { ...SPEC_EXAMPLE_OPTIONS, ...rowOptions };

			// Only the block after the checkbox paragraph moves outside the
			// list item, where the plugin can format it on the next pass.
			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(
				await format(input, { ...options, plugins: [] })
			);
			expect(notices).toHaveLength(1);
		}
	);
});

describe('Normalization', () => {
	// Check this section’s example from `SPEC.md`.
	test('makes omitted closing tags explicit', async () => {
		const input = `<ul><li>CSS<li>JavaScript<li>Markdown</ul>
`;
		const expectedOutput = `<ul>
    <li>CSS</li>
    <li>JavaScript</li>
    <li>Markdown</li>
</ul>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('lowercases inline tag names', async () => {
		const input = 'foo <SPAN   title="bar">baz</SPAN  >\n';
		const expectedOutput = 'foo <span title="bar">baz</span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps the case of custom element names', async () => {
		const input = 'foo <MyTag   >bar</MyTag>\n';
		const expectedOutput = 'foo <MyTag>bar</MyTag>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects an attribute blank line that would expose Markdown', async () => {
		const input =
			'<div onclick="md`# Heading\nText.`">Open</div>\n\n<div   >Next step</div>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replace('<div   >', '<div>');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('keeps an attribute blank line inside a delimited HTML block', async () => {
		const input = '<pre onclick="md`# Heading\nText.`">Open</pre>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			parser: 'html',
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Rejected Regions', () => {
	// Check this section’s example from `SPEC.md`.
	test('falls back to plain Prettier for a region with unclosed placeholders', async () => {
		const input = `Copyright © <year> <copyright-holder>.  <a href='LICENSE'>MIT License</a>.

Read the <a href='CONTRIBUTING.md'>contributing guide</a> before opening a pull request.
`;
		const expectedOutput = `Copyright © <year> <copyright-holder>. <a href='LICENSE'>MIT License</a>.

Read the <a href="CONTRIBUTING.md">contributing guide</a> before opening a pull request.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats a nested block after rejecting an outer region that would split', async () => {
		const input =
			'- <div>\n\n  text\n\n  <!-- Comment --></div>\n  - <p   >nested</p>\n\n- <p   >item 2</p>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replaceAll('<p   >', '<p>');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('keeps nested Markdown after rejecting successive HTML blocks', async () => {
		const input = `- <div>

  text

  <!-- Comment 1 --></div>
  <!-- Comment 2 --><div   >foo</div>
  - nested

- <p   >item 2</p>
`;
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replace('<p   >item 2', '<p>item 2');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(2);
	});

	test('formats nested HTML when an earlier outer fragment would split', async () => {
		const input =
			'- <div onclick="md`# Heading\n  <div>Text</div>`">\n\n  text\n\n  <!-- Comment --></div>\n  - <p   >nested</p>\n\n- <p   >item 2</p>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replaceAll('<p   >', '<p>');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'a declaration',
			input: '<!DOCTYPE html>\n\nRead the <A   href="guide.html">guide</A> first.\n',
			output: '<!DOCTYPE html>\n\nRead the <a href="guide.html">guide</a> first.\n',
		},
		{
			context: 'a processing instruction with `>` before its end',
			input: '<?xml-stylesheet href="style.css" > ?>\n\nPress <KBD>Enter</KBD>.\n',
			output: '<?xml-stylesheet href="style.css" > ?>\n\nPress <kbd>Enter</kbd>.\n',
		},
		{
			context: 'an `svg` element split across HTML blocks',
			input: '<svg viewBox="0 0 16 16">\n<path d="M8 0"/>\n\n</svg>\n\nPress <KBD>Enter</KBD>.\n',
			output: '<svg viewBox="0 0 16 16">\n<path d="M8 0"/>\n\n</svg>\n\nPress <kbd>Enter</kbd>.\n',
		},
	])(
		'formats the Markdown after the region rejected for $context',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects to the container’s end when a heading closes a raw text element', async () => {
		const input =
			'<div>\n<script>\n\n## Usage </script>\n\n</div>\n\nPress <KBD>Enter</KBD>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});

	test('rejects later HTML when a setext heading leaves a `textarea` open', async () => {
		const input =
			"Release notes <textarea>\n---\n\n<p   class='note'>Keep   this</p>\n\n</textarea>\n";
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);
	});

	test('rejects later HTML after a setext heading with a self-closed `title`', async () => {
		const input =
			"Release notes <svg><title/></svg>\n---\n\n<p   class='note'>Keep   this</p>\n";
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);
	});

	test('rejects the enclosing region after a setext heading leaves `pre` open', async () => {
		const input =
			"Press <KBD>Enter</KBD>.\n\n<section   >\n\nRelease notes <pre>\n---\n\n<p   class='note'>Keep   this</p>\n\n</pre>\n</section>\n";
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			plain.replace('<KBD>Enter</KBD>', '<kbd>Enter</kbd>')
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});
});

describe('Tag Matching', () => {
	// Check this section’s first example from `SPEC.md`.
	test('formats tags that enclose Markdown links and images', async () => {
		const input = `<a href='https://prettier.io'>![Prettier](https://prettier.io/icon.png)</a>

Run Prettier locally<SUP>[install guide](https://prettier.io/docs/install)</SUP>.
`;
		const expectedOutput = `<a href="https://prettier.io">![Prettier](https://prettier.io/icon.png)</a>

Run Prettier locally<sup>[install guide](https://prettier.io/docs/install)</sup>.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	// Check this section’s second example from `SPEC.md`.
	test('falls back to plain Prettier for an element open across HTML blocks', async () => {
		const input = `<ul>
<li>Editor setup

Enable **format on save** for this project.

</ul>

On macOS, press <KBD>⌘</KBD>+<KBD>S</KBD> to save the file.
`;
		const expectedOutput = `<ul>
<li>Editor setup

Enable **format on save** for this project.

</ul>

On macOS, press <kbd>⌘</kbd>+<kbd>S</kbd> to save the file.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats raw HTML around elements generated from Markdown', async () => {
		const input = `foo <b >_bar_</b>

<a   href = "baz">[qux](quux)</a>
`;
		const expectedOutput = `foo <b>_bar_</b>

<a href="baz">[qux](quux)</a>
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats block elements inside paragraphs', async () => {
		const input = 'foo <div   >bar</div> baz\n';
		const expectedOutput = 'foo <div>bar</div> baz\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('pairs raw paragraph tags around Markdown paragraphs', async () => {
		const input = '<p   >\n\nfoo\n\n</p>\n';
		const expectedOutput = '<p>\n\nfoo\n\n</p>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		{
			context: 'block quotes',
			input: '<p   >\n\n> <div   >bar</div>\n\n</p>\n',
			output: '<p>\n\n> <div>bar</div>\n\n</p>\n',
		},
		{
			context: 'list items',
			input: '<p   >\n\n- <div   >bar</div>\n\n</p>\n',
			output: '<p>\n\n- <div>bar</div>\n\n</p>\n',
		},
	])(
		'formats HTML blocks in $context inside raw paragraph tags',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('rejects inline closing tags for elements that an HTML block opens', async () => {
		const input = '<div><a href="foo">\n\nbar\n\n</a></div>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects closing tags that don’t match the open element in block quotes', async () => {
		const input = '> <div>\n><span></div>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('pairs tags across emphasis', async () => {
		const input = '_Press <KBD>Enter_ twice</KBD>.\n';
		const expectedOutput = '_Press <kbd>Enter_ twice</kbd>.\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats block tags in paragraphs of loose lists in block quotes', async () => {
		const input = '> - foo <div   >bar</div>\n>   - baz\n>\n> - qux\n';
		const expectedOutput = '> - foo <div>bar</div>\n>     - baz\n> - qux\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats block tags in paragraphs of lists that open blocks make loose', async () => {
		const input = '- <?foo >\n\n- bar <p   >baz</p>\n';
		const expectedOutput = '- <?foo >\n  \n\n- bar <p>baz</p>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('rejects HTML blocks that close elements inline HTML opens', async () => {
		const input = '- foo <span>\n  <div   >bar</div>\n  </span>\n- baz\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects each element that inline HTML leaves open before an HTML block', async () => {
		const input =
			'- foo <span>\n  <!-- bar --></span>\n  baz <b>\n  <div   >qux</div>\n  </b>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects elements with uppercase names that inline HTML leaves open', async () => {
		const input = '- foo <SPAN>\n  <div   >bar</div>\n  </SPAN>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects closing tags that Markdown separates from their elements', async () => {
		const input =
			'- <span>foo\n  <!-- bar -->\n  </span><b>baz\n  <div   >qux</div>\n  </b>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats HTML blocks that don’t close elements a rejected inline region opens', async () => {
		const input = '- foo <p>bar\n  <div   >qux</div>\n  <!-- quux -->\n';
		const expectedOutput =
			'- foo <p>bar\n  <div>qux</div>\n  <!-- quux -->\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects end tags in HTML blocks for elements that inline HTML opens', async () => {
		const input =
			'- foo <ul><li>bar\n  <!-- baz --></ul>\n  qux\n  <!-- quux -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('adds no closing tags to inline elements that generated elements close', async () => {
		const input =
			'- foo <p>bar\n  <!-- baz -->\n  - qux\n  <!-- quux -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects implicitly closed elements across HTML blocks', async () => {
		const input =
			'<ul>\n<li>foo\n\n<li>bar\n</ul>\n\n<p>baz\n\n<div>qux</div>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects inline elements with uppercase names that close across HTML blocks', async () => {
		const input = '- foo <SPAN>\n  <!-- bar -->\n  baz </SPAN>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects elements that HTML blocks open and later inline HTML closes', async () => {
		const input = '- <!-- foo --><span   >\n  bar </span>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects HTML blocks after elements that HTML blocks open and inline HTML closes', async () => {
		const input =
			'- <!-- foo --><span>\n  bar </span>\n  <div   >baz</div>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects inline elements with omitted closing tags across HTML blocks', async () => {
		const input = '- foo <p   >bar\n  <!-- baz -->\n  qux\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects elements that HTML blocks open inside elements that inline HTML opens', async () => {
		const input =
			'- foo <span>\n  <!-- bar --><b   >\n  baz </b>\n  <!-- qux -->\n  quux</span>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects closing tags that don’t match the open element', async () => {
		const input = '<div><span></div>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects closing tags inside elements Prettier still has open', async () => {
		const input = '<pre><code>foo</pre>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test.each(
		[
			{
				context: 'a lone `</br>`',
				input: 'Install the extension.</br>Restart your editor.\n',
			},
			{
				context: 'a closing `img` tag after its opening tag',
				input: '<p><img src="prettier.svg" alt="Prettier"></img></p>\n',
			},
			{
				context: 'a standalone `img` tag and its closing tag',
				input: '<img src="logo.png" width=200></img>\n',
			},
			{
				context: 'an inline closing `img` tag',
				input: 'See the <img src="prettier.svg" alt="Prettier"></img> logo.\n',
			},
			{
				context: '`<br></br>`',
				input: 'Install the extension.<br></br>Restart your editor.\n',
			},
			{
				context: 'whitespace after `</`',
				input: '<div>Install</ br>Restart</div>\n',
			},
			{
				context: 'an uppercase `</BR>`',
				input: '<div>Install</BR>Restart</div>\n',
			},
			{
				context: '`</hr>` in a table cell',
				input: '| Step |\n| --- |\n| Install</hr>Restart |\n',
			},
			{
				context: '`</br>` in a heading',
				input: '# Install</br>Restart\n',
			},
			{
				context: '`</br>` in a list item',
				input: '- Install</br>Restart\n',
			},
			{
				context: '`</img>` in an element spanning Markdown',
				formats: { '<div   class="logo">': '<div class="logo">' },
				input: '<div   class="logo">\n\n<img src="logo.png"></img> Prettier\n\n</div>\n',
			},
		].flatMap((row) =>
			(['always', 'preserve'] as const).map((proseWrap) => ({
				...row,
				proseWrap,
			}))
		)
	)(
		'rejects only the region with $context when `proseWrap` is `$proseWrap`',
		async ({ formats = {}, input: region, proseWrap }) => {
			const input = `${region}${LATER_HTML}`;
			const options = { ...SPEC_EXAMPLE_OPTIONS, proseWrap };
			let expectedOutput = await format(input, {
				...options,
				plugins: [],
			});

			for (const [tag, formattedTag] of Object.entries({
				...formats,
				'<b   class="bar">': '<b class="bar">',
				"<p   class='qux'>": '<p class="qux">',
			})) {
				expectedOutput = expectedOutput.replace(tag, formattedTag);
			}

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'a comment',
			input: '<!-- Install the extension.</br>Restart your editor. -->\n',
			output: '<!-- Install the extension.</br>Restart your editor. -->\n',
		},
		{
			context: 'a `script` element',
			input: '<script>document.write("Install</br>Restart");</script>\n',
			output: '<script>\n    document.write("Install</br>Restart");\n</script>\n',
		},
		{
			context: 'protected source',
			input: '<!-- prettier-ignore -->\n<p   >Install</br>Restart</p>\n',
			output: '<!-- prettier-ignore -->\n<p   >Install</br>Restart</p>\n',
		},
	])(
		'preserves `</br>` in $context without a notice',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('leaves the later paragraph to plain Prettier when `<div>` follows `</br>` in `p`', async () => {
		const input = '<p>foo</br>\n<div>bar</div>\n\nNext <b   >baz</b>.\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('formats the later paragraph when `</p>` follows `</br>`', async () => {
		const input =
			'<p>foo</br></p>\n<div>bar</div>\n\nNext <b   >baz</b>.\n';
		const plainOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plainOutput.replace('<b   >', '<b>');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('rejects a `pre` element that only self-closing syntax closes', async () => {
		const input = '<pre/>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects a self-closing non-void element even with a matching closing tag', async () => {
		const input = '<div><div   />foo</div>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test.each([
		'area',
		'base',
		'br',
		'col',
		'embed',
		'hr',
		'img',
		'input',
		'link',
		'meta',
		'param',
		'source',
		'track',
		'wbr',
	])('formats `%s` as a void element without a closing tag', async (name) => {
		const input = `See <${name}  title='foo'> here.\n`;
		const expectedOutput = `See <${name} title="foo" /> here.\n`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	const nonVoidNames = ['basefont', 'bgsound', 'frame', 'image', 'keygen'];

	test.each(nonVoidNames)(
		'formats `%s` as a non-void element with a closing tag',
		async (name) => {
			const input = `See <${name}  title='foo'></${name}> here.\n`;
			const expectedOutput = `See <${name} title="foo"></${name}> here.\n`;

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test.each(
		nonVoidNames.flatMap((name) => [
			{ context: 'with a self-closing slash', name, tail: ' />' },
			{ context: 'without a closing tag', name, tail: '>' },
		])
	)('rejects non-void `$name` $context', async ({ name, tail }) => {
		const input = `See <${name}  title='foo'${tail} here.\n`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
		expect(notices).toHaveLength(1);
	});

	test('keeps a supplied closing tag when a later tag in the block closes the element', async () => {
		const input = '<p   >foo\n<div   >bar</div>\n';
		const expectedOutput = '<p>foo</p>\n<div>bar</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Comments, Scripts, Preformatted Text', () => {
	// Check this section’s example from `SPEC.md`.
	test('falls back to plain Prettier for a `pre` that a blank line splits', async () => {
		const input = `<table>
<tr>
<td>
<pre>

npm install --save-dev --save-exact prettier

</pre>
</td>
</tr>
</table>

Press <KBD>Enter</KBD> to run it.
`;
		const expectedOutput = `<table>
<tr>
<td>
<pre>

npm install --save-dev --save-exact prettier

</pre>
</td>
</tr>
</table>

Press <kbd>Enter</kbd> to run it.
`;

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	const PREFORMATTED_MARKUP = "<b  class='foo'>bold</b>";

	test.each(
		['listing', 'plaintext', 'xmp'].flatMap((name) =>
			[
				{
					context: 'in a paragraph',
					input: `Use <${name}>${PREFORMATTED_MARKUP}</${name}> to show markup.\n`,
				},
				{
					context: 'at the start of a paragraph line',
					input: `<${name}>${PREFORMATTED_MARKUP}</${name}> shows markup.\n`,
				},
				{
					context: 'in an ATX heading',
					input: `# Use <${name}>${PREFORMATTED_MARKUP}</${name}> here\n`,
				},
				{
					context: 'in a table cell',
					input: `| Markup |\n| --- |\n| <${name}>${PREFORMATTED_MARKUP}</${name}> |\n`,
				},
				{
					context: 'spanning HTML blocks',
					input: `<${name}>\n\n${PREFORMATTED_MARKUP} text\n\n</${name}>\n`,
				},
				{
					context: 'left open in a paragraph before later HTML',
					input: `Use <${name}>${PREFORMATTED_MARKUP} to show markup.${LATER_HTML}`,
				},
				{
					context: 'with an uppercase name in a paragraph',
					input: `Use <${name.toUpperCase()}>${PREFORMATTED_MARKUP}</${name.toUpperCase()}> to show markup.\n`,
				},
			].map((row) => ({ ...row, name }))
		)
	)(
		'falls back to plain Prettier for `$name` $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const firstPass = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			const secondPass = await formatWithNotices(
				firstPass.output,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(firstPass.output).toBe(expectedOutput);
			expect(secondPass.output).toBe(firstPass.output);
			expect(firstPass.notices).toHaveLength(1);
			expect(secondPass.notices).toHaveLength(1);
		}
	);

	test.each(['listing', 'plaintext', 'xmp'])(
		'preserves the contents of `%s` when one HTML block contains the whole element',
		async (name) => {
			const input = `<div   class="demo">\n<${name}>${PREFORMATTED_MARKUP}</${name}>\n</div>\n`;
			const expectedOutput = `<div class="demo">\n    <${name}>${PREFORMATTED_MARKUP}</${name}>\n</div>\n`;

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(0);
		}
	);

	test.each([
		{
			context: 'an opaque script before an ignore comment',
			input: '<script type="text/plain">foo</pre></script>\n<!-- prettier-ignore -->\n**bold**\n',
		},
		{
			context: 'a style before an ignore comment',
			input: '<style>/* </pre> */</style>\n<!-- prettier-ignore -->\n**bold**\n',
		},
		{
			context: 'an embedded script at the end of the document',
			input: '<script>const x = "</pre>";</script>\n',
		},
	])(
		'rejects a printed HTML block boundary inside $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects a script that crosses a block after aligning its first line', async () => {
		const input =
			'<div>\n\ntext\n\n<!-- Comment --><script>const x = "</pre>";</script></div>\n\n<p   >Neighbor</p>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});
		const expectedOutput = plain.replace('<p   >', '<p>');

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('rejects an open `pre` element at the document root', async () => {
		const input = '<pre>foo\n\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects unterminated comments', async () => {
		const input = 'foo\n\n<!-- bar\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects unterminated raw text elements', async () => {
		const input = 'foo\n\n<script>\nbar\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects comments that continue into a later HTML block', async () => {
		const input =
			'<div   ></div>\n<!-- Comment\n\n**foo**\n\n<div>bar -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test.each([
		{
			context: 'that Prettier ends before `?>`',
			input: '<?foo </div> ?>\n',
		},
		{
			context: 'with quotes that Prettier ends before `?>`',
			input: '<?foo ">\n<script type="text/markdown">\n# foo\n* bar\n</script>\n?>\n',
		},
	])('rejects processing instructions $context', async ({ input }) => {
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects comments that continue past the end of a block quote', async () => {
		const input = '> <!-- foo\n\n<div   >--></div>\n';
		const expectedOutput = '> <!-- foo\n\n<div>--></div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects comments that end in Markdown text', async () => {
		const input = '<div></div>\n<!-- Comment\n\n**foo**\n\nbar -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects processing instructions that continue past their HTML block', async () => {
		const input = '<div></div><?foo\n\nbar ?>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps comments that span adjacent HTML blocks intact', async () => {
		const input = '<div></div>\n<!-- foo\n\n<div>   -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps tags in nested Markdown inside a comment as comment content', async () => {
		const input = '<div></div>\n<!--\n\n> <span   >\n> foo\n\n<div>-->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects a comment that continues past its HTML block', async () => {
		const input = '<div></div>\n<!-- Comment\n\nfoo  bar\n\n<div>baz -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects a raw text element inside a paragraph', async () => {
		const input = 'foo <textarea>bar  baz</textarea>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects inline `title` elements as raw text', async () => {
		const input = 'foo <title   >bar  baz</title>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects from an open inline raw text element to its container’s end', async () => {
		const input =
			'> foo <textarea>bar\n>\n> </textarea>\n>\n> <p   >baz</p>\n\n<p   >qux</p>\n';
		const expectedOutput =
			'> foo <textarea>bar\n>\n> </textarea>\n>\n> <p   >baz</p>\n\n<p>qux</p>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects open processing instructions that make a list loose', async () => {
		const input = '- <?foo >\n\n- bar\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('rejects open processing instructions that take in blank lines between list items', async () => {
		const input = '- <?foo >\n\n\n\n- bar\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('rejects open processing instructions in nested lists that take in blank lines', async () => {
		const input = '- foo\n  - <?bar >\n\n\n- baz\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('rejects open processing instructions in nested lists before paragraphs', async () => {
		const input = '- foo\n  - <?bar >\n\n\n  baz\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects open processing instructions taking in blank lines at a list’s end', async () => {
		const input = '- foo\n- <?bar >\n\n\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('rejects HTML after a tag that its HTML block leaves incomplete', async () => {
		const input = '<div class="foo\n\n<p   >bar</p>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects the enclosing regions of an open inline raw text element', async () => {
		const input =
			'<details   >\n\nSee <textarea>Preview.\n\n</details>\n\n<div   >foo</div>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			})
		);
		expect(notices).toHaveLength(1);
	});

	test('reads the content of `title` as raw text', async () => {
		const input =
			'<title>Literal <!-- inside title</title>\n\nPress <KBD>Enter</KBD>.\n';
		const expectedOutput =
			'<title>Literal <!-- inside title</title>\n\nPress <kbd>Enter</kbd>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('names a raw text element whose closing tag only inline text supplies', async () => {
		const input =
			'<div>\n<textarea>Logo\n\nmark</textarea>\n</div>\n\nPress <KBD>Enter</KBD>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			})
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'a comment',
			input: '<details>\n<summary>Changelog</summary>\n<!-- TODO: add older entries\n\n- 1.0.0\n-->\n\n- 2.0.0: Initial release\n\n</details>\n',
		},
		{
			context: 'a tag',
			input: '<div>\n<span title="Release\n\nnotes">Changelog</span>\n</div>\n',
		},
	])(
		'reports $context that its HTML block leaves unfinished inside an element',
		async ({ input }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				await format(input, {
					...SPEC_EXAMPLE_OPTIONS,
					plugins: [],
				})
			);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);
});

describe('Notices', () => {
	test('reports rejected regions on standard error', async () => {
		const input = `Copyright © <year> <copyright-holder>.

<div></em></div>

Read the <a href='CONTRIBUTING.md'>contributing guide</a>.
`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(`Copyright © <year> <copyright-holder>.

<div></em></div>

Read the <a href="CONTRIBUTING.md">contributing guide</a>.
`);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(2);
	});

	test('reports a rejected region inside a larger rejected region only once', async () => {
		const input =
			'<details><span>\n\nIn <project-directory>, run it.\n\n</details>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toHaveLength(1);
	});

	test('reports each rejection once when a layout failure restarts formatting', async () => {
		const input =
			'<div   >foo</div>\n\n<script>\n\nfoo\n\n</script><b>bar</b>\n\nbaz\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			'<div>foo</div>\n\n<script>\n\nfoo\n\n</script><b>bar</b>\n\nbaz\n'
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('lists the first five notices individually and counts the rest', async () => {
		const input =
			'<a>foo\n\n<a>bar\n\n<a>baz\n\n<a>qux\n\n<a>quux\n\n<a>corge\n\n<a>grault\n';

		const { notices } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(notices).toHaveLength(6);
		expect(notices.at(-1)).toStrictEqual([expect.stringMatching(/\b2\b/)]);
	});

	test('reports closing tags without element names', async () => {
		const input =
			'<div>Label</></div>\n\n<div>Label</  ></div>\n\n<p   >foo</p>\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain.replace('<p   >', '<p>'));
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(2);
	});

	test('gives no notice for a region that an ignore directive acknowledges', async () => {
		const input = '<!-- prettier-ignore -->\n<div></span></div>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		...[
			{
				input: '<Details>\n\nRead the guide.\n\n<br></Details>\n',
				position: '1:1',
				reason: 'No matching closing tag for `<Details>` in this Markdown container’s HTML blocks',
				shape: '`<Details>` in an HTML block and `</Details>` in a paragraph',
			},
			{
				input: '<div>\n<x-café>\n\nRead the guide.\n\n</div>\n',
				position: '2:1',
				reason: 'No matching closing tag for `<x-café>` in this Markdown container’s HTML blocks',
				shape: 'a custom element left open until a later block closes its parent',
			},
			{
				input: '<div>\n\n> Read the guide.\n>\n> </div>\n',
				position: '1:1',
				reason: UNCLOSED_DIV_REASON,
				shape: '`<div>` outside a block quote and `</div>` inside it',
			},
			{
				input: '<p>One\n<p>Two</br></p>\n',
				position: '1:1',
				shape: 'an invalid closing tag after an implicitly closed paragraph',
			},
			{
				input: '<ul>\n<li>One\n<li><p><div>Two</div></p></li>\n\n</ul>\n',
				position: '2:1',
				shape: 'invalid nesting after an implicitly closed list item',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n\n</div>\n',
				position: '2:1',
				shape: 'a matched pair with only the opening tag protected',
			},
			{
				input: '<div />\n',
				position: '1:1',
				shape: 'a `div` with a self-closing slash',
			},
			{
				input: '<p></p><x-a`b>\n',
				position: '1:8',
				shape: 'a tag name containing a backtick',
			},
			{
				input: '<p></p><x-a\u200Db>\n',
				position: '1:8',
				shape: 'a tag name containing a zero-width joiner',
			},
			{
				input: '<p></p><Foo\u2028Bar>\n',
				position: '1:8',
				shape: 'a tag name containing a line separator',
			},
			{
				input: `<div><!-- prettier-ignore -->${LATER_HTML}`,
				position: '1:1',
				shape: 'HTML after an ignored unclosed `div`',
			},
			{
				input: '<div>\n\n<section><!-- prettier-ignore -->\n\nPlain prose.\n',
				position: '1:1',
				shape: 'an unclosed `div` around an ignored `section`',
			},
			{
				input: `<div   class="corge">\n\n<section   class="grault"><!-- prettier-ignore -->${LATER_HTML}`,
				position: '1:1',
				shape: 'HTML after a `div` and an ignored `section`',
			},
			{
				input: `<div><!-- prettier-ignore -->\n\n<section>${LATER_HTML}`,
				position: '1:1',
				shape: 'HTML after an ignored `div` and a `section`',
			},
			{
				input: `<div><!-- prettier-ignore --></div><!-- open${LATER_HTML}`,
				position: '1:1',
				shape: 'HTML after an unfinished comment',
			},
			{
				formats: { '<i   class="qux">': '<i class="qux">' },
				input: '> <div><!-- prettier-ignore -->\n>\n> foo <b   class="bar">baz</b>.\n\nAfter <i   class="qux">quux</i>.\n',
				position: '1:3',
				shape: 'an ignored unclosed `div` in a block quote',
			},
			{
				formats: { '<i   class="qux">': '<i class="qux">' },
				input: '- <div><!-- prettier-ignore -->\n\n  foo <b   class="bar">baz</b>.\n\nAfter <i   class="qux">quux</i>.\n',
				position: '1:3',
				shape: 'an ignored unclosed `div` in a list item',
			},
			{
				input: '<div>\n\nPlain prose.\n',
				position: '1:1',
				reason: UNCLOSED_DIV_REASON,
				shape: 'prose after an unclosed `div`',
			},
			{
				input: '<div>\n\n<p   class="foo"><!-- prettier-ignore -->bar</p>\n',
				position: '1:1',
				reason: UNCLOSED_DIV_REASON,
				shape: 'ignored HTML after an unclosed `div`',
			},
			{
				input: `<!-- prettier-ignore -->\n<div>${LATER_HTML}`,
				position: '2:1',
				reason: UNCLOSED_DIV_REASON,
				shape: 'HTML after a directive-protected `div`',
			},
			{
				input: `<div>\n\n<span><!-- prettier-ignore --></span>${LATER_HTML}`,
				position: '1:1',
				reason: UNCLOSED_DIV_REASON,
				shape: 'HTML after a `div` and an ignored `span`',
			},
			{
				input: `Para <!-- prettier-ignore --> with <pre>${LATER_HTML}`,
				position: '1:36',
				shape: 'HTML after an ignored paragraph opening `pre`',
			},
			{
				input: 'Para with <pre>\n',
				position: '1:11',
				shape: 'a paragraph opening `pre`',
			},
			{
				input: 'Para with <pre>foo</pre> and <b   class="bar">baz</b>.\n',
				position: '1:11',
				shape: 'a paragraph with a closed `pre`',
			},
			{
				input: '<div   >\n\n<!-- prettier-ignore -->\n<p   >foo\n',
				position: '1:1',
				reason: UNCLOSED_DIV_REASON,
				shape: 'a directive-protected `p` after a `div`',
			},
			{
				input: '<span><!-- prettier-ignore -->\n\nPara with <pre>\n\n</span>\n',
				position: '3:11',
				shape: 'a paragraph opening `pre` in an ignored `span`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n\nAfter <b   class="foo">bar</b>.\n',
				position: '1:1',
				shape: 'HTML after an ignored `div` holding `pre`',
			},
			{
				input: '<div>\n\nPara <!-- prettier-ignore --> with <pre>\n\n</div>\n',
				position: '3:36',
				shape: 'an ignored paragraph opening `pre` in a `div`',
			},
			{
				input: '<!-- prettier-ignore-start -->\n<div>\n<!-- prettier-ignore-end -->\n\nPlain prose.\n',
				position: '2:1',
				reason: UNCLOSED_DIV_REASON,
				shape: 'a range that ends inside an unclosed `div`',
			},
			{
				input: 'Release <pre>notes</br>\n======================\n\nAfter <b   class="foo">bar</b>.\n',
				position: '1:9',
				shape: 'HTML after a setext heading opening `pre`',
			},
			{
				input: 'Release <!-- prettier-ignore --> <pre>notes</br>\n======================\n\nAfter <b   class="foo">bar</b>.\n',
				position: '1:34',
				shape: 'HTML after an ignored setext heading',
			},
			{
				input: '<div><!-- prettier-ignore --></div><!-- incomplete\n\n<p   class="foo">bar</p>\n',
				position: '1:1',
				shape: 'HTML in a block that an unfinished comment reaches',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<svg>\n',
				position: '1:1',
				shape: 'an unclosed `svg` after an ignored `div`',
			},
		].map((row) => ({
			...row,
			notice: 'one notice',
			expectedNotices: [
				[
					`[prettier-plugin-markdown-html] Skipped HTML formatting (${row.position}). ${row.reason ?? 'The plugin can’t format this markup in its Markdown context'}`,
				],
			],
		})),
		{
			formats: { '<ul>\n<li>': '<ul>\n    <li>' },
			input: '<ul>\n<li>\n\n> <!-- prettier-ignore -->\n> <li   >foo</li>\n>\n> <div   >bar</div>\n\n</li>\n</ul>\n',
			shape: 'HTML after a directive in a block quote that fails layout',
			notice: 'one notice',
			expectedNotices: [
				[expect.stringContaining('Prettier couldn’t format the HTML')],
			],
		},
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
				input: '<!-- prettier-ignore -->\n<div>\n\n<!-- prettier-ignore -->\n<p   class="foo">bar</p>\n',
				shape: 'protected HTML after a protected `div`',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n\n<p   class="foo"><!-- prettier-ignore -->bar</p>\n',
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
				input: '<div><!-- prettier-ignore -->\n\n<p   class="foo"><!-- prettier-ignore -->bar</p>\n',
				shape: 'ignored HTML after an ignored `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<!-- prettier-ignore -->\n<p   class="foo">bar</p>\n',
				shape: 'protected HTML after an ignored `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<!-- prettier-ignore-start -->\n<p   class="qux">quux</p>\n\nfoo <b   class="bar">baz</b>.\n\n<!-- prettier-ignore-end -->\n',
				shape: 'an ignored range after an ignored `div`',
			},
			{
				input: '<!-- prettier-ignore -->\n<div>\n',
				shape: 'a directive-protected unclosed `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\nfoo <b   class="bar">baz</b>.\n\n<p   class=\'qux\'>quux</p>\n\n</div>\n',
				shape: 'HTML in an ignored paired `div`',
			},
			{
				formats: {
					'<b   class="bar">': '<b class="bar">',
					"<p   class='qux'>": '<p class="qux">',
				},
				input: `<div><!-- prettier-ignore --></div>${LATER_HTML}`,
				shape: 'HTML after an ignored closed `div`',
			},
			{
				formats: {
					'<b   class="bar">': '<b class="bar">',
					"<p   class='qux'>": '<p class="qux">',
				},
				input: `</div><!-- prettier-ignore -->${LATER_HTML}`,
				shape: 'HTML after an ignored stray closing tag',
			},
			{
				formats: { '<b   class="bar">': '<b class="bar">' },
				input: '<section>\n\n<div><!-- prettier-ignore -->\n\n</section>\n\nfoo <b   class="bar">baz</b>.\n',
				shape: 'HTML after an ignored `div` in a `section`',
			},
			{
				input: 'Para <!-- prettier-ignore --> with <pre>foo</pre> and <b   class="bar">baz</b>.\n',
				shape: 'a paragraph with an ignored closed `pre`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\n<section><!-- prettier-ignore -->\n\nfoo <b   class="bar">baz</b>.\n\n</section>\n',
				shape: 'an ignored `section` in an ignored `div`',
			},
			{
				input: '<div><!-- prettier-ignore -->\n\nPara with <pre>\n\n</div>\n',
				shape: 'an ignored `div` holding `pre`',
			},
			{
				input: '<!-- prettier-ignore-start -->\n<div>\n\n<!-- prettier-ignore-end -->\n\nPlain prose.\n',
				shape: 'a range around an unclosed `div`',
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
			{
				formats: { '<ul>\n<li>': '<ul>\n    <li>' },
				input: '<ul>\n<li>\n\n> <!-- prettier-ignore -->\n> <li   >foo</li>\n\n</li>\n</ul>\n',
				shape: 'a directive in a block quote that fails layout',
			},
		].map((row) => ({ ...row, notice: 'no notice', expectedNotices: [] })),
	])(
		'gives $notice for $shape',
		async ({ expectedNotices, formats = {}, input }) => {
			let expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			for (const [tag, formattedTag] of Object.entries(formats)) {
				expectedOutput = expectedOutput.replace(tag, formattedTag);
			}

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual(expectedNotices);
		}
	);

	test.each([
		{
			comment: '<!-- prettier-ignore-start -->',
			kind: '`prettier-ignore-start`',
			notice: 'no notice',
			notices: [],
		},
		{
			comment: '<!-- prettier-ignore-end -->',
			kind: '`prettier-ignore-end`',
			notice: 'no notice',
			notices: [],
		},
		{
			comment: '<!-- Comment -->',
			kind: 'ordinary',
			notice: 'a notice',
			notices: [[expect.stringContaining('(7:3)')]],
		},
	])(
		'gives $notice for an inline $kind comment in a quote that fails layout',
		async ({ comment, notices: expectedNotices }) => {
			const input = `<ul>\n<li>\n\n> <!-- prettier-ignore -->\n> <li   >foo</li>\n>\n> bar ${comment}\n\n</li>\n</ul>\n`;
			const plainOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				plainOutput.replace('<ul>\n<li>', '<ul>\n    <li>')
			);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual(expectedNotices);
		}
	);

	test('formats regions that ignore directives acknowledge when `PRETTIER_DEBUG` is set', async () => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input = '<!-- prettier-ignore -->\n<div></span></div>\n';

		await expect(format(input, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(input);
	});

	test('formats a silenced extension in debug mode', async () => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input =
			'<div><!-- prettier-ignore -->\n\n<p   class="foo"><!-- prettier-ignore -->bar</p>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		await expect(format(input, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			expectedOutput
		);
	});

	test('formats a directive before a script that fails layout in debug mode', async () => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const input = '<!-- prettier-ignore -->\n<script>const =;</script>\n';

		await expect(format(input, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(input);
	});
});

describe('Effective HTML Options', () => {
	test('respects `printWidth` for Markdown wrapping with an HTML fragment override', async () => {
		const input =
			'Foo bar baz qux quux corge grault garply waldo fred plugh xyzzy thud.\n\n<div id="foo" class="bar" title="baz qux quux corge">grault</div>\n';
		const expectedOutput =
			'Foo bar baz qux quux corge grault garply\nwaldo fred plugh xyzzy thud.\n\n<div id="foo" class="bar" title="baz qux quux corge">grault</div>\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlFragmentPrintWidth: 100,
			printWidth: 40,
			proseWrap: 'always',
		} satisfies Options;

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('respects `useTabs` for HTML without creating indented code', async () => {
		const input =
			'<div>\n<section>\n\nfoo\n\n<p   >bar</p>\n\n</section>\n</div>\n';
		const expectedOutput =
			'<div>\n\t<section>\n\nfoo\n\n<p>bar</p>\n\n</section>\n</div>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, useTabs: true };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test.each([
		{
			context: 'keeps attributes on the first line',
			output: '> - <div id="foo" class="bar">\n>       baz qux\n>   </div>\n',
			width: 30,
		},
		{
			context: 'breaks attributes onto separate lines',
			output: '> - <div\n>       id="foo"\n>       class="bar"\n>   >\n>       baz qux\n>   </div>\n',
			width: 29,
		},
	])(
		'supports `htmlFragmentPrintWidth` in nested containers and $context',
		async ({ output: expectedOutput, width }) => {
			const input = '> - <div id="foo" class="bar">baz qux</div>\n';
			const options = {
				...SPEC_EXAMPLE_OPTIONS,
				htmlFragmentPrintWidth: width,
			};

			const output = await format(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
		}
	);

	test('keeps inline tags whole past `htmlFragmentPrintWidth`', async () => {
		const input =
			'foo <span  id=\'foo\' class="bar" title="baz qux">grault</span> garply\n';
		const expectedOutput =
			'foo <span id="foo" class="bar" title="baz qux">grault</span> garply\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, htmlFragmentPrintWidth: 30 };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('leaves fenced HTML code to the Markdown formatting options', async () => {
		const input =
			'<p   >garply</p>\n\n```html\n<div id="foo" class="bar" title="baz qux quux corge">grault <b>waldo</b>   </div>\n```\n';
		const expectedOutput =
			'<p>garply</p>\n\n```html\n<div id="foo" class="bar" title="baz qux quux corge">grault <b>waldo</b></div>\n```\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlFragmentPrintWidth: 20,
			htmlFragmentSingleAttributePerLine: true,
			htmlFragmentWhitespaceSensitivity: 'ignore',
		} satisfies Options;

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});
});

describe('Embedded Languages', () => {
	test('keeps blank lines that embedded formatting adds in raw text blocks', async () => {
		const input =
			'<script type="text/markdown">\n# foo\n*   bar\n</script>\n';
		const expectedOutput =
			'<script type="text/markdown">\n    # foo\n\n    - bar\n</script>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps added blank lines in raw text that contains a similar closing tag', async () => {
		const input =
			'<script type="text/markdown">\n`</scripture>`\n# foo\n</script>\n';
		const expectedOutput =
			'<script type="text/markdown">\n    `</scripture>`\n\n    # foo\n</script>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		{
			context: 'in a script',
			input: '<script type="text/markdown">\n`</script/>`\n# foo\n</script>\n',
		},
		{
			context: 'in a script with a blank line',
			input: '<script type="text/markdown">\n`</script/>`\n# foo\n\nbar\n</script>\n',
		},
		{
			context: 'in a nested script',
			input: '<div><script>const foo = "</script bar>"; const baz = md`# Heading\n<div>Text</div>`;</script></div>\n',
		},
	])(
		'rejects ambiguous closing tags before added blank lines $context',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects blank lines that embedded formatting adds in other HTML blocks', async () => {
		const input =
			'<div>\n<script type="text/markdown">\n# foo\n*   bar\n</script>\n</div>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('formats embedded styles in attributes', async () => {
		const input = '<div style="color:red;display:block">foo</div>\n';
		const expectedOutput =
			'<div style="color: red; display: block">foo</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('respects `embeddedLanguageFormatting` for styles in attributes', async () => {
		const input = '<div style="color:red;display:block">foo</div>\n';

		await expect(
			format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				embeddedLanguageFormatting: 'off',
			})
		).resolves.toBe(input);
	});

	test('keeps the content of scripts in languages that Prettier doesn’t recognize', async () => {
		const input = '<script type="text/x-foo">  bar   =   baz  </script>\n';
		const expectedOutput =
			'<script type="text/x-foo">\n    bar   =   baz\n</script>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps the content of scripts that fail to format', async () => {
		const input = '<script>let foo = ;  bar( 1 )</script>\n';
		const expectedOutput =
			'<script>\n    let foo = ;  bar( 1 )\n</script>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Ignore Directives', () => {
	// Check this section’s first example from `SPEC.md`.
	test('leaves source in an ignored range unchanged', async () => {
		const input = `<!-- prettier-ignore-start -->
<table><tr><th>Install</th><th>Try online</th></tr><tr><td><a href="https://prettier.io/docs/install">Local setup</a></td><td><a href="https://prettier.io/playground">Playground</a></td></tr></table>

<!-- prettier-ignore-end -->

See the <a href='https://prettier.io/docs/cli'>CLI reference</a> for options.
`;
		const expectedOutput = `<!-- prettier-ignore-start -->
<table><tr><th>Install</th><th>Try online</th></tr><tr><td><a href="https://prettier.io/docs/install">Local setup</a></td><td><a href="https://prettier.io/playground">Playground</a></td></tr></table>

<!-- prettier-ignore-end -->

See the <a href="https://prettier.io/docs/cli">CLI reference</a> for options.
`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	// Check this section’s second example from `SPEC.md`.
	test('leaves an HTML block with an embedded ignore comment unchanged', async () => {
		const input = `<div class='download'><!-- prettier-ignore --><a href='app.zip'>Download</a></div>

Read the <a href='guide.md'>setup guide</a>.
`;
		const expectedOutput = `<div class='download'><!-- prettier-ignore --><a href='app.zip'>Download</a></div>

Read the <a href="guide.md">setup guide</a>.
`;

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{
			context:
				'preserves inline HTML when extra spaces surround `prettier-ignore`',
			input: 'foo <!--  prettier-ignore  --> <b   >bar</b>\n',
			output: 'foo <!--  prettier-ignore  --> <b   >bar</b>\n',
		},
		{
			context: 'formats inline HTML after `PRETTIER-IGNORE`',
			input: 'foo <!-- PRETTIER-IGNORE --> <b   >bar</b>\n',
			output: 'foo <!-- PRETTIER-IGNORE --> <b>bar</b>\n',
		},
	])('$context', async ({ input, output: expectedOutput }) => {
		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('leaves an open textarea span fully protected by an ignore range', async () => {
		const input = `<!-- prettier-ignore-start -->

Release notes <textarea>
---

<p   class='note'>Keep   this</p>

</textarea>

<!-- prettier-ignore-end -->
`;
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain);
		expect(notices).toStrictEqual([]);
	});

	test('keeps the closing tags of custom elements that ignore directives protect', async () => {
		const input =
			'<!-- prettier-ignore -->\n<Foo-Bar   >\n\nbaz\n\n</Foo-Bar>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('leaves protected SVG and MathML regions without notices', async () => {
		const input =
			'<!-- prettier-ignore -->\n<div><svg width=16 /></br></div>\n\n<p><!-- prettier-ignore --><math><mi   >r</mi></math></br></p>\n\nPress <KBD>Enter</KBD>.\n';
		const plain = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			plain.replace('<KBD>Enter</KBD>', '<kbd>Enter</kbd>')
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('rejects elements whose closing tags ignore directives protect', async () => {
		const input = '<DIV>\n\nfoo\n\n<!-- prettier-ignore -->\n</DIV>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects elements whose opening tags ignore directives protect', async () => {
		const input = '<!-- prettier-ignore -->\n<DIV   >\n\nfoo\n\n</DIV>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects inline closing tags after protected inline opening tags', async () => {
		const input =
			'- <!-- prettier-ignore -->\n  foo <SPAN>\n  <!-- bar -->\n  baz </SPAN>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects inline opening tags before protected inline closing tags', async () => {
		const input =
			'- foo <SPAN>\n  <!-- bar -->\n  <!-- prettier-ignore -->\n  baz </SPAN>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects inline opening tags before protected closing tags in HTML blocks', async () => {
		const input =
			'- foo <Span>\n  <!-- prettier-ignore -->\n  <p   >bar\n  baz </Span>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects inline SVG closing tags after protected opening tags', async () => {
		const input =
			'- <!-- prettier-ignore -->\n  foo <svg><A>\n  <!-- bar -->\n  baz </A></svg>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps protected uppercase tags in HTML blocks and inline HTML', async () => {
		const input =
			'- <!-- prettier-ignore -->\n  <!-- foo --><SPAN>\n  <!-- prettier-ignore -->\n  bar </SPAN>\n';
		const expectedOutput =
			'- <!-- prettier-ignore -->\n  <!-- foo --><SPAN>\n  <!-- prettier-ignore -->\n    bar </SPAN>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps lowercase inline tags when ignore directives protect only one', async () => {
		const input =
			'- <!-- prettier-ignore -->\n  foo <span>\n  <!-- bar -->\n  baz </span>\n';
		const expectedOutput =
			'- <!-- prettier-ignore -->\n    foo <span>\n  <!-- bar -->\n    baz </span>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects closing tags beside an ignored `pre` for elements inline HTML opens', async () => {
		const input =
			'- foo <SPAN>\n  <div   >bar</div>\n  </SPAN>\n  <pre><!-- prettier-ignore --><B   >baz</B></pre>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps omitted closing tags in an ignore range before the parent closes', async () => {
		const input =
			'<ul>\n\n<!-- prettier-ignore-start -->\n\n<li   >foo\n\n<!-- prettier-ignore-end -->\n\n</ul>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('rejects closing elements around ignored elements with omitted closing tags', async () => {
		const input = '<div>\n\n<!-- prettier-ignore -->\n\n<div>\n\nfoo\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('rejects fragments after protected elements left open', async () => {
		const input =
			'<!-- prettier-ignore -->\n<ul><p>foo\n\n<!-- prettier-ignore -->\n<li><p>bar\n\n<div   >baz</div>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('leaves elements unclosed around elements that ignored source leaves open', async () => {
		const input = '<div   >\n\n<!-- prettier-ignore -->\n<p   >foo\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
	});

	test('keeps HTML attribute ignore directives with their targets', async () => {
		const input =
			'<section>\n<!-- prettier-ignore-attribute -->\n<div   title = "foo">bar</div>\n</section>\n';
		const expectedOutput =
			'<section>\n    <!-- prettier-ignore-attribute -->\n    <div title = "foo">bar</div>\n</section>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps lists with link reference definitions unchanged after ignore directives', async () => {
		const input =
			'<!-- prettier-ignore -->\n- [foo]: bar\n\n  "baz"\n- <span   >qux</span>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps lists with link reference definitions unchanged in ignored ranges', async () => {
		const input =
			'<!-- prettier-ignore-start -->\n\n- [foo]: bar\n\n  "baz"\n- <span   >qux</span>\n\n<!-- prettier-ignore-end -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('formats HTML after unclosed ignore ranges', async () => {
		const input = '<!-- prettier-ignore-start -->\n\n<div   >foo</div>\n';
		const expectedOutput =
			'<!-- prettier-ignore-start -->\n\n<div>foo</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats HTML in ignore ranges inside block quotes', async () => {
		const input =
			'> <!-- prettier-ignore-start -->\n>\n> <div   >foo</div>\n>\n> <!-- prettier-ignore-end -->\n';
		const expectedOutput =
			'> <!-- prettier-ignore-start -->\n>\n> <div>foo</div>\n>\n> <!-- prettier-ignore-end -->\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		{
			input: '# Foo <!-- prettier-ignore -->\n\n<div   >bar</div>\n',
			output: '# Foo <!-- prettier-ignore -->\n\n<div>bar</div>\n',
		},
		{
			input: '| foo | bar <!-- prettier-ignore --> |\n| --- | --- |\n\n<div   >baz</div>\n',
			output: '| foo | bar <!-- prettier-ignore --> |\n| --- | ---------------------------- |\n\n<div>baz</div>\n',
		},
	])(
		'formats an HTML block after a heading or table cell containing an ignore comment',
		async ({ input, output: expectedOutput }) => {
			const output = await format(input, SPEC_EXAMPLE_OPTIONS);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);

	test('formats emphasis containing an ignore comment and the following HTML block', async () => {
		const input =
			"See *foo <!-- prettier-ignore -->*\n\n<DIV class='bar'>baz</DIV>\n";
		const expectedOutput =
			'See _foo <!-- prettier-ignore -->_\n\n<div class="bar">baz</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('prints blank lines after an ignored open `pre` as plain Prettier does', async () => {
		const input = '<!-- prettier-ignore -->\n<pre>\nfoo\n\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('prints an ignored open `pre` with trailing spaces as plain Prettier does', async () => {
		const input = '<!-- prettier-ignore -->\n<pre>foo  \n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier changes this output again on a second pass.
		expect(output).toBe(expectedOutput);
	});

	test('keeps ignored lists with HTML in block quotes unchanged', async () => {
		const input =
			'> <!-- prettier-ignore -->\n> - <div   >foo</div>\n>\n> bar\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('prints a code block ending an ignored quoted list as plain Prettier does', async () => {
		const input =
			'> <!-- prettier-ignore -->\n> - <div>foo</div>\n>\n>   ```\n>   bar\n>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('removes whitespace from the blank line after an ignored quoted list', async () => {
		const input =
			'> <!-- prettier-ignore -->\n> - <div>foo</div>\n>   \n> bar\n';
		const expectedOutput =
			'> <!-- prettier-ignore -->\n> - <div>foo</div>\n>\n> bar\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('drops trailing spaces of ignored HTML in a block quote as plain Prettier does', async () => {
		const input = '> <!-- prettier-ignore -->\n> <div>foo</div>  \n\nbar\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps links with inline HTML that ignore directives protect unchanged', async () => {
		const input =
			"<!-- prettier-ignore -->\n[<b class='mark'>foo</b>](https://example.com)\n";
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('keeps protected `pre` content in a list item with an empty marker line', async () => {
		const input =
			'-\n  <!-- prettier-ignore -->\n  <pre>\n  foo\n  </pre>\n';
		const expectedOutput =
			'- <!-- prettier-ignore -->\n  <pre>\n  foo\n  </pre>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		'prettier-ignore',
		'prettier-ignore-start',
		'prettier-ignore-end',
	])(
		'places a `%s` comment after a task as plain Prettier does',
		async (directive) => {
			const input = `- [x] foo\n\n  <!-- ${directive} -->\n`;
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('keeps an ordinary comment after a task in the list item', async () => {
		const input = '- [x] foo\n\n  <!-- bar -->\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(input);
		expect(notices).toStrictEqual([]);
	});

	test('places a task directive before an item with HTML as plain Prettier does', async () => {
		const input =
			'- [x] foo\n\n  <!-- prettier-ignore -->\n- [ ] bar <b   >baz</b>\n';
		const sibling = '- [ ] bar <b>baz</b>\n';
		const plainOptions = { ...SPEC_EXAMPLE_OPTIONS, plugins: [] };
		const plainOutput = await format(input, plainOptions);
		const plainSecondOutput = await format(plainOutput, plainOptions);

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);
		const secondOutput = await format(output, SPEC_EXAMPLE_OPTIONS);

		// Plain Prettier moves the directive out of the list. On the next pass,
		// the directive protects the item and loses the blank line after it.
		expect(output).toBe(plainOutput.replace('<b   >', '<b>'));
		expect(secondOutput).toBe(plainSecondOutput.replace('<b   >', '<b>'));
		expect(output.slice(-sibling.length)).toBe(sibling);
		expect(secondOutput.slice(-sibling.length)).toBe(sibling);
		expect(notices).toStrictEqual([]);
	});

	test('keeps an ordinary comment after a task before an item with HTML', async () => {
		const input = '- [x] foo\n\n  <!-- bar -->\n- [ ] baz <b   >qux</b>\n';
		const expectedOutput =
			'- [x] foo\n\n  <!-- bar -->\n\n- [ ] baz <b>qux</b>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('keeps partly covered tabs in an ignored `pre` when its prefix stays the same', async () => {
		const input =
			'- foo\n\n  <!-- prettier-ignore -->\n  <pre>\n\t x</pre>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('protects only the attributes that a named attribute ignore directive selects', async () => {
		const input =
			'<section>\n<!-- prettier-ignore-attribute style -->\n<div   style="foo:bar;baz:qux"   class = "quux">corge</div>\n</section>\n';
		const expectedOutput =
			'<section>\n    <!-- prettier-ignore-attribute style -->\n    <div style="foo:bar;baz:qux" class="quux">corge</div>\n</section>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each([
		{
			directive: 'prettier-ignore-attribute',
			input: '<!-- prettier-ignore-attribute -->\n<div   title = "foo">bar</div>\n\n<!-- prettier-ignore-attribute -->\n\n<div   title = "baz">qux</div>\n',
			output: '<!-- prettier-ignore-attribute -->\n<div title="foo">bar</div>\n\n<!-- prettier-ignore-attribute -->\n\n<div title="baz">qux</div>\n',
		},
		{
			directive: 'prettier-ignore-attribute style',
			input: '<!-- prettier-ignore-attribute style -->\n\n<div   style="foo:bar;baz:qux">quux</div>\n',
			output: '<!-- prettier-ignore-attribute style -->\n\n<div style="foo: bar; baz: qux">quux</div>\n',
		},
	])(
		'formats attributes in the HTML block after `$directive`',
		async ({ input, output: expectedOutput }) => {
			const output = await format(input, SPEC_EXAMPLE_OPTIONS);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
		}
	);

	test.each([
		{
			context: 'that start a range beside other elements',
			input: "<pre>foo</pre><!-- prettier-ignore-start --><div class='bar'>baz</div>\n\n<div>\n<p class='qux'>quux</p>\n\n<!-- prettier-ignore-end -->\n\n</div>\n",
			output: '<pre>foo</pre><!-- prettier-ignore-start --><div class=\'bar\'>baz</div>\n\n<div>\n    <p class="qux">quux</p>\n\n<!-- prettier-ignore-end -->\n\n</div>\n',
		},
		{
			context: 'that end a range beside other elements',
			input: "<!-- prettier-ignore-start -->\n\n<div   class='foo'>bar</div>\n\n<pre>bar</pre><!-- prettier-ignore-end -->\n\n<div   class='baz'>qux</div>\n",
			output: '<!-- prettier-ignore-start -->\n\n<div class="foo">bar</div>\n\n<pre>bar</pre><!-- prettier-ignore-end -->\n\n<div class="baz">qux</div>\n',
		},
		{
			context: 'inside an HTML block that ends with a closing delimiter',
			input: "<!-- Comment --><div><!-- prettier-ignore-start --><p   class='foo'>bar</p><!-- prettier-ignore-end --></div>\n",
			output: "<!-- Comment --><div><!-- prettier-ignore-start --><p   class='foo'>bar</p><!-- prettier-ignore-end --></div>\n",
		},
	])(
		'rejects range comments $context',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		'prettier-ignore',
		'prettier-ignore-end',
		'prettier-ignore-start',
	])(
		'rejects a block that would absorb a final standalone `%s` comment',
		async (directive) => {
			const input = `<!-- Releases --><div   class='foo'>Release notes</div>\n<!-- ${directive} -->\n`;
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(1);
		}
	);

	test('formats an HTML block separated from a standalone ignore comment by a blank line', async () => {
		const input =
			"<!-- Releases -->\n<div   class='foo'>Release notes</div>\n\n<!-- prettier-ignore-end -->\n";
		const expectedOutput =
			'<!-- Releases -->\n<div class="foo">Release notes</div>\n\n<!-- prettier-ignore-end -->\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('gives no notice for an ignore comment with trailing whitespace', async () => {
		const input =
			"<!-- prettier-ignore -->  \n<div   class='foo'>bar</div>\n";
		const expectedOutput =
			'<!-- prettier-ignore -->\n<div class="foo">bar</div>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('formats HTML after a range start comment with trailing whitespace', async () => {
		const input =
			"<!-- prettier-ignore-start -->  \n\n<div   class='foo'>bar</div>\n\n<!-- prettier-ignore-end -->\n";
		const expectedOutput =
			'<!-- prettier-ignore-start -->\n\n<div class="foo">bar</div>\n\n<!-- prettier-ignore-end -->\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('leaves embedded ignore comments in tab-indented HTML to plain Prettier', async () => {
		const input =
			"> \t<div class='foo'>\n> <!-- prettier-ignore -->\n> <p   class='bar'>baz</p>\n> </div>\n";
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{
			context: 'at the end of the document',
			input: "<div>\n<!-- prettier-ignore-start -->\n<p   class='foo'>bar</p>\n<!-- prettier-ignore-end -->\n</div>\n",
			output: '<div>\n    <!-- prettier-ignore-start -->\n    <p class="foo">bar</p>\n    <!-- prettier-ignore-end -->\n</div>\n',
		},
		{
			context: 'at the end of a list item',
			input: "- <div>\n  <!-- prettier-ignore-start -->\n  <p   class='foo'>bar</p>\n  <!-- prettier-ignore-end -->\n  </div>\n- *baz*\n",
			output: '- <div>\n      <!-- prettier-ignore-start -->\n      <p class="foo">bar</p>\n      <!-- prettier-ignore-end -->\n  </div>\n- _baz_\n',
		},
		{
			context: 'at the end of a block quote',
			input: "> <div>\n> <!-- prettier-ignore-start -->\n> <p   class='foo'>bar</p>\n> <!-- prettier-ignore-end -->\n> </div>\n*baz*\n",
			output: '> <div>\n>     <!-- prettier-ignore-start -->\n>     <p class="foo">bar</p>\n>     <!-- prettier-ignore-end -->\n> </div>\n\n_baz_\n',
		},
	])(
		'treats embedded range comments as ordinary while the block stays open $context',
		async ({ input, output: expectedOutput }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test.each([
		{
			context: 'a standalone Markdown ignore directive',
			input: '<!-- prettier-ignore -->\n<div><!-- prettier-ignore --></img></div>\n',
		},
		{
			context: 'a Markdown ignore range',
			input: '<!-- prettier-ignore-start -->\n\n<div><!-- prettier-ignore --></img></div>\n\n<!-- prettier-ignore-end -->\n',
		},
		{
			context:
				'a standalone Markdown ignore directive that protects the closing tag',
			input: '<div   ><!-- prettier-ignore -->\n\nfoo <b   >bar</b>\n\n<!-- prettier-ignore -->\n</div>\n',
		},
	])(
		'leaves an embedded ignore comment and $context to plain Prettier',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(notices).toStrictEqual([]);
		}
	);

	test('reports an unpaired closing tag after an attribute ignore comment', async () => {
		const input =
			"<div>\n<!-- prettier-ignore-attribute -->\n</img>\n<p   class='foo'>bar</p>\n</div>\n";
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
	});

	test('keeps omitted closing tags of protected elements at the document’s end', async () => {
		const input = '<!-- prettier-ignore -->\n<div   >\n\nfoo\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});

	test('rejects fragments inside elements whose opening tags an ignore range protects', async () => {
		const input =
			'<!-- prettier-ignore-start -->\n\n<div   >\n\n<!-- prettier-ignore-end -->\n\n<p   >foo</p>\n\n</div   >\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
	});

	test('skips invalid HTML that Markdown ignore directives protect', async () => {
		const input = '<!-- prettier-ignore -->\n<div><p></div></p>\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});

	test('skips invalid HTML that range ignore directives protect', async () => {
		const input =
			'<!-- prettier-ignore-start -->\n\n<div><span></div>\n\n<!-- prettier-ignore-end -->\n';

		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});

	test('normalizes line endings in protected HTML', async () => {
		const input =
			'<!-- prettier-ignore -->\r\n<div   >\r\n  foo</div>\r\n\r\n<pre>\r\nbar\r\n</pre>\r\n';
		const expectedOutput =
			'<!-- prettier-ignore -->\n<div   >\n  foo</div>\n\n<pre>\nbar\n</pre>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('applies the selected line endings to protected HTML', async () => {
		const input = '<!-- prettier-ignore -->\n<div   >\n  foo</div>\n';
		const expectedOutput =
			'<!-- prettier-ignore -->\r\n<div   >\r\n  foo</div>\r\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			endOfLine: 'crlf',
		} satisfies Options;

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('skips validation in files without a required pragma', async () => {
		const input = '<div><p></div></p>\n';

		const { notices, output } = await formatWithNotices(input, {
			...SPEC_EXAMPLE_OPTIONS,
			requirePragma: true,
		});

		expect(output).toBe(input);
		expect(notices).toStrictEqual([]);
	});

	test('skips validation in files with an ignore pragma', async () => {
		const input = '<!-- @noformat -->\n\n<div><p></div></p>\n';

		const { notices, output } = await formatWithNotices(input, {
			...SPEC_EXAMPLE_OPTIONS,
			checkIgnorePragma: true,
		});

		expect(output).toBe(input);
		expect(notices).toStrictEqual([]);
	});

	test('rejects invalid HTML in files with a required pragma', async () => {
		const input = '<!-- @format -->\n\n<div><p></div></p>\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			requirePragma: true,
		} satisfies Options;

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(await format(input, { ...options, plugins: [] }));
		expect(notices).toHaveLength(1);
	});

	test('formats a fragment that starts with an ignore pragma inside a Markdown document', async () => {
		const input =
			'foo\n\n<!-- @noformat --><span   id = "bar">baz</span>\n';
		const expectedOutput =
			'foo\n\n<!-- @noformat --><span id="bar">baz</span>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, checkIgnorePragma: true };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	});
});

describe('Range Formatting', () => {
	test('returns accepted HTML unchanged when the range needs no edits', async () => {
		const input = '<div   >foo</div>\n\n<div   >bar</div>\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			rangeEnd: 5,
			rangeStart: 0,
		} satisfies Options;
		const expectedOutput = await format(input, {
			...options,
			plugins: [],
		});

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
	});

	test('returns plain Prettier’s output for a range when a region would be rejected', async () => {
		const input =
			'foo\n\n<div>\n<script type="text/markdown">\n# foo\n* bar\n</script>\n</div>\n';

		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			rangeEnd: 3,
			rangeStart: 0,
		} satisfies Options;
		const expectedOutput = await format(input, { ...options, plugins: [] });

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
	});

	test('returns plain Prettier’s output for a range when `pre` content would change', async () => {
		const input =
			'foo\n\n<div><pre>\n\nfoo  bar\n\n<div></div></pre></div>\n';

		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			rangeEnd: 3,
			rangeStart: 0,
		} satisfies Options;
		const expectedOutput = await format(input, { ...options, plugins: [] });

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
	});

	test('returns plain Prettier’s output for a range when invalid HTML lies outside it', async () => {
		const input = 'foo\n\n<div><p></div></p>\n\nbar\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			rangeEnd: 3,
			rangeStart: 0,
		} satisfies Options;
		const expectedOutput = await format(input, {
			...options,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{
			context: 'that stops before the final newline',
			kind: 'partial',
			range: (length: number) => ({
				rangeEnd: length - 1,
				rangeStart: 0,
			}),
		},
		{
			context: 'that starts after the first character',
			kind: 'partial',
			range: (length: number) => ({ rangeEnd: length, rangeStart: 1 }),
		},
		{
			context: 'from offset `0` through the final newline',
			kind: 'the entire document',
			range: (length: number) => ({ rangeEnd: length, rangeStart: 0 }),
		},
		{
			context: 'from offset `0` to one character past the end',
			kind: 'the entire document',
			range: (length: number) => ({
				rangeEnd: length + 1,
				rangeStart: 0,
			}),
		},
	])('treats a range $context as $kind', async ({ kind, range }) => {
		const input = "Text <b  class='foo'>bold</b> more.\n";
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			...range(input.length),
		} satisfies Options;
		const expectedOutput =
			kind === 'partial'
				? await format(input, { ...options, plugins: [] })
				: 'Text <b class="foo">bold</b> more.\n';

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{
			context: 'after a byte order mark',
			input: "\uFEFF<div  class='foo'>bar</div>\n",
			output: '\uFEFF<div class="foo">bar</div>\n',
			ranges: () => ({
				fullRange: { rangeStart: 1 },
				partialRange: { rangeStart: 2 },
			}),
		},
		{
			context: 'at a CRLF line ending',
			input: "<div  class='foo'>bar</div>\r\n",
			output: '<div class="foo">bar</div>\n',
			ranges: (length: number) => ({
				fullRange: { rangeEnd: length - 1 },
				partialRange: { rangeEnd: length - 2 },
			}),
		},
	])(
		'applies plugin formatting only to full ranges $context',
		async ({ input, output: expectedOutput, ranges }) => {
			const { fullRange, partialRange } = ranges(input.length);
			const expectedPartialOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				...partialRange,
				plugins: [],
			});

			const full = await formatWithNotices(input, {
				...SPEC_EXAMPLE_OPTIONS,
				...fullRange,
			});
			const partial = await formatWithNotices(input, {
				...SPEC_EXAMPLE_OPTIONS,
				...partialRange,
			});

			expect(full.output).toBe(expectedOutput);
			expect(full.notices).toStrictEqual([]);
			expect(partial.output).toBe(expectedPartialOutput);
			expect(partial.notices).toStrictEqual([]);
		}
	);

	test('returns plain Prettier’s output for a range that starts after invalid HTML', async () => {
		const input = '<div><p></div></p>\n\nfoo\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			rangeStart: 20,
		} satisfies Options;
		const expectedOutput = await format(input, {
			...options,
			plugins: [],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toStrictEqual([]);
	});
});

describe('Baseline', () => {
	test('formats raw HTML in a paragraph before a line with the syntax of a delimiter row', async () => {
		const input = 'foo <b   >bar</b>\n|---|---|\n';
		const expectedOutput = 'foo <b>bar</b>\n|---|---|\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('leaves Markdown in a raw element to Prettier even when its meaning changes', async () => {
		const input = '<div>\n\n[^foo]:\n\n    bar  baz\n\n</div>\n';
		const expectedOutput = await format(input, {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [],
		});

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test.each<{
		context: string;
		input: string;
		options: Options;
	}>([
		{
			context:
				'after a paragraph line that formatting turns into a fence opening',
			input: 'foo\n\t```\n\n<div   >bar</div>\n',
			options: SPEC_EXAMPLE_OPTIONS,
		},
		{
			context:
				'after a setext heading line that formatting turns into a fence opening',
			input: 'foo\n\t```\n---\n\n<div   >bar</div>\n',
			options: SPEC_EXAMPLE_OPTIONS,
		},
		{
			context:
				'after a setext heading that wrapping can turn into a fence opening',
			input: 'foo ~~~bar baz qux\n---\n\n<div   >quux</div>\n',
			options: {
				...SPEC_EXAMPLE_OPTIONS,
				printWidth: 8,
				proseWrap: 'always',
			},
		},
		{
			context:
				'on a paragraph line that formatting turns into a fence opening',
			input: 'foo\n    ```<span   >bar</span>\n',
			options: SPEC_EXAMPLE_OPTIONS,
		},
		{
			context: 'that wrapping moves into a fence',
			input: 'foo\n```bar `baz`\n<span   >qux</span>\n',
			options: {
				...SPEC_EXAMPLE_OPTIONS,
				printWidth: 8,
				proseWrap: 'always',
			},
		},
		{
			context:
				'with `proseWrap` set to `always` after tildes in the visible text of a reference link',
			input: 'foo [bar ~~~ baz][qux]\n\n<b>quux</b>\n\n[qux]: /corge\n',
			options: {
				...SPEC_EXAMPLE_OPTIONS,
				printWidth: 1,
				proseWrap: 'always',
			},
		},
	])('rejects raw HTML $context', async ({ input, options }) => {
		const expectedOutput = await format(input, { ...options, plugins: [] });

		// Plain Prettier changes this output again on a second pass.
		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
	});
});

describe('Supported Syntax', () => {
	test.each([
		{
			construct: 'declarations',
			input: '<!DOCTYPE html>\n\n<p   align="center">Docs</p>\n',
			output: '<!DOCTYPE html>\n\n<p align="center">Docs</p>\n',
		},
		{
			construct: 'processing instructions',
			input: '<?xml version="1.0" encoding="UTF-8"?>\n\n<p   align="center">Docs</p>\n',
			output: '<?xml version="1.0" encoding="UTF-8"?>\n\n<p align="center">Docs</p>\n',
		},
		{
			construct: 'CDATA sections',
			input: '<div   class="note"><![CDATA[ x < y ]]></div>\n\n<p   align="center">Docs</p>\n',
			output: '<div   class="note"><![CDATA[ x < y ]]></div>\n\n<p align="center">Docs</p>\n',
		},
		{
			construct: 'inline SVG',
			input: 'Click <svg   width="16" height="16"><use href="#gear"/></svg> to open <b   >Settings</b>.\n',
			output: 'Click <svg   width="16" height="16"><use href="#gear"/></svg> to open <b   >Settings</b>.\n',
		},
		{
			construct: 'inline MathML',
			input: 'The area is <math   ><mi>r</mi></math> squared.\n',
			output: 'The area is <math   ><mi>r</mi></math> squared.\n',
		},
		{
			construct: 'a foreign element that extends beyond its HTML block',
			input: '<svg   viewBox="0 0 16 16">\n<path d="M8 0"/>\n\n</svg>\n',
			output: '<svg   viewBox="0 0 16 16">\n<path d="M8 0"/>\n\n</svg>\n',
		},
		{
			construct: 'a table cell whose raw HTML contains an escaped pipe',
			input: '| Key | Action |\n| --- | --- |\n| <kbd   title="Pipe \\| key">\\|</kbd> | Splits cells |\n',
			output: '| Key                                 | Action       |\n| ----------------------------------- | ------------ |\n| <kbd   title="Pipe \\| key">\\|</kbd> | Splits cells |\n',
		},
	])('rejects $construct', async ({ input, output: expectedOutput }) => {
		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			fragment:
				'<div><svg><clipPath   id="foo"></clipPath></svg></br></div>\n',
			shape: 'a paired SVG block',
		},
		{
			fragment: '<math><mi   >r</mi></math>\n',
			shape: 'a paired MathML block',
		},
		{
			fragment:
				'<svg width="16">\n\nPress <KBD>Enter</KBD>.\n\n<div>foo</br>bar</div>\n\n</svg>\n',
			shape: 'a split SVG block including nested HTML',
		},
		{
			fragment: 'Read </MaTh> and press <KBD>Enter</KBD>.\n',
			shape: 'a closing MathML tag',
		},
		{
			fragment:
				'See <svg><foreignObject><title>foo</title></foreignObject></svg>.\n',
			shape: 'an explicitly closed title in SVG',
		},
		{
			fragment: 'See <math><mi><title>foo</title></mi></math>.\n',
			shape: 'an explicitly closed title in MathML',
		},
		{
			fragment: '<div><svg width=16 /></div>\n',
			shape: 'SVG enclosed by a paired HTML element',
		},
	])(
		'falls back for $shape and formats a later HTML block',
		async ({ fragment }) => {
			const input = `${fragment}\n<p>foo<br>bar</p>\n`;
			const plain = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				plain.replace('<p>foo<br>bar</p>', '<p>foo<br />bar</p>')
			);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			input: 'See <svg><g><pre></g></svg>.\n\n<div   >foo\nbar</div>\n',
			shape: 'an inline SVG with an unclosed pre element',
		},
		{
			input: "See <svg><foreignObject><title/></foreignObject></svg>.\n\n<p class='foo'>bar<br>baz</p>\n",
			shape: 'an inline SVG with an unclosed title',
		},
		{
			input: "See <math><mi><title/></mi></math>.\n\n<p class='foo'>bar<br>baz</p>\n",
			shape: 'inline MathML with an unclosed title',
		},
		{
			input: '<svg attr=/>\n\n<g   id="foo">\n<br>\n</g>\n',
			shape: 'an SVG root with a slash in an unquoted attribute',
		},
		{
			input: '<math attr=1/>\n\n<mrow   id="foo">\n<br>\n</mrow>\n',
			shape: 'a MathML root with a trailing slash in an unquoted attribute',
		},
		{
			input: '<svg attr=/>\n\n<g>\n<text style="white-space: pre">north\nsouth</text>\n</g>\n',
			shape: 'an unclosed SVG root with significant text in a later block',
		},
		{
			input: '<SVG   width="16"/>\n\n<p>foo<br>bar</p>\n',
			shape: 'a self-closing SVG root with a quoted attribute',
		},
		{
			input: '<math/>\n\n<p>foo<br>bar</p>\n',
			shape: 'a self-closing MathML root',
		},
	])(
		'leaves $shape and later blocks to plain Prettier',
		async ({ input }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(1);
		}
	);

	test('formats the region around a rejected SVG block and its neighbors', async () => {
		const input =
			'<details><summary>Foo</summary>\n\n<div><svg><path/></svg></div>\n\n> Press <KBD>Enter</KBD>.\n\n</details>\n';
		const expectedOutput =
			'<details>\n    <summary>Foo</summary>\n\n<div><svg><path/></svg></div>\n\n> Press <kbd>Enter</kbd>.\n\n</details>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('keeps foreign tags literal in code, attributes, comments, and raw text', async () => {
		const input =
			'Use `<svg/>` with <SPAN title="</math>">foo</SPAN> and <!-- <math> --> <KBD>Enter</KBD>.\n\n<script>const tag = "<svg>";</script>\n';
		const expectedOutput =
			'Use `<svg/>` with <span title="</math>">foo</span> and <!-- <math> --> <kbd>Enter</kbd>.\n\n<script>\n    const tag = "<svg>";\n</script>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});
});

describe('Reading Tags', () => {
	test('ends a tag name where Prettier’s HTML lexer ends it', async () => {
		const input =
			'<div>\n<span=foo>Network map</span>\n</div>\n\nPress <KBD>Enter</KBD>.\n';
		const expectedOutput =
			'<div>\n    <span ="foo">Network map</span>\n</div>\n\nPress <kbd>Enter</kbd>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('reads a closing tag whose name starts with a digit as Prettier’s HTML lexer does', async () => {
		const input =
			'<div>Network map</1div></div>\n\nPress <KBD>Enter</KBD>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			'<div>Network map</1div></div>\n\nPress <kbd>Enter</kbd>.\n'
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('reads `</` and an em space inside a `title` as raw text', async () => {
		const input =
			'<title>Network map</\u2003title> <!-- literal</title>\n\nPress <KBD>Enter</KBD>.\n';
		const expectedOutput =
			'<title>Network map</\u2003title> <!-- literal</title>\n\nPress <kbd>Enter</kbd>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('ends raw text at a closing tag after a control character read as whitespace', async () => {
		const input =
			'<title>Network map</\u001Ftitle>\n\nPress <KBD>Enter</KBD>.\n';
		const expectedOutput =
			'<title>Network map</title>\n\nPress <kbd>Enter</kbd>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{ character: '\u000B', name: 'a line tabulation' },
		{ character: '\u00A0', name: 'a no-break space' },
	])(
		'lays out Markdown in a raw `p` tag whose name ends in $name',
		async ({ character }) => {
			const input = `<div>\n<p${character}id="foo">\n\nbar\n\n</p>\n</div>\n`;
			const expectedOutput =
				'<div>\n    <p id="foo">\n\nbar\n\n</p>\n</div>\n';

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toStrictEqual([]);
		}
	);

	test('reads a closing tag with whitespace after `</`', async () => {
		const input = '<div>Network map</ div>\n\nPress <KBD>Enter</KBD>.\n';
		const expectedOutput =
			'<div>Network map</div>\n\nPress <kbd>Enter</kbd>.\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('rejects a closing tag whose name starts with an em space', async () => {
		const input = '<div>Before</\u2003br>After</div>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			await format(input, { ...SPEC_EXAMPLE_OPTIONS, plugins: [] })
		);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'with `=` after `br`',
			input: '<div>Before</br=foo>After</div>\n',
		},
		{
			context: 'with `=` after `img`',
			input: '<div>Before</img=foo>After</div>\n',
		},
		{
			context: 'with a word after `br`',
			input: '<div>Before</br x>After</div>\n',
		},
	])(
		'keeps `</` text that forms no closing tag as written $context',
		async ({ input }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(input);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'before a digit',
			fragment: '<div align="center">a </3 b</div>',
		},
		{
			context: 'before a hyphen',
			fragment: '<div align="center">a </ - b</div>',
		},
		{
			context: 'before a name and a word',
			fragment: '<div align="center">a </x b</div>',
		},
	])(
		'reads tags after `</` text that forms no closing tag $context',
		async ({ fragment }) => {
			const input = `${fragment}\n\nSee <a href='foo'>docs</a>.\n`;

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(`${fragment}\n\nSee <a href="foo">docs</a>.\n`);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'that text without the form of a closing tag leaves open',
			input: "<div>Before</div=foo>\n\nSee <a href='foo'>docs</a>.\n",
		},
		{
			context: 'whose closing tag its HTML block cuts off',
			input: "<div>\n<p>Before</p></div\n\nSee <a href='foo'>docs</a>.\n",
		},
	])(
		'rejects through the end of the container after an element $context',
		async ({ input }) => {
			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(input);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{ comment: '<!-->', context: 'with `>` right after its opening' },
		{ comment: '<!--->', context: 'with `->` right after its opening' },
	])(
		'rejects only the inline region of an unfinished comment $context',
		async ({ comment }) => {
			const input = `Read ${comment} for details.\n\nPress <KBD>Enter</KBD>.\n`;

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				`Read ${comment} for details.\n\nPress <kbd>Enter</kbd>.\n`
			);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);
});

describe('Stability', () => {
	test('trims trailing whitespace after a final comment without a notice', async () => {
		const { notices, output } = await formatWithNotices(
			'<!-- Comment -->\u00A0\n',
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe('<!-- Comment -->\n');
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test.each([
		{ name: 'U+000B', space: '\u000B' },
		{ name: 'U+00A0', space: '\u00A0' },
		{ name: 'U+3000', space: '\u3000' },
		{ name: 'U+FEFF', space: '\uFEFF' },
	])(
		'leaves the final HTML block to Prettier when it trims `$name`',
		async ({ space }) => {
			const input = `<video src="foo.mp4">\n</video>${space}\n`;
			const plain = await format(input, {
				parser: 'markdown',
				tabWidth: 4,
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(plain);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				output
			);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'a task item',
			end: '</div>',
			nextStart: '<div>\n\n- [x] Write the docs\n\n</div>',
			start: '<div>\n\n- [x] Write the docs\n  </div>',
		},
		{
			context: 'a paragraph',
			end: '</div>',
			nextStart: '<div>\n\nCopyright <year>\n</div>',
			start: '<div>\n\nCopyright <year>\n    </div>',
		},
		{
			context: 'a paragraph just before a block',
			end: '</div>',
			nextStart: '<div>\n\nfoo\n</div>\n<p>bar</p>',
			start: '<div>\n\nfoo\n    </div>\n<p>bar</p>',
		},
		{
			context: 'a setext heading',
			end: '</div>',
			nextStart: '<div>\n\nfoo\n</div>\n===',
			start: '<div>\n\nfoo\n    </div>\n===',
		},
		{
			context: 'a link title',
			end: '</div>',
			nextStart: '<div>\n\n[foo](bar "baz\n</div>\n")',
			start: '<div>\n\n[foo](bar "baz\n    </div>")',
		},
		{
			context: 'a link title before SVG',
			end: '</div>',
			nextStart: '<div>\n\n[foo](bar "baz\n</div>") <svg></svg>',
			start: '<div>\n\n[foo](bar "baz\n    </div>") <svg></svg>',
		},
		{
			context: 'a title before an ignore range',
			end: '</div>',
			nextStart:
				'<div>\n\n[foo](bar "baz\n</div>")\n<!-- prettier-ignore-start -->\n<p   >qux</p>\n\n<!-- prettier-ignore-end -->',
			start: '<div>\n\n[foo](bar "baz\n    </div>")\n<!-- prettier-ignore-start -->\n<p   >qux</p>\n\n<!-- prettier-ignore-end -->',
		},
		{
			context: 'a code span after SVG',
			end: '</div>',
			nextStart: '<div>\n\nfoo\n<hr> <svg></svg> `</div>`',
			start: '<div>\n\nfoo\n    <hr> <svg></svg> `</div>`',
		},
		{
			context: 'an inline element',
			end: '</div>',
			nextStart: '<div>\n\nfoo <svg></svg> <div>bar\n</div>',
			start: '<div>\n\nfoo <svg></svg> <div>bar\n    </div>',
		},
		{
			context: 'a nested task item',
			end: '</details>',
			nextStart:
				'<details>\n\n<div></i>\n\n- [x] Write the docs\n\n</details>\n\n</div>',
			start: '<details>\n\n<div></i>\n\n- [x] Write the docs\n  </details>\n\n</div>',
		},
	])(
		'rejects enclosing HTML when a closing tag leaves $context',
		async ({ end, nextStart, start }) => {
			const input = `${start}

<p align="center">
<a href="https://example.com">Read more</a>
</p>

${end}

<p   class='foo'>bar</p>
`;
			const plain = await format(input, {
				parser: 'markdown',
				tabWidth: 4,
			});
			const expected = plain.replace(
				"<p   class='foo'>",
				'<p class="foo">'
			);

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expected);
			expect(notices).toHaveLength(1);

			// Prettier moved the closing tag, so the next pass can format the
			// paragraph outside the rejected element.
			const next = await formatWithNotices(output, SPEC_EXAMPLE_OPTIONS);

			expect(next.output).toBe(`${nextStart}

<p align="center">
    <a href="https://example.com">Read more</a>
</p>

${end}

<p class="foo">bar</p>
`);
		}
	);

	test.each([
		{
			container: 'block quote',
			nextLine: '>     <em>qux</em>',
			source: '> <div>\n>\n> [foo](bar "baz\n>     <!-- Comment -->")\n>\n> <p>\n> <em>qux</em>\n> </p>\n>\n> </div>',
		},
		{
			container: 'list item',
			nextLine: '      <em>quux</em>',
			source: '- <div>\n\n  [foo](bar "baz\n      - qux")\n\n  <p>\n  <em>quux</em>\n  </p>\n\n  </div>',
		},
	])(
		'rejects enclosing HTML when Prettier splits a $container in a link title',
		async ({ nextLine, source }) => {
			const input = `${source}\n\n<p   class='foo'>bar</p>\n`;
			const plain = await format(input, {
				parser: 'markdown',
				tabWidth: 4,
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(
				plain.replace("<p   class='foo'>", '<p class="foo">')
			);
			expect(notices).toHaveLength(1);

			// The separate containers let the next pass format the paragraph.
			const next = await formatWithNotices(output, SPEC_EXAMPLE_OPTIONS);

			expect(next.output).toContain(`\n${nextLine}\n`);
		}
	);

	test.each([
		{
			context: 'at the root',
			input: 'foo\n    <!-- display: block -->\n<ul><li>bar</li></ul>\n',
			nextOutput:
				'foo\n<!-- display: block -->\n<ul>\n    <li>bar</li>\n</ul>\n',
			output: 'foo\n<!-- display: block -->\n<ul><li>bar</li></ul>\n',
		},
		{
			context: 'inside an element',
			input: '<div><section>\n\nfoo\n    <!-- display: none -->\n<ul><li>bar</li></ul>\n\n</section></div>\n',
			nextOutput:
				'<div\n    ><section>\n\nfoo\n<!-- display: none -->\n<ul>\n            <li>bar</li>\n        </ul>\n\n</section></div\n>\n',
			output: '<div\n    ><section>\n\nfoo\n<!-- display: none -->\n<ul><li>bar</li></ul>\n\n</section></div\n>\n',
		},
		{
			context: 'after leaving a nested list item',
			input: '<div><section>\n\n- - foo\n\n  <!-- display: block -->\n\n<ul><li>bar</li></ul>\n\n</section></div>\n',
			nextOutput:
				'<div\n    ><section>\n\n-   - foo\n\n<!-- display: block -->\n\n<ul>\n            <li>bar</li>\n        </ul>\n\n</section></div\n>\n',
			output: '<div\n    ><section>\n\n-   - foo\n\n  <!-- display: block -->\n\n<ul><li>bar</li></ul>\n\n</section></div\n>\n',
		},
		{
			context: 'inside a conditional comment',
			input: 'foo\n    <!-- display: block -->\n<!--[if IE]><ul><li>bar</li></ul><![endif]-->\n',
			nextOutput:
				'foo\n<!-- display: block -->\n<!--[if IE]>\n    <ul\n        ><li>bar</li></ul\n    >\n<![endif]-->\n',
			output: 'foo\n<!-- display: block -->\n<!--[if IE]><ul><li>bar</li></ul><![endif]-->\n',
		},
	])(
		'rejects the list when a `display` directive gains a target $context',
		async ({
			input,
			nextOutput: expectedNextOutput,
			output: expectedOutput,
		}) => {
			const options = {
				...SPEC_EXAMPLE_OPTIONS,
				htmlWhitespaceSensitivity: 'strict' as const,
			};

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			expect(notices).toHaveLength(2);

			// The next pass sees the directive before formatting the list.
			const nextOutput = await format(output, options);

			expect(nextOutput).toBe(expectedNextOutput);
			await expect(format(nextOutput, options)).resolves.toBe(nextOutput);
		}
	);

	test.each([
		{
			context: 'an ordinary comment',
			input: 'foo\n    <!-- Comment -->\n<ul><li>bar</li></ul>\n',
			output: 'foo\n<!-- Comment -->\n<ul\n    ><li>bar</li></ul\n>\n',
		},
		{
			context: 'two consecutive `display` directives',
			input: 'foo\n    <!-- display: none -->\n<!-- display: block -->\n<ul><li>bar</li></ul>\n',
			output: 'foo\n<!-- display: none -->\n<!-- display: block -->\n<ul>\n    <li>bar</li>\n</ul>\n',
		},
		{
			context: 'a paragraph after a `display` directive',
			input: 'foo\n    <!-- display: block -->\n\nbar\n\n<ul><li>baz</li></ul>\n',
			output: 'foo\n<!-- display: block -->\n\nbar\n\n<ul\n    ><li>baz</li></ul\n>\n',
		},
	])(
		'formats a list after $context',
		async ({ input, output: expectedOutput }) => {
			const options = {
				...SPEC_EXAMPLE_OPTIONS,
				htmlWhitespaceSensitivity: 'strict' as const,
			};

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(output);
			expect(notices).toHaveLength(1);
		}
	);

	test.each([
		{
			context: 'with CSS whitespace rules',
			input: "<div><a class='foo'><div>\n\nfoo\n    <p>bar</p>\n\n</div></a></div>",
			noticeCount: 1,
			options: { htmlWhitespaceSensitivity: 'css' },
			output: '<div>\n    <a class="foo"\n        ><div>\n\nfoo\n<p>bar</p>\n\n</div></a\n    >\n</div>',
		},
		{
			context: 'with strict fragment whitespace rules',
			input: '<div><section>\n\nfoo\n    <p>bar</p>\n\n</section></div>',
			noticeCount: 1,
			options: {
				htmlFragmentWhitespaceSensitivity: 'strict',
				htmlWhitespaceSensitivity: 'ignore',
			},
			output: '<div\n    ><section>\n\nfoo\n<p>bar</p>\n\n</section></div\n>',
		},
		{
			context: 'with a `display` directive under `ignore`',
			input: "<div><!-- display: inline --><a class='foo'><div>\n\nfoo\n    <p>bar</p>\n\n</div></a></div>",
			noticeCount: 1,
			options: { htmlWhitespaceSensitivity: 'ignore' },
			output: '<div>\n    <!-- display: inline -->\n    <a class="foo"\n        ><div>\n\nfoo\n<p>bar</p>\n\n</div></a\n    >\n</div>',
		},
		{
			context: 'when a paragraph merges with the following block',
			input: "<div><a class='foo'><div>\n\nfoo\n    <p>bar</p>\n<hr>\n\n</div></a></div>",
			nextOutput:
				'<div>\n    <a class="foo"\n        ><div>\n\nfoo\n<p>bar</p>\n            <hr />\n\n</div></a\n    >\n</div>',
			noticeCount: 2,
			options: {},
			output: '<div>\n    <a class="foo"\n        ><div>\n\nfoo\n<p>bar</p>\n<hr>\n\n</div></a\n    >\n</div>',
		},
		{
			context: 'when a block leaves a nested list item',
			input: "<div><a class='foo'><div>\n\n- - foo\n\n  <p>bar</p>\n\n</div></a></div>",
			nextOutput:
				'<div>\n    <a class="foo"\n        ><div>\n\n-   - foo\n\n<p>bar</p>\n\n</div></a\n    >\n</div>',
			noticeCount: 1,
			options: {},
			output: '<div>\n    <a class="foo"\n        ><div>\n\n-   - foo\n\n  <p>bar</p>\n\n</div></a\n    >\n</div>',
		},
		{
			context: 'when a `display` directive precedes a closing tag',
			input: '<details><summary>Notes</summary>\n\nfoo\n    <!-- display: none -->\n\n</details>',
			noticeCount: 1,
			options: {},
			output: '<details>\n    <summary>Notes</summary>\n\nfoo\n<!-- display: none -->\n\n</details>',
		},
		{
			context: 'when a new block implicitly closes a paragraph',
			input: "<div><a class='foo'><div>\n\n<p>\n\nbar\n    <p>baz</p>\n\n</p>\n\n</div></a></div>",
			noticeCount: 1,
			options: {},
			output: '<div>\n    <a class="foo"\n        ><div>\n\n<p>\n\nbar\n<p>baz</p>\n\n</p>\n\n</div></a\n    >\n</div>',
		},
		{
			context:
				'when a new block implicitly closes a paragraph under `ignore`',
			input: "<div><a class='foo'><div>\n\n<p>\n\nbar\n    <p>baz</p>\n\n</p>\n\n</div></a></div>",
			noticeCount: 1,
			options: {
				htmlFragmentWhitespaceSensitivity: 'ignore',
				htmlWhitespaceSensitivity: 'strict',
			},
			output: '<div>\n    <a class="foo">\n        <div>\n\n<p>\n\nbar\n<p>baz</p>\n\n</p>\n\n</div>\n    </a>\n</div>',
		},
	] as const)('keeps enclosing tags stable $context', async (row) => {
		const {
			input,
			noticeCount,
			options: overrides,
			output: expectedOutput,
		} = row;
		const options = { ...SPEC_EXAMPLE_OPTIONS, ...overrides };
		const aside = '\n\n<aside id="baz">qux</aside>\n';

		const { notices, output } = await formatWithNotices(
			`${input}\n\n<aside id = 'baz'>qux</aside>\n`,
			options
		);

		// Only previously rejected HTML can change on the next pass.
		const nextOutput =
			'nextOutput' in row ? row.nextOutput : expectedOutput;

		expect(output).toBe(expectedOutput + aside);
		await expect(format(output, options)).resolves.toBe(nextOutput + aside);
		expect(notices).toHaveLength(noticeCount);
	});

	test('formats the list when the line break before `>` is inside a comment', async () => {
		const input =
			"<ul class='foo'><li>\n\nfoo\n    <p>bar</p>\n\n</li></ul><!--\n > foo\n-->\n";
		const { output } = await formatWithNotices(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(
			'<ul class="foo">\n    <li>\n\nfoo\n<p>bar</p>\n\n</li>\n</ul>\n<!--\n > foo\n-->\n'
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('formats HTML when a block ends with a paragraph and a split closing tag', async () => {
		const input =
			"<div class='foo'>\n\nfoo\n    <p>bar</p>\n\n<p>baz</p></div>\n";
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			htmlWhitespaceSensitivity: 'strict' as const,
		};
		const { output } = await formatWithNotices(input, options);

		expect(output).toBe(
			'<div class="foo">\n\nfoo\n<p>bar</p>\n\n<p>baz</p></div\n>\n'
		);
		await expect(format(output, options)).resolves.toBe(output);
	});

	test('formats enclosing HTML when an inline element moves intact into a block', async () => {
		const input =
			"<div   class='foo'>\n\nfoo\n    <section>bar<br /></section>\n\n</div>\n";

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			'<div class="foo">\n\nfoo\n<section>bar<br /></section>\n\n</div>\n'
		);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('formats enclosing HTML around an indented rejected list', async () => {
		const list = '  <ul>\n  <li>bar\n\nbaz\n\n  </ul>';

		const { notices, output } = await formatWithNotices(
			`<div   class='foo'>\n\n${list}\n\n</div>\n`,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(`<div class="foo">\n\n${list}\n\n</div>\n`);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toHaveLength(1);
	});

	test('formats enclosing HTML around a protected pair in separate blocks', async () => {
		const range =
			'<!-- prettier-ignore-start -->\n\n<section>\n\nfoo\n\n</section>\n\n<!-- prettier-ignore-end -->';

		const { notices, output } = await formatWithNotices(
			`<div   class='foo'>\n\n${range}\n\n</div>\n`,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(`<div class="foo">\n\n${range}\n\n</div>\n`);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('rejects enclosing HTML when a tag leaves an item over the element limit', async () => {
		const input = `<div   class='foo'>

- [x] Write the docs
  </div>${'<ul>'.repeat(100)}

${'</ul>'.repeat(100)}

<p>
<em>bar</em>
</p>

</div>

<p   class='baz'>qux</p>
`;
		const plain = await format(input, { parser: 'markdown', tabWidth: 4 });

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(
			plain.replace("<p   class='baz'>", '<p class="baz">')
		);
		expect(notices).toHaveLength(1);
	});

	test('rejects enclosing HTML when an opening tag leaves a paragraph', async () => {
		const input =
			'<section>\n\nfoo <br>\n    <div>\n\n<p>\n<em>bar</em>\n</p>\n\n</div>\n\n</section>\n';
		const plain = await format(input, { parser: 'markdown', tabWidth: 4 });

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);

		// The opening tag now starts a block that encloses the paragraph.
		const next = await formatWithNotices(output, SPEC_EXAMPLE_OPTIONS);

		expect(next.output).toBe(`<section>

foo <br />
<div>

<p>
            <em>bar</em>
        </p>

</div>

</section>
`);
	});

	test('rejects enclosing HTML when a new tag takes an existing closing tag', async () => {
		const input =
			'<div>\n\n<section>\n\n[foo](bar "baz\n    <section>")\n</section>\n\n<p>\n<em>qux</em>\n</p>\n\n</section>\n\n</div>\n';
		const plain = await format(input, { parser: 'markdown', tabWidth: 4 });

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(plain);
		expect(notices).toHaveLength(1);

		// The first section now extends around the paragraph.
		const next = await formatWithNotices(output, SPEC_EXAMPLE_OPTIONS);

		expect(next.output).toContain(
			'\n<p>\n            <em>qux</em>\n        </p>\n'
		);
	});

	test('formats independent HTML around a moved tag with no enclosing region', async () => {
		const input = `<p   class='foo'>bar</p>

- [x] Write the docs
  <div>

<p align="center">
<a href="https://example.com">Read more</a>
</p>

</div>

<p   class='baz'>qux</p>
`;
		const { output } = await formatWithNotices(input, SPEC_EXAMPLE_OPTIONS);
		const next = await formatWithNotices(output, SPEC_EXAMPLE_OPTIONS);

		for (const text of [output, next.output]) {
			expect(text).toContain('<p class="foo">bar</p>\n\n- [x]');
			expect(text).toContain('</div>\n\n<p class="baz">qux</p>\n');
		}
	});

	test('realigns a list without a notice when the inline HTML stays unchanged', async () => {
		const input = '1. - a\n2. Press <kbd>Enter</kbd> to continue.\n';
		const { notices, output } = await formatWithNotices(
			input,
			WRAPPING_OPTIONS
		);

		expect(output).toBe(
			'1.  - a\n2. Press <kbd>Enter</kbd> to continue.\n'
		);
		expect(notices).toStrictEqual([]);
	});

	test('formats tags after a checkbox in an aligned ordered list', async () => {
		const input = '1.  [ ] <br> Continue\n';
		const expected = '1.  [ ] <br /> Continue\n';

		await expect(format(input, WRAPPING_OPTIONS)).resolves.toBe(expected);
	});

	test('keeps a link beside inline HTML when ordered list markers realign', async () => {
		const input = '1. - a\n2. <br> [x]\n\n[x]: /u\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 13 };
		const { notices, output } = await formatWithNotices(input, options);

		expect(notices).toHaveLength(1);
		expect(output).toBe('1.  - a\n2. <br> [x]\n\n[x]: /u\n');

		const aligned = '1.  - a\n2.  <br> [x]\n\n[x]: /u\n';

		await expect(format(output, options)).resolves.toBe(aligned);
		await expect(format(aligned, options)).resolves.toBe(aligned);
	});

	const twoDigitItems = Array.from(
		{ length: 90 },
		(_, index) => `${index + 10}. foo\n`
	).join('');

	test.each([
		// Prettier pads the first marker for the nested list. On the next pass
		// it aligns the other markers, so the HTML has less room.
		{
			context: 'in a later item',
			input: '1. 1. foo\n2. <p   >bar baz</p>\n',
			nextOutput: '1.  1. foo\n2.  <p>\n        bar baz\n    </p>\n',
			printWidth: 17,
		},
		{
			context: 'in a `script` element with a blank line',
			input: '1. - foo\n2. <script>\n   bar(baz, qux, quux);\n\n   corge();\n   </script>\n',
			nextOutput:
				'1.  - foo\n2.  <script>\n        bar(\n            baz,\n            qux,\n            quux,\n        );\n\n        corge();\n    </script>\n',
			printWidth: 27,
		},
		{
			context: 'beyond the first tab stop',
			input: `9. - foo\n${twoDigitItems}100. <p   >bar baz</p>\n`,
			nextOutput: `9.  - foo\n${twoDigitItems}100.    <p>\n            bar\n            baz\n        </p>\n`,
			printWidth: 17,
		},
		{
			context: 'in a block quote',
			input: '1. - foo\n2. > <p   >bar baz</p>\n',
			nextOutput: '1.  - foo\n2.  > <p>\n    >     bar baz\n    > </p>\n',
			printWidth: 19,
		},
		{
			context: 'in a quoted list',
			input: '1. 1. foo\n2. > - <p   >bar baz</p>\n',
			nextOutput:
				'1.  1. foo\n2.  > - <p>\n    >       bar baz\n    >   </p>\n',
			printWidth: 21,
		},
		{
			// Aligning the outer list moves the inner item to a tab stop.
			context: 'when a quoted item moves to a tab stop',
			input: '1.  foo\n2. > 1. <p   >bar baz</p>\n',
			nextOutput:
				'1.   foo\n2.   > 1.   <p>\n     >           bar baz\n     >      </p>\n',
			printWidth: 24,
			tabWidth: 5,
		},
		{
			context: 'after Prettier inserts a space in a quote prefix',
			input: '>1. <p   >bar baz</p>\n',
			nextOutput: '> 1.   <p>\n>           bar baz\n>      </p>\n',
			printWidth: 19,
			tabWidth: 5,
		},
	])(
		'rejects HTML if ordered list alignment would change its wrapping $context',
		async ({
			input,
			nextOutput: expectedNextOutput,
			printWidth,
			tabWidth = SPEC_EXAMPLE_OPTIONS.tabWidth,
		}) => {
			const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth, tabWidth };
			const expectedOutput = await format(input, {
				...options,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(input, options);

			expect(output).toBe(expectedOutput);
			await expect(format(output, options)).resolves.toBe(
				expectedNextOutput
			);
			await expect(format(expectedNextOutput, options)).resolves.toBe(
				expectedNextOutput
			);
			expect(notices).toHaveLength(1);
		}
	);

	test('rejects a table when an unclosed tag moves into a nested list item', async () => {
		const input =
			'<table><tr><td>\n\n10.\n    *  -\n      <r>\n</td></tr></table>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, tabWidth: 2 };
		const expectedOutput = await format(input, { ...options, plugins: [] });
		const expectedNextOutput =
			'<table>\n  <tr>\n    <td>\n\n10. - -\n      <r>\n\n</td>\n  </tr>\n</table>\n';

		const { notices, output } = await formatWithNotices(input, options);
		const next = await formatWithNotices(output, options);
		const last = await formatWithNotices(next.output, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(1);
		expect(next.output).toBe(expectedNextOutput);
		expect(last.output).toBe(expectedNextOutput);
	});

	test('formats HTML when the first marker needs no extra padding', async () => {
		const input = '99. - foo\n1. <p   >bar baz</p>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 17 };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe('99. - foo\n1. <p>bar baz</p>\n');
		await expect(format(output, options)).resolves.toBe(output);
		expect(notices).toStrictEqual([]);
	});

	test('keeps a `br` tag on one line before and after list alignment', async () => {
		const input = '1. - foo\n2. <br   data-foo="bar"/>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 24 };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe('1.  - foo\n2. <br data-foo="bar" />\n');
		await expect(format(output, options)).resolves.toBe(
			'1.  - foo\n2.  <br data-foo="bar" />\n'
		);
		expect(notices).toStrictEqual([]);
	});

	test('formats neighboring HTML that still fits after list alignment', async () => {
		const input = '1. 1. foo\n2. <p   >bar baz</p>\n3. <p   >qux</p>\n';
		const options = { ...SPEC_EXAMPLE_OPTIONS, printWidth: 17 };

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(
			'1.  1. foo\n2. <p   >bar baz</p>\n3. <p>qux</p>\n'
		);
		await expect(format(output, options)).resolves.toBe(
			'1.  1. foo\n2.  <p>\n        bar baz\n    </p>\n3.  <p>qux</p>\n'
		);
		expect(notices).toHaveLength(1);
	});

	test('formats documents without depending on earlier calls', async () => {
		const input = '- <div   >foo\n  <p   >bar</p></div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);
		await format('> <span   >baz</span>\n', {
			...SPEC_EXAMPLE_OPTIONS,
			parser: 'remark',
			tabWidth: 2,
			useTabs: true,
		});

		await expect(format(input, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(output);
	});

	test('rejects a paragraph that Prettier would wrap without list indentation', async () => {
		const input =
			'- See <img src="foo.png"> <b>poster</b>\n\n\t<!-- prettier-ignore -->\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 40 };
		const expectedOutput = await format(input, { ...options, plugins: [] });

		// The first pass rejects the paragraph. The next pass may accept it
		// because the directive now sits in the paragraph’s column.
		const expectedNextOutput =
			'- See <img src="foo.png" />\n  <b>poster</b>\n\n  <!-- prettier-ignore -->\n';

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(expectedNextOutput);
		expect(notices).toHaveLength(1);
	});

	test.each([
		{
			context: 'after a line break in text',
			input: '- See <img src="foo.png"> <b>poster</b>\n  today\n\n\t<!-- prettier-ignore -->\n',
			nextOutput:
				'- See <img src="foo.png" /> <b>poster</b>\n  today\n\n  <!-- prettier-ignore -->\n',
		},
		{
			context: 'after a hard line break',
			input: '- See <img src="foo.png"> <b>poster</b>  \n  today\n\n\t<!-- prettier-ignore -->\n',
			nextOutput:
				'- See <img src="foo.png" /> <b>poster</b>  \n  today\n\n  <!-- prettier-ignore -->\n',
		},
		{
			context: 'after a line break in text that follows a code span',
			input: '- See <img src="foo.png"> <b>poster</b> `npm run\n  build` and\n  today\n\n\t<!-- prettier-ignore -->\n',
			nextOutput:
				'- See <img src="foo.png" /> <b>poster</b> `npm run\nbuild` and\n  today\n\n  <!-- prettier-ignore -->\n',
		},
	])(
		'rejects a paragraph that Prettier prints without list indentation $context',
		async ({ input, nextOutput: expectedNextOutput }) => {
			const expectedOutput = await format(input, {
				...SPEC_EXAMPLE_OPTIONS,
				plugins: [],
			});

			const { notices, output } = await formatWithNotices(
				input,
				SPEC_EXAMPLE_OPTIONS
			);

			expect(output).toBe(expectedOutput);
			await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
				expectedNextOutput
			);
			expect(notices).toHaveLength(1);
		}
	);

	test('retries rejected inline HTML after a list item’s indentation changes', async () => {
		const input =
			'- See <img src="foo.png"> <b>poster</b>\n\n\t<!-- Comment -->\n';
		const expectedOutput =
			'- See <img src="foo.png" />\n  <b>poster</b>\n\n  <!-- Comment -->\n';
		const options = { ...WRAPPING_OPTIONS, printWidth: 40 };

		const { notices, output } = await formatWithNotices(input, options);

		const plainOutput = await format(input, { ...options, plugins: [] });

		const second = await formatWithNotices(output, options);

		expect(output).toBe(plainOutput);
		expect(second.output).toBe(expectedOutput);
		await expect(format(second.output, options)).resolves.toBe(
			second.output
		);
		expect(notices).toHaveLength(1);
		expect(second.notices).toStrictEqual([]);
	});
});

describe('Output', () => {
	test('adds a final newline after HTML', async () => {
		const input = '<div   >foo</div>';
		const expectedOutput = '<div>foo</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('removes blank lines at the end of the document after HTML', async () => {
		const input = '<div   >foo</div>\n\n\n\n';
		const expectedOutput = '<div>foo</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('removes blank lines at the end of the document after HTML in list items', async () => {
		const input = '- <div   >foo\n  </div>\n\n\n';
		const expectedOutput = '- <div>foo</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});

	test('keeps attributes that collide with successive marker prefixes', async () => {
		const input =
			'<div   >\n<div data-prettier-markdown-html--break></div>\n\nfoo\n\n</div>\n';
		const expectedOutput =
			'<div>\n    <div data-prettier-markdown-html--break></div>\n\nfoo\n\n</div>\n';

		const { notices, output } = await formatWithNotices(
			input,
			SPEC_EXAMPLE_OPTIONS
		);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
		expect(notices).toStrictEqual([]);
	});

	test('keeps text that looks like internal markers', async () => {
		const input =
			'<div data-prettier-markdown-html-1>\n\nfoo\n\n<p   >bar</p>\n\n</div>\n';
		const expectedOutput =
			'<div data-prettier-markdown-html-1>\n\nfoo\n\n<p>bar</p>\n\n</div>\n';

		const output = await format(input, SPEC_EXAMPLE_OPTIONS);

		expect(output).toBe(expectedOutput);
		await expect(format(output, SPEC_EXAMPLE_OPTIONS)).resolves.toBe(
			output
		);
	});
});

describe('Errors', () => {
	test('rejects every region in a container whose layout fails', async () => {
		// Force a layout failure with a replacement HTML parser.
		const pluginThrowingHTML = {
			parsers: {
				html: {
					astFormat: 'html',
					locEnd: () => 0,
					locStart: () => 0,
					parse: () => {
						throw new Error('foo');
					},
				},
			},
		} satisfies Plugin;
		const input =
			'<div   >bar</div>\n\nSee the <a   href="#usage">usage</a>.\n';
		const options = {
			...SPEC_EXAMPLE_OPTIONS,
			plugins: [pluginMarkdownHTML, pluginThrowingHTML],
		} satisfies Options;
		const expectedOutput = await format(input, {
			...options,
			plugins: [pluginThrowingHTML],
		});

		const { notices, output } = await formatWithNotices(input, options);

		expect(output).toBe(expectedOutput);
		expect(notices).toHaveLength(2);
	});

	test('identifies the plugin and retains the cause in debug mode', async () => {
		vi.stubEnv('PRETTIER_DEBUG', '1');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		let result: unknown;

		try {
			await format('<p><div></div></p>\n', SPEC_EXAMPLE_OPTIONS);
		} catch (error: unknown) {
			result = error;
		}

		assert.instanceOf(result, Error);

		expect(result.message).toContain('prettier-plugin-markdown-html');
		expect(result.cause).toBeInstanceOf(SyntaxError);
	});
});
