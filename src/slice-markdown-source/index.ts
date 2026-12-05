import type { AST } from '../types/index.d.ts';

type LineCursor = {
	column: number;
	index: number;
	// Columns that a partly read tab before `index` still covers
	pending: number;
};

type ListItemIndentations = Map<AST.Node, number>;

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

	// A list item has the same enclosing containers throughout this read. Reuse
	// its indentation across lines and when measuring nested items.
	const indentations: ListItemIndentations = new Map();
	let lineStart = source.lastIndexOf('\n', start - 1) + 1;

	return source
		.slice(lineStart, end)
		.split('\n')
		.map((line) => {
			const cursor = readPrefixes(
				source,
				lineStart,
				line,
				containers,
				indentations
			);
			lineStart += line.length + 1;

			if (!cursor.isComplete) {
				return { hasPrefixes: false, text: line };
			}

			let column = cursor.column + cursor.pending;

			while (line[cursor.index] === ' ' || line[cursor.index] === '\t') {
				column = advance(line[cursor.index]!, column);
				cursor.index += 1;
			}

			return {
				hasPrefixes: true,
				text:
					' '.repeat(column - cursor.column) +
					line.slice(cursor.index),
			};
		});
}

/**
 * Reads the container prefixes present at the start of a line. An incomplete
 * prefix marks a lazy continuation and leaves the remaining indentation intact.
 */
function readPrefixes(
	source: string,
	lineStart: number,
	line: string,
	containers: ReadonlyArray<AST.Node>,
	indentations: ListItemIndentations
): LineCursor & { isComplete: boolean } {
	const cursor: LineCursor = { column: 0, index: 0, pending: 0 };
	let isComplete = true;

	for (const [index, container] of containers.entries()) {
		/* v8 ignore next -- @preserve */
		const start = container.position?.start.offset ?? 0;

		if (container.type === 'blockquote') {
			if (!readQuoteMarker(line, cursor)) {
				isComplete = false;
				break;
			}
		} else if (start >= lineStart && start <= lineStart + line.length) {
			cursor.column = measureColumns(line.slice(0, start - lineStart));
			cursor.index = start - lineStart;
			cursor.pending = 0;
			readListMarker(line, cursor);
		} else {
			const indentation = getListItemIndentation(
				source,
				container,
				containers.slice(0, index),
				indentations
			);
			const carried = { ...cursor };

			skipColumns(line, cursor, indentation);

			// A partial indent belongs to the lazy continuation line. Leave the
			// cursor after the last complete prefix.
			if (cursor.column - carried.column !== indentation) {
				Object.assign(cursor, carried);
				isComplete = false;
				break;
			}
		}
	}

	return { ...cursor, isComplete };
}

/**
 * Measures a list item’s continuation indent after outer container prefixes.
 */
function getListItemIndentation(
	source: string,
	item: AST.Node,
	containers: ReadonlyArray<AST.Node>,
	indentations: ListItemIndentations
): number {
	const known = indentations.get(item);

	if (known !== undefined) {
		return known;
	}

	/* v8 ignore next -- @preserve */
	const start = item.position?.start.offset ?? 0;
	const lineStart = source.lastIndexOf('\n', start - 1) + 1;
	// Later lines follow, so a line break ends the item’s first line
	const line = source.slice(lineStart, source.indexOf('\n', start));
	const contentStart = readPrefixes(
		source,
		lineStart,
		line,
		containers,
		indentations
	).column;
	const cursor: LineCursor = {
		column: measureColumns(line.slice(0, start - lineStart)),
		index: start - lineStart,
		pending: 0,
	};

	readListMarker(line, cursor);

	const indentation = cursor.column - contentStart;
	indentations.set(item, indentation);

	return indentation;
}

/**
 * Moves past a list marker and its following whitespace. A marker with no
 * content on its line uses one column of indentation. If more than four columns
 * separate the marker from its content, the first belongs to the marker and the
 * rest start indented code.
 */
function readListMarker(line: string, cursor: LineCursor): void {
	/* v8 ignore next -- @preserve */
	const marker =
		LIST_MARKER_PATTERN.exec(line.slice(cursor.index))?.[0] ?? '';
	cursor.column += marker.length;
	cursor.index += marker.length;

	let { column, index } = cursor;

	while (line[index] === ' ' || line[index] === '\t') {
		column = advance(line[index]!, column);
		index += 1;
	}

	const spaces = column - cursor.column;

	// The implied space has no source character for `skipColumns` to consume
	if (index === line.length && spaces === 0) {
		cursor.column += 1;
		return;
	}

	skipColumns(line, cursor, index === line.length || spaces > 4 ? 1 : spaces);
}

/**
 * Reads a block quote marker after up to three columns of indentation,
 * including its optional following space. Leaves the cursor unchanged if the
 * line has no marker there.
 */
function readQuoteMarker(line: string, cursor: LineCursor): boolean {
	let column = cursor.column + cursor.pending;
	let { index } = cursor;

	while (line[index] === ' ' || line[index] === '\t') {
		column = advance(line[index]!, column);
		index += 1;
	}

	if (line[index] !== '>' || column - cursor.column > 3) {
		return false;
	}

	cursor.column = column + 1;
	cursor.index = index + 1;
	cursor.pending = 0;

	// A tab after the marker may extend beyond its optional space
	if (line[cursor.index] === ' ' || line[cursor.index] === '\t') {
		cursor.pending =
			advance(line[cursor.index]!, cursor.column) - cursor.column;
		cursor.index += 1;
		skipColumns(line, cursor, 1);
	}

	return true;
}

/**
 * Moves the cursor past up to a number of whitespace columns. A tab that covers
 * more columns than remain leaves the rest pending.
 */
function skipColumns(line: string, cursor: LineCursor, width: number): void {
	let remaining = width;

	while (remaining > 0) {
		if (cursor.pending === 0) {
			if (line[cursor.index] !== ' ' && line[cursor.index] !== '\t') {
				return;
			}

			cursor.pending =
				advance(line[cursor.index]!, cursor.column) - cursor.column;
			cursor.index += 1;
		}

		const skipped = Math.min(cursor.pending, remaining);
		cursor.column += skipped;
		cursor.pending -= skipped;
		remaining -= skipped;
	}
}

/**
 * Measures the columns that text covers from the start of a line.
 */
function measureColumns(text: string): number {
	let column = 0;

	for (const character of text) {
		column = advance(character, column);
	}

	return column;
}

/**
 * Returns the column after a character, advancing a tab to the next tab stop.
 */
function advance(character: string, column: number): number {
	return character === '\t'
		? column + TAB_STOP - (column % TAB_STOP)
		: column + 1;
}
