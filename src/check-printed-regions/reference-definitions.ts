import type { HTMLLocation } from '../read-raw-html/index.ts';
import type { AST } from '../types/index.ts';
import { PROSE_LIST_MARKER_PATTERN } from '../lay-out-html-blocks/index.ts';
import { isTaskParagraph } from '../lay-out-inline-html/index.ts';

const SPLIT_BLOCK_PATTERN = /\$\$|\[\^|\{[%{]/u;

/**
 * Checks whether GFM could read part of the paragraph as a link definition,
 * even after a checkbox. Changing a line break, destination, or title can
 * affect links elsewhere.
 */
export function couldDefineLink(
	block: AST.Node,
	{ container, index }: Pick<HTMLLocation, 'container' | 'index'>,
	source: string
): boolean {
	const { end, start } = block.position!;
	const previous = container.node.children[index - 1];

	// Prettier can separate a paragraph from a definition even when GFM reads
	// its first line as the destination or title.
	if (
		(previous?.type === 'definition' ||
			previous?.type === 'footnoteDefinition') &&
		previous.position!.end.line + 1 === start.line &&
		(previous.children?.length === 0 ||
			/["'(]/.test(source[start.offset!]!))
	) {
		return true;
	}

	const raw = source.slice(start.offset, end.offset);

	// A later line of the paragraph can start another item or a definition.
	if (PROSE_LIST_MARKER_PATTERN.test(raw)) {
		return labels(raw).some((label) => isDefinition(raw, label.end));
	}

	if (!raw.startsWith('[') && !isTaskParagraph(container.node, block)) {
		return false;
	}

	const text = raw
		.replace(/^\[[ x]\][\t \v\f]+/i, '')
		.replace(/^[\t \v\f\n]+/, '');
	const label = labels(text).next().value;

	return label?.start === 0 && isDefinition(text, label.end);
}

function isDefinition(text: string, end: number): boolean {
	if (text[end] !== ':') {
		return false;
	}

	// Rule out bracketed destinations with text immediately after `>` and
	// ordinary destinations followed by a second word without a title
	// delimiter. Defer ambiguous cases to Prettier.
	const rest = text.slice(end + 1);
	return (
		!/^[\t \n]*<[^>\\\n]*>[^\t \n\v\f]/.test(rest) &&
		!/^[\t ]*[^<\t\n ][^\t\n ]*[\t ]+[^"'(\t\n\v\f ]/.test(rest)
	);
}

/**
 * Finds possible tag starts in the trial print’s reference labels. GFM can
 * recognize definitions inside math and read labels across Prettier blocks.
 */
export function findLabelTags(text: string, source: string): Set<number> {
	const tags = new Set<number>();
	const hasDefinition = [text, source].some(
		(input) =>
			input.includes(']:') &&
			labels(input).some(
				({ end, label }) => input[end] === ':' && label.includes('<')
			)
	);

	if (hasDefinition) {
		for (const { label, start } of labels(text)) {
			for (const tag of label.matchAll(/</g)) {
				tags.add(start + tag.index);
			}
		}
	}

	return tags;
}

/**
 * Yields possible reference labels and their offsets. Scans the raw text to
 * distinguish escaped brackets from label delimiters.
 */
function* labels(text: string) {
	let start = -1;

	// Matching an unclosed label all at once can exhaust the regex stack.
	for (const { 0: token, index } of text.matchAll(/\\[^]|[[\]]/g)) {
		if (token === '[') {
			start = index;
		} else if (token === ']' && start !== -1) {
			yield { end: index + 1, label: text.slice(start, index), start };
			start = -1;
		}
	}
}

/**
 * Finds lines that might continue a GFM definition across Prettier blocks.
 * Templates, footnotes, and display math can split a definition. It can
 * continue even after a block quote or list ends.
 */
export function findDefinitionContinuations(source: string): Set<number> {
	const continuations = new Set<number>();

	if (!source.includes(']:') || !SPLIT_BLOCK_PATTERN.test(source)) {
		return continuations;
	}

	let line = 1;

	// Scan each run of non-blank lines once across container boundaries.
	for (const run of source.split(/\n(?: {0,3}>)*[\t ]*\n/)) {
		const definition = labels(run).find(({ end }) =>
			isDefinition(run, end)
		);
		// The opening bracket of the definition itself can start a footnote.
		const split =
			definition &&
			SPLIT_BLOCK_PATTERN.test(run.slice(definition.start + 1));

		for (const { index } of run.matchAll(/\n/g)) {
			line++;

			if (split && index > definition.start) {
				continuations.add(line);
			}
		}

		line += 2;
	}

	return continuations;
}
