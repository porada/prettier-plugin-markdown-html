import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import type { SkeletonFormatter } from './format-skeleton.ts';
import findTagEnd from '../find-tag-end/index.ts';
import formatHTML from '../format-html/index.ts';
import {
	endsInContinuingBlock,
	findBlockStartLines,
	findNonBlockLine,
	isHTMLBlockSequence,
	needsCompleteTagLine,
	readTakenInHTML,
} from '../markdown-html-blocks/index.ts';
import { IGNORE_COMMENT_PATTERN } from '../markdown-ignore/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';
import { readHTMLBlockText } from '../slice-markdown-source/index.ts';
import createSkeletonFormatter, {
	findSplitPreservedElement,
	getBlockSource,
	isFragment,
	isHTMLIgnoreDirective,
	isHTMLNode,
	listComments,
} from './format-skeleton.ts';

// Prettier can print omitted closing tags together on a line of their own
const CLOSING_TAGS_LINE_PATTERN =
	/^[\t ]*(?:<\/[a-z][^\s/<>]*[\t ]*>[\t ]*)+$/i;

const TAKEN_IN_CONSEQUENCES: Record<TakenInContent, string> = {
	'html': 'end partway through an HTML block that follows',
	'ignore-comment':
		'include the Prettier ignore comment that follows. Add a blank line before the comment. Keep any `>` quote markers on that line',
	'markdown': 'include the Markdown that follows',
};

// Content after a fragment that a block left open would change
type TakenInContent = 'html' | 'ignore-comment' | 'markdown';

/**
 * Formats the HTML blocks of one Markdown container together, so each
 * fragment’s layout reflects the raw HTML elements it shares with the others.
 * Returns the container’s children.
 */
export default async function layOutHTMLBlocks(
	scope: AST.BlockScope,
	options: ParserOptions
): Promise<AST.Node[]> {
	const formatSkeleton = createSkeletonFormatter(scope);
	const formattingOptions = getScopeOptions(scope, options);
	const fragments = scope.children.filter((child) =>
		isFragment(scope, child)
	);

	const formatted = await layOutScope(
		scope,
		formatSkeleton,
		formattingOptions
	);
	const children = [...scope.children];
	const values = new Map<AST.HTMLNode, string>();

	for (const node of fragments) {
		if (scope.ignoredNodes.has(node)) {
			continue;
		}

		values.set(
			node,
			await finishFragment(node, formatted.get(node)!, formattingOptions)
		);
	}

	const finalValues = new Map<AST.HTMLNode, string>();

	for (const [node, aligned] of values) {
		const value = finishLayout(scope, node, aligned, values);

		checkHTMLBlocks(
			node,
			value,
			scope.endsOpenBlocks && scope.children.at(-1) === node
		);
		finalValues.set(node, value);
	}

	for (const [node, value] of finalValues) {
		node.value = value;
		scope.formattedNodes.add(node);
	}

	if (needsNextPassCheck(scope, children, finalValues)) {
		await checkNextPass(scope, children, formatSkeleton, formattingOptions);
	}

	return children;
}

/**
 * Formats a scope’s skeleton. Fragments whose first tag would share a line with
 * content use Prettier’s expanded layout.
 */
async function layOutScope(
	scope: AST.BlockScope,
	formatSkeleton: SkeletonFormatter,
	options: ParserOptions
): Promise<ReadonlyMap<AST.HTMLNode, string>> {
	const brokenFragments = new Set<AST.HTMLNode>();
	const formatted = await formatSkeleton(scope, brokenFragments, options);

	for (const node of scope.children) {
		if (
			isFragment(scope, node) &&
			needsExpandedLayout(scope, node, formatted.get(node)!)
		) {
			brokenFragments.add(node);
		}
	}

	return brokenFragments.size > 0
		? formatSkeleton(scope, brokenFragments, options)
		: formatted;
}

/**
 * Ends the HTML block that a fragment’s value leaves open where it would take
 * in the content after it.
 */
function finishLayout(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	aligned: string,
	values: ReadonlyMap<AST.HTMLNode, string>
): string {
	const takenIn = findTakenInContent(scope, node, values);

	return takenIn ? endBlockOnLastLine(node, aligned, takenIn) : aligned;
}

/**
 * Narrows the formatting width by the Markdown container prefixes that precede
 * each line of the scope.
 */
export function getScopeOptions(
	scope: Pick<AST.BlockScope, 'prefixWidth'>,
	options: ParserOptions
): ParserOptions {
	const { htmlFragmentPrintWidth, printWidth } = options;
	const width =
		typeof htmlFragmentPrintWidth === 'number'
			? htmlFragmentPrintWidth
			: printWidth;

	return {
		...options,
		htmlFragmentPrintWidth: undefined,
		printWidth: Math.max(width - scope.prefixWidth, 0),
	};
}

/**
 * Checks whether a fragment needs Prettier’s expanded layout because its first
 * tag shares a line with content, which would turn the block into a paragraph.
 */
function needsExpandedLayout(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	value: string
): boolean {
	if (scope.ignoredNodes.has(node) || !needsCompleteTagLine(value)) {
		return false;
	}

	const tagEnd = findTagEnd(value, 0);
	const lineEnd = value.indexOf('\n', tagEnd);

	return (
		tagEnd !== undefined &&
		/\S/.test(value.slice(tagEnd, lineEnd === -1 ? undefined : lineEnd))
	);
}

/**
 * Checks whether the next node starts no later than the line after this node
 * ends, so no blank line separates them.
 */
function isAdjacent(node: AST.Node, next: AST.Node): boolean {
	const end = node.position?.end.line;
	const start = next.position?.start.line;

	return end !== undefined && start !== undefined && start <= end + 1;
}

/**
 * Identifies content that would change meaning if the formatted fragment’s HTML
 * block absorbed it. Distinguishes Markdown, ignore comments, and HTML split
 * across blocks. Returns `undefined` when their reading is preserved.
 */
function findTakenInContent(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	values: ReadonlyMap<AST.HTMLNode, string>
): TakenInContent | undefined {
	// If the source block already continues, it can’t absorb a new sibling here
	if (
		!endsInContinuingBlock(values.get(node)!) ||
		endsInContinuingBlock(readHTMLBlockText(node))
	) {
		return undefined;
	}

	return findTakenInSiblings(scope, node, values);
}

/**
 * Identifies the kind of content an open HTML block would absorb incorrectly.
 */
function findTakenInSiblings(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	values: ReadonlyMap<AST.HTMLNode, string>
): TakenInContent | undefined {
	let previous = node;

	for (const next of scope.children.slice(scope.children.indexOf(node) + 1)) {
		if (!isPrintedOnNextLine(scope, previous, next)) {
			return undefined;
		}

		if (!isFragment(scope, next)) {
			return 'markdown';
		}

		if (IGNORE_COMMENT_PATTERN.test(next.value)) {
			return 'ignore-comment';
		}

		const reading = readTakenInHTML(
			/* v8 ignore next -- @preserve */
			values.get(next) ?? readHTMLBlockText(next)
		);

		if (reading !== 'continues') {
			return reading === 'splits' ? 'html' : undefined;
		}

		previous = next;
	}

	return undefined;
}

/**
 * Adjusts a fragment’s formatted value so it keeps reading as HTML blocks.
 */
async function finishFragment(
	node: AST.HTMLNode,
	formatted: string,
	options: ParserOptions
): Promise<string> {
	const joined = await joinFirstTag(formatted, options);
	const aligned = alignBlockStarts(rejoinBrackets(joined));
	// A later closing-tag join can hide a split by changing preserved content
	const splitElement = findSplitPreservedElement(aligned);

	// Let the block check report fragments that still contain ordinary Markdown
	if (splitElement !== undefined && findNonBlockLine(aligned) === undefined) {
		reportUnsafeLayout({
			position: node.position?.start,
			reason: `After formatting, the \`<${splitElement}>\` element would extend beyond its HTML block.`,
		});
	}

	return aligned;
}

/**
 * Checks whether formatting moved HTML that an HTML ignore directive protects
 * to the start of another HTML block, separating it from the directive.
 */
function hasSeparatedDirective(value: string): boolean {
	const lines = value.split('\n');
	const comments = listComments(value);

	return findBlockStartLines(value).some((start) => {
		const end = lines.slice(0, start).join('\n').trimEnd().length;
		const comment = comments.find((token) => token.end === end);

		return (
			comment !== undefined &&
			isHTMLIgnoreDirective(value.slice(comment.start, comment.end))
		);
	});
}

/**
 * Checks whether formatting a scope’s HTML blocks could cause the next pass to
 * split a block or combine it with an adjacent HTML block.
 */
function needsNextPassCheck(
	scope: AST.BlockScope,
	children: ReadonlyArray<AST.Node>,
	finalValues: ReadonlyMap<AST.HTMLNode, string>
): boolean {
	for (const [index, child] of children.entries()) {
		if (!isHTMLNode(child)) {
			continue;
		}

		const value = finalValues.get(child);

		if (value === undefined) {
			continue;
		}

		const next = children[index + 1];

		if (
			findBlockStartLines(value).length > 1 ||
			(isHTMLNode(next) &&
				endsInContinuingBlock(value) &&
				isNextHTMLOnNextLine(scope, child, next))
		) {
			return true;
		}
	}

	return false;
}

/**
 * Checks whether Prettier prints an HTML node on the line right after another
 * HTML node, without a blank line between them.
 */
function isNextHTMLOnNextLine(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	next: AST.HTMLNode
): boolean {
	return scope.isPrintedTight || isAdjacent(node, next);
}

/**
 * Checks whether an HTML block stays open after absorbing the next sibling.
 */
function continuesAfterAbsorbing(next: string): boolean {
	const lines = next.split('\n');
	const blankLine = lines.findIndex((line) => /^[\t ]*$/.test(line));

	return (
		blankLine === -1 ||
		endsInContinuingBlock(lines.slice(blankLine + 1).join('\n'))
	);
}

/**
 * Splits printed HTML block text into the HTML blocks that the next pass
 * parses, preserving any blank-line separator between consecutive blocks.
 */
function splitHTMLBlocks(
	text: string
): Array<{ separator: string; value: string }> {
	const starts = findBlockStartLines(text);

	if (starts.length <= 1) {
		return [{ separator: '', value: text }];
	}

	const lines = text.split('\n');
	const blockStarts = [0, ...starts.slice(1)];

	return blockStarts.map((start, index) => {
		const nextStart = blockStarts[index + 1] ?? lines.length;
		let end = nextStart;

		if (index + 1 < blockStarts.length) {
			while (end > start && /^[\t ]*$/.test(lines[end - 1]!)) {
				end -= 1;
			}
		}

		return {
			separator:
				index + 1 < blockStarts.length
					? ['', ...lines.slice(end, nextStart), ''].join('\n')
					: '',
			value: lines.slice(start, end).join('\n'),
		};
	});
}

/**
 * Rejects layouts that would change when Markdown splits or joins the printed
 * HTML blocks on the next pass.
 */
async function checkNextPass(
	scope: AST.BlockScope,
	children: ReadonlyArray<AST.Node>,
	formatSkeleton: SkeletonFormatter,
	options: ParserOptions
): Promise<void> {
	const runs: Array<{
		blocks: Array<{ node: AST.HTMLNode; separator: string }>;
		joined: string;
		nodes: AST.HTMLNode[];
	}> = [];
	const nextChildren: AST.Node[] = [];
	const blockFragments = new Set<AST.Node>(scope.blockFragments);

	for (let index = 0; index < children.length; index += 1) {
		const child = children[index]!;

		// Ignored fragments already keep their source, and the next pass
		// formats other nodes outside the skeleton
		if (!isHTMLNode(child) || !scope.formattedNodes.has(child)) {
			nextChildren.push(child);
			continue;
		}

		const firstText = getBlockSource(child);
		const runNodes: AST.HTMLNode[] = [child];
		const runTexts = [firstText];
		let isContinuing = endsInContinuingBlock(firstText);

		while (isContinuing && index + 1 < children.length) {
			const next = children[index + 1]!;

			if (
				!isHTMLNode(next) ||
				!isNextHTMLOnNextLine(scope, runNodes.at(-1)!, next)
			) {
				break;
			}

			const nextText = getBlockSource(next);

			runNodes.push(next);
			runTexts.push(nextText);
			isContinuing = continuesAfterAbsorbing(nextText);
			index += 1;
		}

		const joined = runTexts.join('\n');
		const firstPosition = runNodes[0]!.position;
		const lastPosition = runNodes.at(-1)!.position;
		const runPosition =
			firstPosition && lastPosition
				? { end: lastPosition.end, start: firstPosition.start }
				: /* v8 ignore next -- @preserve */ firstPosition;
		const runBlocks = splitHTMLBlocks(joined).map(
			({ separator, value }) => ({
				node: {
					position: runPosition,
					type: 'html',
					value,
				} satisfies AST.HTMLNode,
				separator,
			})
		);

		for (const { node: block } of runBlocks) {
			blockFragments.add(block);
			nextChildren.push(block);
		}

		runs.push({ blocks: runBlocks, joined, nodes: runNodes });
	}

	const next: AST.BlockScope = {
		...scope,
		blockFragments,
		children: nextChildren,
		formattedNodes: new WeakSet(),
	};
	const formatted = await layOutScope(next, formatSkeleton, options);
	const values = new Map<AST.HTMLNode, string>();

	for (const { blocks } of runs) {
		for (const { node: block } of blocks) {
			values.set(
				block,
				await finishFragment(block, formatted.get(block)!, options)
			);
		}
	}

	const changedRun = runs.find(
		({ blocks, joined }) =>
			blocks
				.map(
					({ node: block, separator }) =>
						`${finishLayout(next, block, values.get(block)!, values)}${separator}`
				)
				.join('') !== joined
	);

	if (changedRun !== undefined) {
		const culprit = changedRun.nodes[0]!;
		let reason =
			'After formatting, this HTML block would split into separate HTML blocks, so formatting the result again would change it.';

		if (hasSeparatedDirective(culprit.value)) {
			reason =
				'After formatting, the HTML that an ignore directive in this HTML block protects would start an HTML block of its own, so formatting the result again would change it.';
			/* v8 ignore start -- @preserve */
		} else if (changedRun.nodes.length > 1) {
			/* v8 ignore stop -- @preserve */
			reason =
				'After formatting, this HTML block would combine with the HTML block after it, so formatting the result again would change it.';
		}

		reportUnsafeLayout({
			position: culprit.position?.start,
			reason,
		});
	}
}

/**
 * Checks whether Prettier’s Markdown printer always puts a sibling on the line
 * right after an HTML node: in an item it prints tight, or as an HTML block on
 * the next line. The role check finds other Markdown printed there.
 */
function isPrintedOnNextLine(
	scope: AST.BlockScope,
	node: AST.HTMLNode,
	next: AST.Node
): boolean {
	return (
		scope.isPrintedTight || (next.type === 'html' && isAdjacent(node, next))
	);
}

/**
 * Joins trailing lines of closing tags so an open HTML block ends before the
 * following Markdown. Other lines can contain text, code, or attribute values
 * that must keep their line breaks.
 */
function endBlockOnLastLine(
	node: AST.HTMLNode,
	value: string,
	takenIn: TakenInContent
): string {
	const lines = value.split('\n');
	const start = findBlockStartLines(value).at(-1)!;
	const previousLine = lines[start - 1];

	// After a blank line, the joined line would still start a block
	if (
		previousLine === undefined ||
		/^[\t ]*$/.test(previousLine) ||
		!lines
			.slice(start)
			.every((line) => CLOSING_TAGS_LINE_PATTERN.test(line))
	) {
		reportUnsafeLayout({
			position: node.position?.start,
			reason: `After formatting, this HTML block would remain open in GitHub Flavored Markdown and ${TAKEN_IN_CONSEQUENCES[takenIn]}.`,
		});
	}

	return [
		...lines.slice(0, start - 1),
		[previousLine, ...lines.slice(start).map((line) => line.trim())].join(
			' '
		),
	].join('\n');
}

/**
 * Moves the later lines that start HTML blocks within a fragment to the content
 * edge, as for the first line of a fragment. A comment or similar token can end
 * its block on its first line, so the next line starts another block.
 */
function alignBlockStarts(value: string): string {
	const lines = value.split('\n');
	let index = findNonBlockLine(value);

	// Four columns of indentation would make this line a code block
	while (index !== undefined && index > 0) {
		const line = lines[index]!.trimStart();

		if (line === lines[index]) {
			break;
		}

		lines[index] = line;
		index = findNonBlockLine(lines.join('\n'));
	}

	for (const start of findBlockStartLines(lines.join('\n'))) {
		if (start > 0) {
			lines[start] = lines[start]!.trimStart();
		}
	}

	return lines.join('\n');
}

/**
 * Rejoins brackets that Prettier puts on lines of their own to the ends of
 * their tags where the HTML would otherwise stop reading as HTML blocks. A lone
 * `>` after a comment that ends its block can start a block quote.
 */
function rejoinBrackets(value: string): string {
	const lines = value.split('\n');
	let index = findNonBlockLine(value);

	while (index !== undefined && index > 0) {
		const bracket = /^[\t ]*(\/?>)$/.exec(lines[index]!)?.[1];

		if (!bracket) {
			break;
		}

		lines.splice(
			index - 1,
			2,
			lines[index - 1] +
				(bracket === '/>'
					? /* v8 ignore next -- @preserve */ ' />'
					: '>')
		);
		index = findNonBlockLine(lines.join('\n'));
	}

	return lines.join('\n');
}

/**
 * Keeps the first tag of a block on one physical line when GFM recognizes the
 * block only by a complete tag on its first line.
 */
async function joinFirstTag(
	value: string,
	options: ParserOptions
): Promise<string> {
	if (!needsCompleteTagLine(value)) {
		return value;
	}

	const tagEnd = findTagEnd(value, 0);
	const firstLineEnd = value.indexOf('\n');

	if (tagEnd === undefined || firstLineEnd === -1 || tagEnd <= firstLineEnd) {
		return value;
	}

	let joined = joinTagLines(value.slice(0, tagEnd));

	// Prettier can break a formatted attribute value, such as a style, across
	// lines. It prints that value on one line when the tag fits. A line break
	// that remains belongs to the value, and the block check rejects the tag
	if (joined.includes('\n')) {
		const formatted = await formatHTML(value.slice(0, tagEnd), {
			...options,
			printWidth: Number.MAX_SAFE_INTEGER,
		});

		joined = joinTagLines(formatted.slice(0, findTagEnd(formatted, 0)));
	}

	return joined.replace(/ (?=>$)/, '') + value.slice(tagEnd);
}

/**
 * Collapses runs of whitespace outside quoted attribute values to one space.
 */
function joinTagLines(tag: string): string {
	let joined = '';
	let quote: string | undefined;

	for (const character of tag) {
		if (quote) {
			joined += character;
			quote = character === quote ? undefined : quote;
		} else if (/\s/.test(character)) {
			joined += joined.endsWith(' ') ? '' : ' ';
		} else {
			joined += character;
			quote =
				character === '"' || character === "'" ? character : undefined;
		}
	}

	return joined;
}

/**
 * Reports an error unless the source and formatted HTML both form blocks in
 * GitHub Flavored Markdown. An open block must keep its end condition unless
 * its container ends it.
 */
function checkHTMLBlocks(
	node: AST.HTMLNode,
	value: string,
	canStayOpen: boolean
): void {
	const source = readHTMLBlockText(node);

	// Prettier’s parser reads some HTML as a block that GitHub Flavored
	// Markdown reads as paragraph text
	if (!isHTMLBlockSequence(source, source)) {
		reportUnsafeLayout({
			position: node.position?.start,
			reason: 'GitHub Flavored Markdown reads this HTML as paragraph text. To start a block, put the first tag on its own line, separated from any preceding paragraph by a blank line.',
		});
	}

	// At the end of the document or block quote, an open HTML block has no more
	// Markdown to absorb. In a list item it can still change how the item reads
	const isOnlyLeftOpen = isHTMLBlockSequence(value, value);

	if (
		!isHTMLBlockSequence(value, source) &&
		/* v8 ignore start -- @preserve */
		!(isOnlyLeftOpen && canStayOpen)
		/* v8 ignore stop -- @preserve */
	) {
		reportUnsafeLayout({
			position: node.position?.start,
			// A block still forms, but its end condition has changed
			reason: isOnlyLeftOpen
				? /* v8 ignore next -- @preserve */ 'After formatting, this HTML block would remain open in GitHub Flavored Markdown and include the Markdown that follows.'
				: 'After formatting, GitHub Flavored Markdown would no longer recognize this as an HTML block, and some of its content would be interpreted as Markdown.',
		});
	}
}
