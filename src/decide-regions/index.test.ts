import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import type { RegionDecisions } from './index.ts';
import * as pluginHTML from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import decideRegions, {
	hasUnprotectedRegion,
	isRejected,
	listContainerAncestors,
	listNotices,
	listRegions,
	listRejectedNodes,
} from './index.ts';

async function parseMarkdown(markdown: string): Promise<AST.RootNode> {
	return (await pluginMarkdown.parsers.markdown.parse(markdown, {
		originalText: markdown,
	} as unknown as ParserOptions)) as AST.RootNode;
}

function nestOpenElements(depth: number): string {
	return Array.from({ length: depth }, (_, index) => {
		const prefix = '> '.repeat(index);

		return `${prefix}<div>\n${prefix}\n`;
	}).join('');
}

// Each input nests HTML the given number of levels deep.
const NESTING_CASES = [
	{
		nest: (depth: number) => `${'> '.repeat(depth)}<b>foo</b>\n`,
		nesting: 'block quotes',
	},
	{
		nest: (depth: number) => `${'- '.repeat(depth)}<b>foo</b>\n`,
		nesting: 'lists',
	},
	{
		nest: (depth: number) =>
			`${'*foo '.repeat(depth)}<b>bar</b>${'*'.repeat(depth)}\n`,
		nesting: 'emphasis',
	},
	{ nest: nestOpenElements, nesting: 'raw elements in block quotes' },
];

// Nest each region in its predecessor and use its depth as its offset.
function nestRegions(depth: number): Regions.Region[] {
	const regions = Array.from(
		{ length: depth },
		(_, index) =>
			({
				fragments: [
					{
						node: {
							position: { start: { offset: index } },
							type: 'html',
							value: '<div>',
						},
						tokens: [],
					},
				],
				isProtected: false,
				position: { offset: index },
				regions: [],
			}) as unknown as Regions.Region
	);

	for (const [index, region] of regions.entries()) {
		region.regions = regions.slice(index + 1, index + 2);
	}

	return regions;
}

async function decideMarkdown(
	markdown: string
): Promise<Awaited<ReturnType<typeof decideRegions>>> {
	return decideRegions(await parseMarkdown(markdown), {
		originalText: markdown,
	} as unknown as ParserOptions);
}

test('lists the HTML of rejected regions, including nested regions', async () => {
	const decisions = await decideMarkdown(
		'<details><span>\n\nfoo <b>bar</b>\n\n</details>\n\n<p>baz</p>\n'
	);
	const [outer, nested] = listRegions(decisions);

	expect(isRejected(decisions, outer!)).toBe(true);
	expect(isRejected(decisions, nested!)).toBe(true);
	expect(
		[...listRejectedNodes(decisions)].map(
			(node) => (node as AST.HTMLNode).value
		)
	).toStrictEqual(['<details><span>', '<b>', '</b>', '</details>']);
	expect(listNotices(decisions).map(({ region }) => region)).toStrictEqual([
		outer,
	]);
});

test('gives no notices for rejected regions that ignore directives protect', async () => {
	const decisions = await decideMarkdown(
		'<!-- prettier-ignore -->\n<div></span></div>\n'
	);

	expect(decisions.problems.size).toBe(1);
	expect(listNotices(decisions)).toStrictEqual([]);
});

test('lists visible rejections in document order', async () => {
	const decisions = await decideMarkdown(
		'<details>\n\nIn <directory>, run it.\n\n</details>\n\n<div></em></div>\n'
	);

	expect(
		listNotices(decisions).map(({ region }) => region.position.line)
	).toStrictEqual([3, 7]);
});

test('reports where an extension starts when it reaches HTML past an ignore comment', async () => {
	const decisions = await decideMarkdown(
		'<div><!-- prettier-ignore -->\n\nfoo with <pre>\n\n</div>\n\n<b>bar</b>\n'
	);

	expect(listNotices(decisions).map(({ problem }) => problem)).toStrictEqual([
		{ kind: 'input', position: { column: 1, line: 1, offset: 0 } },
	]);
});

test('gives no notices when ignore comments silence every region an extension covers', async () => {
	const decisions = await decideMarkdown(
		'<div><!-- prettier-ignore -->\n\n<p><!-- prettier-ignore -->foo</p>\n'
	);

	expect(listNotices(decisions)).toStrictEqual([]);
});

test('parses no HTML twice when no correction applies', async () => {
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});

	await decideMarkdown('<div>\n\n<div>\n\nfoo\n\n</div>\n\n</div>\n');
	const parsedHTML = parse.mock.calls.map(([text]) => text);

	expect(parsedHTML).not.toStrictEqual([]);
	expect(parsedHTML).toStrictEqual([...new Set(parsedHTML)]);
});

test('lists regions nested 10,000 deep in document order', () => {
	const regions = nestRegions(10_000);
	const decisions = {
		documentRegions: { regions: regions.slice(0, 1) },
		problems: new Map(),
	} as unknown as RegionDecisions;

	expect(
		listRegions(decisions).map(({ position }) => position.offset)
	).toStrictEqual(regions.map(({ position }) => position.offset));
});

test('lists the HTML of rejected regions nested 10,000 deep', () => {
	const regions = nestRegions(10_000);
	const decisions = {
		documentRegions: { regions: regions.slice(0, 1) },
		problems: new Map([
			[regions[0], { kind: 'input', position: regions[0]!.position }],
		]),
	} as unknown as RegionDecisions;

	expect(
		[...listRejectedNodes(decisions)].map(
			(node) => node.position!.start.offset
		)
	).toStrictEqual(regions.map(({ position }) => position.offset));
});

test('lists the HTML of a rejected region with 200,000 fragments', () => {
	const fragments = Array.from({ length: 200_000 }, (_, index) => ({
		node: { position: { start: { offset: index } } },
	}));
	const region = {
		fragments,
		position: { offset: 0 },
		regions: [],
	} as unknown as Regions.Region;
	const decisions = {
		documentRegions: { regions: [region] },
		problems: new Map([
			[region, { kind: 'open-elements', position: region.position }],
		]),
	} as unknown as RegionDecisions;

	expect([...listRejectedNodes(decisions)]).toStrictEqual(
		fragments.map(({ node }) => node)
	);
});

test('lists the notice of a rejected region nested 10,000 deep', () => {
	const regions = nestRegions(10_000);
	const region = regions.at(-1)!;
	const decisions = {
		documentRegions: { regions: regions.slice(0, 1) },
		problems: new Map([
			[region, { kind: 'input', position: region.position }],
		]),
	} as unknown as RegionDecisions;

	expect(listNotices(decisions).map((notice) => notice.region)).toStrictEqual(
		[region]
	);
});

test('names the raw elements open around a Markdown container', async () => {
	const root = await parseMarkdown('<div>\n\n> <p>foo</p>\n\n</div>\n');
	const decisions = await decideRegions(root, {
		originalText: '<div>\n\n> <p>foo</p>\n\n</div>\n',
	} as unknown as ParserOptions);

	expect(listContainerAncestors(decisions, root.children[1]!)).toStrictEqual([
		'div',
	]);
	expect(listContainerAncestors(decisions, root)).toStrictEqual([]);
});

test.each(NESTING_CASES)(
	'reads regions with a fixed stack depth however deeply $nesting nest',
	async ({ nest }) => {
		// V8 limits how many frames a stack trace lists, and a custom format
		// can read each frame’s call site.
		const v8Error = Error as ErrorConstructor & {
			stackTraceLimit: number;
			prepareStackTrace?: (
				error: Error,
				callSites: Array<{ isAsync: () => boolean }>
			) => unknown;
		};
		const { stackTraceLimit } = v8Error;
		v8Error.stackTraceLimit = Number.POSITIVE_INFINITY;
		onTestFinished(() => {
			v8Error.stackTraceLimit = stackTraceLimit;
		});

		const countFrames = async (markdown: string): Promise<number> => {
			const root = await parseMarkdown(markdown);
			const nodes: AST.Node[] = [root];
			let frameCount = 0;

			// A function resumes on a fresh stack after an `await`, so V8 lists
			// the functions awaiting it only as asynchronous call sites.
			const recordFrames = (): void => {
				const { prepareStackTrace } = v8Error;
				v8Error.prepareStackTrace = (_, callSites) =>
					callSites.filter((callSite) => !callSite.isAsync()).length;

				try {
					frameCount = Math.max(
						frameCount,
						new Error('foo').stack as unknown as number
					);
				} finally {
					v8Error.prepareStackTrace = prepareStackTrace;
				}
			};

			// Count the frames on the stack at each read of a node’s children.
			for (const node of nodes) {
				const { children } = node;

				if (!children) {
					continue;
				}

				nodes.push(...children);
				Object.defineProperty(node, 'children', {
					get() {
						recordFrames();

						return children;
					},
				});
			}

			await hasUnprotectedRegion(root, markdown);

			return frameCount;
		};

		const frameCount = await countFrames(nest(110));

		await expect(countFrames(nest(210))).resolves.toBe(frameCount);
	}
);

test('parses the same HTML however many containers raw elements enclose', async () => {
	const parse = vi.spyOn(pluginHTML.parsers.html, 'parse');
	onTestFinished(() => {
		parse.mockRestore();
	});

	const listParsedHTML = async (markdown: string): Promise<unknown[]> => {
		parse.mockClear();
		await hasUnprotectedRegion(await parseMarkdown(markdown), markdown);

		return parse.mock.calls.map(([text]) => text);
	};

	const parsedHTML = await listParsedHTML(nestOpenElements(110));

	expect(parsedHTML).not.toStrictEqual([]);
	await expect(listParsedHTML(nestOpenElements(210))).resolves.toStrictEqual(
		parsedHTML
	);
});

test('finds HTML in a container between silenced regions that an extension joins', async () => {
	const input =
		'<div><!-- prettier-ignore -->\n\n> <b>foo</b>\n\n<section><!-- prettier-ignore -->\n\nbar <pre>\n\n</section>\n';

	await expect(
		hasUnprotectedRegion(await parseMarkdown(input), input)
	).resolves.toBe(true);
});

test('skips a container within a silenced region that an extension joins', async () => {
	const input =
		'<div><!-- prettier-ignore -->\n\nfoo <pre>\n\n> <b>bar</b>\n\n</div>\n';

	await expect(
		hasUnprotectedRegion(await parseMarkdown(input), input)
	).resolves.toBe(false);
});
