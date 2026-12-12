import type { AST } from '../types/index.d.ts';

// Record where indentation ends. A list item or block quote can use only some
// of the columns occupied by a tab.
type Indent = { column: number; index: number };
type Prefix =
	| 'quote'
	| { column: number; indent: Indent; lineStart: number; width: number };

const LIST_MARKER_PATTERN = /^(?:[*+-]|\d{1,9}[).])/;

const TAB_STOP = 4;

// The text recorded for each HTML block uses spaces for indentation tabs at its
// containers’ content edge. A copied node falls back to its own value.
const htmlBlockTexts = new WeakMap<AST.Node, string>();

/**
 * Records an HTML block’s text when both source offsets are present. To strip
 * container prefixes, pass block quotes and list items outermost first.
 */
export function recordHTMLBlockText(
	source: string,
	node: AST.Node,
	containers: ReadonlyArray<AST.Node>
): void {
	const lines = readLinesFromContentEdge(source, node, containers);

	if (lines) {
		htmlBlockTexts.set(node, lines.map(({ text }) => text).join('\n'));
	}
}

/**
 * Reads HTML block text at its original columns so the block-start check sees
 * the correct tab width after container prefixes. Falls back to the node’s
 * value when no source was recorded.
 */
export function readHTMLBlockText(node: AST.HTMLNode): string {
	return htmlBlockTexts.get(node) ?? node.value;
}

/**
 * Reads a node’s lines from the enclosing containers’ content edge. Expands
 * indentation tabs at their original columns and keeps lazy continuation lines
 * as written. Returns `undefined` if the node lacks either source offset.
 */
export function readLinesFromContentEdge(
	source: string,
	node: AST.Node,
	containers: ReadonlyArray<AST.Node>
): Array<{ hasPrefixes: boolean; text: string }> | undefined {
	const start = node.position?.start.offset;
	const end = node.position?.end.offset;

	if (start === undefined || end === undefined) {
		return undefined;
	}

	// Measure each list item once, relative to the prefixes outside it.
	const prefixes: Prefix[] = [];

	for (const container of containers) {
		if (container.type === 'blockquote') {
			prefixes.push('quote');
			continue;
		}

		const marker = container.position?.start.offset ?? 0;
		const lineStart = source.lastIndexOf('\n', marker - 1) + 1;
		const line = source.slice(lineStart, end).split('\n', 1)[0]!;
		const outer = readPrefixes(line, lineStart, prefixes);
		const { column, indent } = readListMarker(line, marker - lineStart);
		prefixes.push({
			column,
			indent,
			lineStart,
			width: column - outer.column,
		});
	}

	let lineStart = source.lastIndexOf('\n', start - 1) + 1;
	return source
		.slice(lineStart, end)
		.split('\n')
		.map((line) => {
			const { column, hasPrefixes, indent } = readPrefixes(
				line,
				lineStart,
				prefixes
			);
			lineStart += line.length + 1;
			return {
				hasPrefixes,
				text: hasPrefixes
					? ' '.repeat(Math.max(0, indent.column - column)) +
						line.slice(indent.index)
					: line,
			};
		});
}

/**
 * Tracks prefix widths separately from indentation. A single tab can supply
 * columns to several prefixes.
 */
function readPrefixes(
	line: string,
	lineStart: number,
	prefixes: ReadonlyArray<Prefix>
) {
	let column = 0;
	let indent = readIndent(line, 0, 0);

	for (const prefix of prefixes) {
		if (prefix === 'quote') {
			if (line[indent.index] !== '>' || indent.column - column > 3) {
				return { column, indent, hasPrefixes: false };
			}

			column = indent.column + 1;
			indent = readIndent(line, indent.index + 1, column);
			column = Math.min(column + 1, indent.column);
		} else if (prefix.lineStart === lineStart) {
			({ column, indent } = prefix);
		} else {
			if (indent.column - column < prefix.width) {
				return { column, indent, hasPrefixes: false };
			}

			column += prefix.width;
		}
	}
	return { column, indent, hasPrefixes: true };
}

/**
 * A list marker takes one column of padding on an otherwise blank line or
 * before indented code. Otherwise it takes the whole following indent.
 */
function readListMarker(line: string, start: number) {
	const marker = LIST_MARKER_PATTERN.exec(line.slice(start))?.[0] ?? '';
	const index = start + marker.length;
	let column = 0;

	for (const character of line.slice(0, index)) {
		column = advance(character, column);
	}

	const indent = readIndent(line, index, column);
	return {
		indent,
		column:
			indent.index === line.length || indent.column - column > 4
				? column + 1
				: indent.column,
	};
}

/**
 * Measures spaces and tabs starting at the given source column.
 */
function readIndent(line: string, start: number, startColumn: number): Indent {
	let index = start;
	let column = startColumn;

	while (line[index] === ' ' || line[index] === '\t') {
		column = advance(line[index]!, column);
		index++;
	}
	return { column, index };
}

/**
 * Advances to the next tab stop for a tab and one column otherwise.
 */
function advance(character: string, column: number): number {
	return character === '\t'
		? column + TAB_STOP - (column % TAB_STOP)
		: column + 1;
}
