import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import findDocumentRegions from '../find-document-regions/index.ts';
import readRawHTML from '../read-raw-html/index.ts';
import checkRegionAcceptance from './index.ts';

async function decideRegions(
	markdown: string,
	getCorrections?: (tokens: Regions.Token[]) => Regions.Corrections
): Promise<string[]> {
	const root = (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
	const document = readRawHTML(root, markdown);
	const documentRegions = await findDocumentRegions(
		document,
		getCorrections?.(document.fragments.flatMap(({ tokens }) => tokens))
	);
	const verdicts = await checkRegionAcceptance(documentRegions);

	return describeRegions(documentRegions.regions, verdicts);
}

function describeRegions(
	regions: ReadonlyArray<Regions.Region>,
	verdicts: ReadonlyMap<Regions.Region, Regions.Verdict>,
	depth = 0
): string[] {
	return regions.flatMap((region) => {
		const container =
			region.container.kind === 'root'
				? ''
				: ` in ${region.container.kind}`;
		const lines =
			region.kind === 'block'
				? `${region.nodes[0]!.position!.start.line}-${region.nodes.at(-1)!.position!.end.line}`
				: `${region.node.position!.start.line}`;
		const protection = region.isProtected ? ' protected' : '';

		return [
			`${'  '.repeat(depth)}${region.kind} ${lines}${container}${protection}: ${describeVerdict(verdicts.get(region)!)}`,
			...describeRegions(region.regions, verdicts, depth + 1),
		];
	});
}

function describeVerdict(verdict: Regions.Verdict): string {
	if (verdict.isAccepted) {
		return 'accepted';
	}

	const { problem } = verdict;

	if (problem.kind === 'embedded-ignore') {
		return problem.kind;
	}

	const { column, line } = problem.position;

	return `${problem.kind} at ${line}:${column}`;
}

function selectClosingTags(
	tokens: ReadonlyArray<Regions.Token>,
	name: string
): Regions.ClosingTag[] {
	return tokens.filter(
		(token): token is Regions.ClosingTag =>
			token.kind === 'closing-tag' && token.name === name
	);
}

test.each([
	{
		example: 'Overview',
		input: `<p align="center"><img src="https://prettier.io/icon.png" alt=""></p>
<h1 align="center">Prettier</h1>
<p align="center">Format code in your editor.<br>Check it on the command line.</p>
`,
		output: ['block 1-3: accepted'],
	},
	{
		example: 'Formatting Scope',
		input: `Press <kbd class='key'>⌘</kbd>+<kbd class='key'>S</kbd> to save the file.

> <p align='center'><b>Tip:</b> enable format on save in your editor.</p>

Write \`<kbd class='key'>\` to style a key.
`,
		output: ['inline 1: accepted', 'block 3-3 in blockquote: accepted'],
	},
	{
		example: 'Document Regions',
		input: `<details><summary>Install Prettier</summary>

In <project-directory>, type \`npm install --save-dev --save-exact prettier\` and press <KBD>Enter</KBD>.

<div><a href='https://prettier.io/docs/install'>Installation guide</a></div>

</details>

Try the options in the <A href='https://prettier.io/playground'>playground</A>.
`,
		output: [
			'block 1-7: accepted',
			'  inline 3: input at 3:4',
			'  block 5-5: accepted',
			'inline 9: accepted',
		],
	},
	{
		example: 'Block HTML',
		input: `## Try the playground

  <p align="center">
  <a href="https://prettier.io/playground">Open the Prettier playground</a>
  </p>

Paste a snippet to compare the source with the formatted code.
`,
		output: ['block 3-5: accepted'],
	},
	{
		example: 'Fragment Indentation',
		input: `<table>
<tr>
<td>

**Before**: \`const ready=true\`

</td>
<td>

**After**: \`const ready = true;\`

</td>
</tr>
</table>
`,
		output: ['block 1-14: accepted'],
	},
	{
		example: 'Blank Lines',
		input: `Start with the defaults and adjust them for your project.
<div><a href="https://prettier.io/docs/options">Formatting options</a></div>
`,
		output: ['block 2-2: accepted'],
	},
	{
		example: 'Blank Lines in a tight list',
		input: `1. Choose the options your project needs
   <div><a href='https://prettier.io/docs/options'>Formatting options</a></div>
2. Save them in \`.prettierrc\`
`,
		output: ['block 2-2 in listItem: accepted'],
	},
	{
		example: 'Block Boundaries',
		input: `<a href="https://opencollective.com/prettier" title="Support Prettier on Open Collective">
  <img src="https://prettier.io/icon.png" width="48" alt="Sponsor Prettier">
</a>
`,
		output: ['block 1-3: accepted'],
	},
	{
		example: 'Inline HTML',
		input: `See <a href="https://prettier.io/docs/cli" target="_blank" rel="noreferrer">the CLI reference</a> for details.
`,
		output: ['inline 1: accepted'],
	},
	{
		example: 'Line Breaks',
		input: `<img src="https://prettier.io/icon.png" width="16" alt=""> [Read about formatting options](https://prettier.io/docs/options)
`,
		output: ['inline 1: accepted'],
	},
	{
		example: 'Single Lines',
		input: `# <img src="https://prettier.io/icon.png" width="32" alt=""> Editor setup

| Editor | Setup |
| --- | --- |
| VS Code | <a href='https://prettier.io/docs/editors' title='Editor integration'>Setup guide</a> |
`,
		output: ['inline 1: accepted', 'inline 5: accepted'],
	},
	{
		example: 'Content Preservation',
		input: `<a href="https://prettier.io/docs/install">
**Install Prettier locally**
</a>
`,
		output: ['block 1-3: accepted'],
	},
	{
		example: 'Normalization',
		input: `<ul><li>CSS<li>JavaScript<li>Markdown</ul>
`,
		output: ['block 1-1: accepted'],
	},
	{
		example: 'Corrections',
		input: `Prettier is free to use.</br>Donations support its development.

<div align="center">

**[Support Prettier on Open Collective](https://opencollective.com/prettier)**

</section>
`,
		output: [
			'inline 1: input at 1:25',
			'block 3-7: input at 3:1',
			'  block 7-7: input at 7:1',
		],
	},
	{
		example: 'Rejected Regions',
		input: `Copyright © <year> <copyright-holder>. <a href='LICENSE'>MIT License</a>.

Read the <a href='CONTRIBUTING.md'>contributing guide</a> before opening a pull request.
`,
		output: ['inline 1: input at 1:13', 'inline 3: accepted'],
	},
	{
		example: 'Tag Matching',
		input: `<a href='https://prettier.io'>![Prettier](https://prettier.io/icon.png)</a>

Run Prettier locally<SUP>[install guide](https://prettier.io/docs/install)</SUP>.
`,
		output: ['inline 1: accepted', 'inline 3: accepted'],
	},
	{
		example: 'Tag Matching across HTML blocks',
		input: `<ul>
<li>Editor setup

Enable **format on save** for this project.

</ul>

On macOS, press <KBD>⌘</KBD>+<KBD>S</KBD> to save the file.
`,
		output: ['block 1-6: input at 2:1', 'inline 8: accepted'],
	},
	{
		example: 'Comments, Scripts, Preformatted Text',
		input: `<table>
<tr>
<td>
<pre>

npm install --save-dev --save-exact prettier

</pre>
</td>
</tr>
</table>

Press <KBD>Enter</KBD> to run it.
`,
		output: ['block 1-11: input at 4:1', 'inline 13: accepted'],
	},
	{
		example: 'Ignore Directives',
		input: `<!-- prettier-ignore-start -->
<table><tr><th>Install</th><th>Try online</th></tr><tr><td><a href="https://prettier.io/docs/install">Local setup</a></td><td><a href="https://prettier.io/playground">Playground</a></td></tr></table>

<!-- prettier-ignore-end -->

See the <a href='https://prettier.io/docs/cli'>CLI reference</a> for options.
`,
		output: [
			'block 1-1 protected: accepted',
			'block 2-2 protected: accepted',
			'block 4-4 protected: accepted',
			'inline 6: accepted',
		],
	},
])('decides the regions of the $example example', async ({ input, output }) => {
	await expect(decideRegions(input)).resolves.toStrictEqual(output);
});

test('accepts the Corrections examples once their corrections apply', async () => {
	await expect(
		decideRegions(
			`Install the extension.</br>Restart your editor.

<p><img src="prettier.svg" alt="Prettier"></img></p>
`,
			(tokens) => ({
				closingTags: new Map([
					[selectClosingTags(tokens, 'br')[0]!, '<br />'],
					[selectClosingTags(tokens, 'img')[0]!, ''],
				]),
			})
		)
	).resolves.toStrictEqual(['inline 1: accepted', 'block 3-3: accepted']);
});

test('rejects unpaired closing tags', async () => {
	await expect(
		decideRegions('<div>foo</div></span>\n\nbar</b>\n')
	).resolves.toStrictEqual([
		'block 1-1: input at 1:15',
		'inline 3: input at 3:4',
	]);
});

test('rejects elements that no closing tag pairs within their boundaries', async () => {
	await expect(
		decideRegions('foo <a><b>bar</a> baz\n\n<span>\n\nqux\n')
	).resolves.toStrictEqual([
		'inline 1: input at 1:8',
		'block 3-5: input at 3:1',
	]);
});

test('accepts elements that a later tag closes within their HTML block', async () => {
	await expect(
		decideRegions('<p>Intro\n<div>Box</div>\n')
	).resolves.toStrictEqual(['block 1-2: accepted']);
});

test('rejects raw HTML that Prettier can’t parse, where Prettier fails', async () => {
	await expect(
		decideRegions(
			'foo <KBD>bar</kbd> <b>baz\n\n<p>\n\n<div>qux</div>\n\n</p>\n'
		)
	).resolves.toStrictEqual([
		'inline 1: unformattable at 1:13',
		'block 3-7: unformattable at 7:1',
		'  block 5-5: accepted',
	]);
});

test('formats the stack trace of a parser error kept for a rejected region', async () => {
	const markdown = '<p>\n\n<div>qux</div>\n\n</p>\n';
	const root = (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
	const documentRegions = await findDocumentRegions(
		readRawHTML(root, markdown)
	);
	const formatted = new Set<Error>();
	// TypeScript’s library doesn’t declare V8’s stack trace hook.
	const V8Error = Error as ErrorConstructor & {
		prepareStackTrace?: (error: Error, callSites: unknown[]) => unknown;
	};
	const { prepareStackTrace } = V8Error;

	// V8 calls this when it formats a stack trace and then releases the objects
	// on the stack where the error was thrown.
	V8Error.prepareStackTrace = (error, callSites) => {
		formatted.add(error);
		return prepareStackTrace?.(error, callSites) ?? String(error);
	};

	onTestFinished(() => {
		V8Error.prepareStackTrace = prepareStackTrace;
	});

	const verdicts = await checkRegionAcceptance(documentRegions);
	const causes = [...verdicts.values()].flatMap((verdict) =>
		!verdict.isAccepted && verdict.problem.kind === 'unformattable'
			? [verdict.problem.cause]
			: []
	);

	expect(causes).toStrictEqual([expect.any(SyntaxError)]);
	expect(formatted).toContain(causes[0]);
});

test('leaves nested regions that fail out of the HTML that Prettier parses', async () => {
	await expect(
		decideRegions('<details>\n\n<div></span></div>\n\n</details>\n')
	).resolves.toStrictEqual([
		'block 1-5: accepted',
		'  block 3-3: input at 3:6',
	]);
});

test('rejects opaque constructs and `pre` elements that continue past their fragment', async () => {
	await expect(
		decideRegions(`<div></div><!-- foo

bar -->
`)
	).resolves.toStrictEqual(['block 1-3: input at 1:12']);
	await expect(
		decideRegions(`<div><style>

foo

<p></style></div>
`)
	).resolves.toStrictEqual(['block 1-5: input at 1:6']);
	await expect(
		decideRegions('foo <script>bar</script> <pre>baz</pre>\n')
	).resolves.toStrictEqual(['inline 1: input at 1:5']);
	await expect(decideRegions('foo <pre>bar</pre>\n')).resolves.toStrictEqual([
		'inline 1: input at 1:5',
	]);
});

test('rejects a tag that its HTML block ends before completing', async () => {
	await expect(
		decideRegions('<div title="foo\n\nbar">baz</div>\n')
	).resolves.toStrictEqual([
		'block 1-3: input at 1:1',
		'  inline 3: input at 3:9',
	]);
});

test('accepts standalone Markdown ignore comments and nested HTML range comments', async () => {
	await expect(
		decideRegions('<!-- prettier-ignore -->\n<p>foo</p>\n')
	).resolves.toStrictEqual([
		'block 1-1: accepted',
		'block 2-2 protected: accepted',
	]);
	await expect(
		decideRegions(
			'<div><!-- prettier-ignore-start --><p>foo</p><!-- prettier-ignore-end --></div>\n'
		)
	).resolves.toStrictEqual(['block 1-1: accepted']);
});

test('skips the innermost region containing an embedded ignore comment', async () => {
	await expect(
		decideRegions('<div>\n\n<!-- prettier-ignore --><p>foo</p>\n\n</div>\n')
	).resolves.toStrictEqual([
		'block 1-5: accepted',
		'  block 3-3: embedded-ignore',
	]);
	await expect(
		decideRegions('foo <!-- prettier-ignore --><b>bar</b> baz\n')
	).resolves.toStrictEqual(['inline 1: embedded-ignore']);
});

test('rejects mixed range comments outside blank-line-delimited elements', async () => {
	await expect(
		decideRegions('<!-- prettier-ignore-end -->foo\n')
	).resolves.toStrictEqual(['block 1-1: input at 1:1']);
	await expect(
		decideRegions(
			'<!-- foo --><div><!-- prettier-ignore-start --><p>bar</p><!-- prettier-ignore-end --></div>\n'
		)
	).resolves.toStrictEqual(['block 1-1: input at 1:18']);
});

test('rejects elements that cross the boundary of protected source', async () => {
	await expect(
		decideRegions(`<!-- prettier-ignore -->
<p>foo <div>

bar

</div>
`)
	).resolves.toStrictEqual([
		'block 1-1: accepted',
		'block 2-6: input at 2:8',
	]);
	await expect(
		decideRegions(`<div>

foo

<!-- prettier-ignore -->
</div>
`)
	).resolves.toStrictEqual([
		'block 1-6: input at 1:1',
		'  block 5-5: accepted',
	]);
});

test('leaves formatting failures to the formatting of each region', async () => {
	vi.stubEnv('PRETTIER_DEBUG', '1');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	await expect(
		decideRegions(`<div><script>let = ;</script></div>

<div><img srcset="foo.png 100w, bar.png 2x" /></div>
`)
	).resolves.toStrictEqual(['block 1-1: accepted', 'block 3-3: accepted']);
});

test('rejects self-closing syntax on HTML elements other than void elements', async () => {
	await expect(
		decideRegions(
			'<div><pre/></div>\n\nfoo <x-a/> bar\n\n<div><div   />foo</div></div>\n'
		)
	).resolves.toStrictEqual([
		'block 1-1: input at 1:6',
		'inline 3: input at 3:5',
		'block 5-5: input at 5:6',
	]);
});

test('locates parse errors at the start of regions without HTML blocks of their own', async () => {
	await expect(
		decideRegions('<div><script>\n\n> foo <textarea>\n')
	).resolves.toStrictEqual([
		'block 1-3: input at 1:6',
		'  block 3-3 in blockquote: unformattable at 3:3',
		'    inline 3 in blockquote: input at 3:7',
	]);
});

test('rejects declarations, processing instructions, and CDATA sections', async () => {
	await expect(
		decideRegions(
			'<!DOCTYPE html>\n\n<?xml version="1.0"?>\n\nfoo <![CDATA[bar]]> baz\n'
		)
	).resolves.toStrictEqual([
		'block 1-1: input at 1:1',
		'block 3-3: input at 3:1',
		'inline 5: input at 5:5',
	]);
	await expect(
		decideRegions('<?report data="a>b"\n\n?>\n\n<p>foo</p>\n')
	).resolves.toStrictEqual([
		'block 1-3: input at 1:1',
		'block 5-5: accepted',
	]);
});

test('rejects table cells whose raw HTML contains an escaped pipe', async () => {
	await expect(
		decideRegions('| foo |\n| - |\n| <b title="bar\\|baz">qux</b> |\n')
	).resolves.toStrictEqual(['inline 3: input at 3:3']);
});

test.each([
	{ column: 11, hasPosition: true, location: 'the fragment' },
	{ column: 1, hasPosition: false, location: 'the cell' },
])(
	'locates an escaped pipe in tokenless table cell HTML at $location',
	async ({ column, hasPosition }) => {
		const input =
			'| Key | Action |\n| --- | --- |\n| <kbd   >\\|</kbd> | Splits cells |\n';
		const root = (await pluginMarkdown.parsers.markdown.parse(input, {
			originalText: input,
		} as ParserOptions)) as AST.RootNode;
		const pipe =
			root.children[0]!.children![1]!.children![0]!.children![1]!;

		pipe.type = 'html';
		pipe.value = '\\|';

		if (!hasPosition) {
			delete pipe.position;
		}

		const documentRegions = await findDocumentRegions(
			readRawHTML(root, input)
		);
		const verdicts = await checkRegionAcceptance(documentRegions);

		expect(
			describeRegions(documentRegions.regions, verdicts)
		).toStrictEqual([`inline 3: input at 3:${column}`]);
	}
);

test('rejects SVG and MathML tags in inline and block regions', async () => {
	await expect(
		decideRegions(
			'foo <svg><g></g></svg> bar\n\n<div><svg><g></g></svg></div>\n\nbaz <math><mi>x</mi></math>\n'
		)
	).resolves.toStrictEqual([
		'inline 1: input at 1:5',
		'block 3-3: input at 3:6',
		'inline 5: input at 5:5',
	]);
});

test('locates the first foreign tag in each affected region', async () => {
	await expect(
		decideRegions(
			'<details>\n\n<svg>\n\nFoo <b>bar</b>.\n\n</svg>\n\nFoo </MaTh> <svg/>.\n\n</details>\n'
		)
	).resolves.toStrictEqual([
		'block 1-11: accepted',
		'  block 3-7: input at 3:1',
		'    inline 5: accepted',
		'  inline 9: input at 9:5',
	]);
});

test.each([
	{ head: '<div><svg></svg>', verdict: 'open-elements at 201:1' },
	{
		head: '<div><!-- prettier-ignore --><svg></svg>',
		verdict: 'embedded-ignore',
	},
])(
	'decides a container with more than 100 open elements as $verdict',
	async ({ head, verdict }) => {
		await expect(
			decideRegions(
				`${head}\n\n${'<div>\n\n'.repeat(100)}foo <b></i>\n\n${'</div>\n\n'.repeat(101)}`
			)
		).resolves.toStrictEqual([`block 1-405: ${verdict}`]);
	}
);

test('decides regions nested 10,000 deep, each after the regions inside it', async () => {
	const source = '<div><!-- prettier-ignore -->';
	const regions = Array.from(
		{ length: 10_000 },
		(_, index) =>
			({
				fragments: [
					{
						isBlock: true,
						source,
						tokens: [
							{
								construct: 'comment',
								end: source.length,
								kind: 'opaque',
								start: 5,
							},
						],
					},
				],
				position: { offset: index },
				regions: [],
			}) as unknown as Regions.Region
	);

	for (const [index, region] of regions.entries()) {
		region.regions = regions.slice(index + 1, index + 2);
	}

	const verdicts = await checkRegionAcceptance({
		regions: regions.slice(0, 1),
	} as unknown as Regions.DocumentRegions);

	expect(
		[...verdicts.keys()].map(({ position }) => position.offset)
	).toStrictEqual(
		regions.map(({ position }) => position.offset).toReversed()
	);
	expect(new Set(verdicts.values().map(describeVerdict))).toStrictEqual(
		new Set(['embedded-ignore'])
	);
});
