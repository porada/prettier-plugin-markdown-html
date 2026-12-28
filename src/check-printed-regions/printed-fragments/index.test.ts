import type { ParserOptions } from 'prettier';
import type { AST } from '../../types/index.ts';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import decideRegions, { prepareLayout } from '../../decide-regions/index.ts';
import * as markdownSource from '../../slice-markdown-source/index.ts';
import {
	createRoleSentinels,
	findChangedBlocks,
	findChangedRoles,
	indexTrial,
	locateRoleSentinels,
} from './index.ts';

async function parseMarkdown(markdown: string): Promise<AST.RootNode> {
	return (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
}

async function parseTrial(
	markdown: string
): Promise<ReturnType<typeof indexTrial>> {
	return indexTrial(await parseMarkdown(markdown), markdown, markdown);
}

async function decideMarkdown(
	markdown: string
): Promise<ReturnType<typeof prepareLayout>> {
	return prepareLayout(
		await decideRegions(await parseMarkdown(markdown), {
			originalText: markdown,
		} as unknown as ParserOptions)
	);
}

test('distinguishes block and inline HTML in a printed footnote', async () => {
	const markdown =
		'[^note]: <p>foo</p>\n\n    > <p>bar</p>\n\n    Text <b>baz</b>\n\n    - <div>qux</div>\n';
	const trial = await parseTrial(markdown);

	expect(trial.inlineStarts.get(markdown.indexOf('<p>'))?.block.type).toBe(
		'root'
	);
	expect(trial.blocks.map(({ node }) => node.value)).toStrictEqual([
		'<p>bar</p>',
		'<div>qux</div>',
	]);
	expect(trial.inlineStarts.get(markdown.indexOf('<b>'))?.block.type).toBe(
		'paragraph'
	);
});

test('skips HTML blocks without a position in the trial print', async () => {
	const root = await parseMarkdown('<p>foo</p>\n');
	delete root.children[0]!.position;

	expect(indexTrial(root, '', '').blocks).toStrictEqual([]);
});

test('finds inline fragments whose role changes in the formatted document', async () => {
	const decisions = await decideMarkdown(
		'<div>foo</div>\n\n<p>bar</p>\n\nbaz <b>qux</b>\n'
	);
	const sentinels = createRoleSentinels(decisions, new Set());
	const [div, p, b, closingB, paragraphEnd] = [...sentinels.markers.values()];
	const paragraphStart = `${paragraphEnd}${sentinels.paragraphStartSuffix}`;

	const findChanges = async (printed: string) => {
		const located = locateRoleSentinels(printed, sentinels);

		return findChangedRoles(
			decisions,
			await parseTrial(located.text),
			located
		);
	};

	await expect(
		findChanges(
			`${div}<div>foo</div>\n${p}<p>bar</p>\n\n${paragraphStart}baz ${b}<b>qux${closingB}</b>${paragraphEnd}\n`
		)
	).resolves.toStrictEqual([]);

	const changes = await findChanges(
		`\`\`\`\n${div}<div>foo</div>\n\`\`\`\n\n${p}<p>bar</p>\n\nbaz\n\n${b}<b>\n\nqux${closingB}</b>\n`
	);

	expect(
		changes.map(({ problem, region }) => [region.position.line, problem])
	).toStrictEqual([
		[
			5,
			{
				kind: 'unsafe-layout',
				position: { column: 5, line: 5, offset: 32 },
			},
		],
	]);

	const withoutOpeningMarker = await findChanges(
		`${div}<div>foo</div>\n${p}<p>bar</p>\n\n${paragraphStart}baz <b>qux${closingB}</b>${paragraphEnd}\n`
	);

	expect(
		withoutOpeningMarker.map(({ problem }) => problem.kind)
	).toStrictEqual(['unsafe-layout']);
});

test('reports runs of sentinel characters that no sentinel explains as ambiguous', async () => {
	const decisions = await decideMarkdown('<div>foo</div>\n\n<p>bar</p>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [div, p] = [...sentinels.markers.values()];

	const duplicate = locateRoleSentinels(
		`${div}<div>foo</div>\n\n${p}<p>bar</p>\n${div}\n`,
		sentinels
	);
	const unexplained = locateRoleSentinels(
		`${div}<div>foo</div>\n\n${div}${p}<p>bar</p>\n`,
		sentinels
	);

	expect(duplicate.ambiguous).toStrictEqual(new Set(div));
	expect(unexplained.ambiguous).toStrictEqual(new Set(`${div}${p}`));
});

test.each([
	{
		after: '',
		before: '',
		context: 'the tag lands in a paragraph',
		tag: '<b>',
	},
	{
		after: '\n===',
		before: '',
		context: 'the tag lands in a setext heading',
		tag: '<b>',
	},
	{
		after: '',
		before: '# ',
		context: 'the parser finds a different tag',
		tag: '<i>',
	},
])(
	'rejects inline HTML from an ATX heading when $context',
	async ({ after, before, tag }) => {
		const decisions = await decideMarkdown('# See <b>guide</b>\n');
		const sentinels = createRoleSentinels(decisions, new Set());
		const [opening, closing] = [...sentinels.markers.values()];
		const located = locateRoleSentinels(
			`${before}See ${opening}${tag}guide${closing}</b>${after}\n`,
			sentinels
		);

		const changes = findChangedRoles(
			decisions,
			await parseTrial(located.text),
			located
		);

		expect(changes.map(({ problem }) => problem.kind)).toStrictEqual([
			'unsafe-layout',
		]);
	}
);

test('excludes characters from sentinels', async () => {
	const decisions = await decideMarkdown('<div>foo</div>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [sentinel] = [...sentinels.markers.values()];
	const replacements = createRoleSentinels(
		decisions,
		new Set([sentinel!, sentinels.paragraphStartSuffix])
	);
	const [replacement] = [...replacements.markers.values()];

	expect(replacements.paragraphStartSuffix).not.toBe(
		sentinels.paragraphStartSuffix
	);
	expect(replacement).not.toBe(sentinel);
});

test.each([
	{ context: 'the start marker is missing', before: '', includeStart: false },
	{
		context: 'the parser includes preceding text',
		before: 'Intro ',
		includeStart: true,
	},
	{
		context: 'the parser includes a checkbox outside a list',
		before: '[ ] ',
		includeStart: true,
	},
])('rejects a paragraph when $context', async ({ before, includeStart }) => {
	const decisions = await decideMarkdown('foo <b>bar</b>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [opening, closing, end] = [...sentinels.markers.values()];
	const start = includeStart ? `${end}${sentinels.paragraphStartSuffix}` : '';
	const located = locateRoleSentinels(
		`${before}${start}foo ${opening}<b>bar${closing}</b>${end}\n`,
		sentinels
	);

	const changes = findChangedRoles(
		decisions,
		await parseTrial(located.text),
		located
	);

	expect(changes.map(({ problem }) => problem.kind)).toStrictEqual([
		'unsafe-layout',
	]);
});

test('reports the first fragment of a region that changes role', async () => {
	const decisions = await decideMarkdown('foo <b>bar</b>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [opening, closing] = [...sentinels.markers.values()];
	const located = locateRoleSentinels(
		`\`\`\`\nfoo ${opening}<b>bar${closing}</b>\n\`\`\`\n`,
		sentinels
	);

	expect(
		findChangedRoles(
			decisions,
			await parseTrial(located.text),
			located
		).map(({ problem }) => problem.position)
	).toStrictEqual([{ column: 5, line: 1, offset: 4 }]);
});

test('reads the lines of each printed paragraph once for all of its tags', async () => {
	const decisions = await decideMarkdown(
		'foo <b>bar</b>\n<i>baz</i> qux\n\nquux <b>corge</b>\n'
	);
	const sentinels = createRoleSentinels(decisions, new Set());
	const [b, closingB, i, closingI, second, closingSecond, first, last] = [
		...sentinels.markers.values(),
	];
	const { paragraphStartSuffix } = sentinels;
	const located = locateRoleSentinels(
		`${first}${paragraphStartSuffix}foo ${b}<b>bar${closingB}</b>\n${i}<i>baz${closingI}</i> qux${first}\n\n${last}${paragraphStartSuffix}quux ${second}<b>corge${closingSecond}</b>${last}\n`,
		sentinels
	);
	const trial = await parseTrial(located.text);
	const readLinesFromContentEdge = vi.spyOn(
		markdownSource,
		'readLinesFromContentEdge'
	);
	onTestFinished(() => {
		readLinesFromContentEdge.mockRestore();
	});

	const changes = findChangedRoles(decisions, trial, located);

	expect(changes).toStrictEqual([]);
	expect(readLinesFromContentEdge).toHaveBeenCalledTimes(2);
});

test('locates identical fragments by their own sentinels', async () => {
	const decisions = await decideMarkdown(
		'foo\n\n<div>bar</div>\n\nbaz\n\n<div>bar</div>\n'
	);
	const sentinels = createRoleSentinels(decisions, new Set());
	const [first, second] = [...sentinels.markers.values()];
	const { offsets, text } = locateRoleSentinels(
		`foo\n\`\`\`\n\n${first}<div>bar</div>\n\nbaz\n\`\`\`\n\n${second}<div>bar</div>\n`,
		sentinels
	);

	expect(
		findChangedBlocks(decisions, await parseTrial(text), {
			offsets,
			text,
		}).map(({ problem }) => problem.position)
	).toStrictEqual([{ column: 1, line: 3, offset: 5 }]);
});

test('distinguishes a terminating line feed from Markdown absorbed by an HTML block', async () => {
	const decisions = await decideMarkdown(
		'<pre title="First line\nSecond line">Open</pre>\n'
	);
	const sentinels = createRoleSentinels(decisions, new Set());
	const [node, sentinel] = [...sentinels.markers][0]!;
	const formatted =
		'<pre\n    title="First line\nSecond line"\n>\nOpen</pre\n>';
	node.value = formatted;

	const locate = (suffix: string) =>
		locateRoleSentinels(`${sentinel}${formatted}${suffix}`, sentinels);
	const atEnd = locate('\n');
	const followedByText = locate('\nfoo\n');

	const endChanges = findChangedBlocks(
		decisions,
		await parseTrial(atEnd.text),
		atEnd
	);
	const textChanges = findChangedBlocks(
		decisions,
		await parseTrial(followedByText.text),
		followedByText
	);

	expect(endChanges).toStrictEqual([]);
	expect(textChanges.map(({ problem }) => problem)).toStrictEqual([
		{ kind: 'unsafe-layout', position: { column: 1, line: 1, offset: 0 } },
	]);
});

test('rejects a fragment printed as consecutive HTML blocks', async () => {
	const decisions = await decideMarkdown('<!-- foo --><div>bar</div>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [node, marker] = [...sentinels.markers][0]!;
	node.value = '<!-- foo -->\n<div>bar</div>';
	const printed = locateRoleSentinels(`${marker}${node.value}\n`, sentinels);

	const changes = findChangedBlocks(
		decisions,
		await parseTrial(printed.text),
		printed
	);

	expect(changes.map(({ problem }) => problem)).toStrictEqual([
		{ kind: 'unsafe-layout', position: { column: 1, line: 1, offset: 0 } },
	]);
});

test('defers a following fragment when an HTML block absorbs it', async () => {
	const decisions = await decideMarkdown('<div>foo</div>\n\n<p>bar</p>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [div, p] = [...sentinels.markers.values()];
	const separated = locateRoleSentinels(
		`${div}<div>foo</div>\n\n${p}<p>bar</p>\n`,
		sentinels
	);
	const adjacent = locateRoleSentinels(
		`${div}<div>foo</div>\n${p}<p>bar</p>\n`,
		sentinels
	);

	expect(
		findChangedBlocks(
			decisions,
			await parseTrial(separated.text),
			separated
		)
	).toStrictEqual([]);
	expect(
		findChangedBlocks(
			decisions,
			await parseTrial(adjacent.text),
			adjacent
		).map(({ problem }) => problem)
	).toStrictEqual([
		{ kind: 'unsafe-layout', position: { column: 1, line: 1, offset: 0 } },
	]);
});

test('finds HTML blocks whose lines or container change in the formatted document', async () => {
	const decisions = await decideMarkdown(
		'- foo\n\n  <div>bar</div>\n\n- <p>baz</p>\n'
	);
	const sentinels = createRoleSentinels(decisions, new Set());
	const [div, p] = [...sentinels.markers.values()];

	const findChanges = async (printed: string) => {
		const located = locateRoleSentinels(printed, sentinels);

		return findChangedBlocks(
			decisions,
			await parseTrial(located.text),
			located
		).map(({ problem, region }) => [region.position.line, problem.kind]);
	};

	await expect(
		findChanges(`- foo\n\n  ${div}<div>bar</div>\n\n- ${p}<p>baz</p>\n`)
	).resolves.toStrictEqual([]);
	await expect(
		findChanges(`- foo\n\n${div}<div>bar</div>\n\n- ${p}<p>baz</p>\n`)
	).resolves.toStrictEqual([[3, 'unsafe-layout']]);
	await expect(
		findChanges(
			`- foo\n\n  ${div}<div>\n      bar</div>\n\n- ${p}<p>baz</p>\n`
		)
	).resolves.toStrictEqual([[3, 'unsafe-layout']]);
	await expect(
		findChanges(
			`- foo\n\n  ${div}<div>bar</div>\n  qux\n- ${p}<p>baz</p>\n`
		)
	).resolves.toStrictEqual([[3, 'unsafe-layout']]);
	await expect(
		findChanges(
			`- foo\n\n  ${div}<div>bar</div>\n  qux\n\n${p}<p>baz</p>\n`
		)
	).resolves.toStrictEqual([
		[3, 'unsafe-layout'],
		[5, 'unsafe-layout'],
	]);
	await expect(
		findChanges(`- foo\n\n  ${div}<div>bar</div>\n- ${p}<p>baz</p>\n`)
	).resolves.toStrictEqual([]);
});

test('reports the first HTML block of a region that formatting reads differently', async () => {
	const decisions = await decideMarkdown('<div>\n\n<p>foo</p>\n\n</div>\n');
	const sentinels = createRoleSentinels(decisions, new Set());
	const [opening, p, closing] = [...sentinels.markers.values()];
	const printed = `   ${opening}<div>\n\n${p}<p>foo</p>\n\n${closing}</div>\nbar\n`;

	const findChanges = async (text: string) => {
		const located = locateRoleSentinels(text, sentinels);
		return findChangedBlocks(
			decisions,
			await parseTrial(located.text),
			located
		).map(({ problem, region }) => [region.position.line, problem.kind]);
	};

	await expect(findChanges(printed)).resolves.toStrictEqual([
		[1, 'unsafe-layout'],
	]);
	await expect(
		findChanges(printed.replace(closing!, ''))
	).resolves.toStrictEqual([[1, 'unsafe-layout']]);
});

test('defers blocks a split fragment absorbs and reports independently moved blocks', async () => {
	const input =
		'- <!-- bar --><div>foo</div>\n  - <p>nested</p>\n\n- <p>independent</p>\n';
	const decisions = await decideMarkdown(input);
	const sentinels = createRoleSentinels(decisions, new Set());
	const [outer, nested, independent] = [...sentinels.markers];
	const value =
		'<!-- bar -->\n<div onclick="md`# Heading\n\n<div>Text</div>`">foo</div>';
	outer![0].value = value;
	const printed = `- ${outer![1]}${value.replaceAll('\n', '\n  ')}\n    - ${nested![1]}<p>nested</p>\n\n${independent![1]}<p>independent</p>\n`;
	const located = locateRoleSentinels(printed, sentinels);

	const changes = findChangedBlocks(
		decisions,
		await parseTrial(located.text),
		located
	);

	expect(changes.map(({ problem }) => problem)).toStrictEqual([
		{ kind: 'unsafe-layout', position: { column: 3, line: 1, offset: 2 } },
		{ kind: 'unsafe-layout', position: { column: 3, line: 4, offset: 50 } },
	]);
});
