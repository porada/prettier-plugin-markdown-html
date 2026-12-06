type HTMLBlockStart = {
	// This pattern ends a block that can continue across blank lines.
	end?: RegExp;
};

type MarkdownGrammar = 'both' | 'gfm' | 'prettier';

// GFM allows form feeds inside and after a tag, but vertical tabs only inside.
const GFM_COMPLETE_TAG_LINE_PATTERN = createCompleteTagLinePattern(
	String.raw`[\t\v\f ]`,
	String.raw`[^\t\v\f "'<=>\x60]+`,
	String.raw`[\t\f ]`
);

// Prettier and the pinned GFM renderer recognize these Type 6 tag names.
const HTML_BLOCK_TAG_NAMES = new Set([
	'address',
	'article',
	'aside',
	'base',
	'basefont',
	'blockquote',
	'body',
	'caption',
	'center',
	'col',
	'colgroup',
	'dd',
	'details',
	'dialog',
	'dir',
	'div',
	'dl',
	'dt',
	'fieldset',
	'figcaption',
	'figure',
	'footer',
	'form',
	'frame',
	'frameset',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'head',
	'header',
	'hr',
	'html',
	'iframe',
	'legend',
	'li',
	'link',
	'main',
	'menu',
	'menuitem',
	'nav',
	'noframes',
	'ol',
	'optgroup',
	'option',
	'p',
	'param',
	'section',
	'summary',
	'table',
	'tbody',
	'td',
	'tfoot',
	'th',
	'thead',
	'title',
	'tr',
	'track',
	'ul',
]);

const HTML_CDATA_END_PATTERN = /\]\]>/;
const HTML_CDATA_START_PATTERN = /^<!\[CDATA\[/i;

const HTML_DECLARATION_END_PATTERN = />/;
const HTML_DECLARATION_START_PATTERN = /^<![A-Za-z]/;

const HTML_RAW_BLOCK_TAG_NAMES = new Set([
	'pre',
	'script',
	'style',
	'textarea',
]);
const HTML_RAW_BLOCK_TAG_ALTERNATIVES = [...HTML_RAW_BLOCK_TAG_NAMES].join('|');
const HTML_RAW_BLOCK_END_PATTERN = new RegExp(
	`</(?:${HTML_RAW_BLOCK_TAG_ALTERNATIVES})>`,
	'i'
);

const HTML_TAG_START_PATTERN =
	/^<(\/?)([a-z][a-z0-9-]*)([\t\n\v\f\r >]|\/>|$)/i;

// Both grammars share delimiters for comments and processing instructions.
const HTML_CONTINUING_BLOCK_CONDITIONS: ReadonlyArray<{
	end: RegExp;
	start: RegExp;
}> = [
	{ end: /-->/, start: /^<!--/ },
	{ end: /\?>/, start: /^<\?/ },
];

// Prettier reserves an unquoted slash for the self-closing delimiter.
const PRETTIER_COMPLETE_TAG_LINE_PATTERN = createCompleteTagLinePattern(
	String.raw`[\t ]`,
	String.raw`[^\t "'/<=>\x60]+`,
	String.raw`[\t ]`
);

/**
 * Matches a complete Type 7 tag and the whitespace allowed after it.
 */
function createCompleteTagLinePattern(
	space: string,
	unquotedValue: string,
	trailingSpace: string
): RegExp {
	const attribute = String.raw`${space}+[a-z_:][\w.:-]*(?:${space}*=${space}*(?:${unquotedValue}|'[^']*'|"[^"]*"))?`;

	return new RegExp(
		String.raw`^(?:<[a-z][a-z0-9-]*(?:${attribute})*${space}*\/?>|<\/[a-z][a-z0-9-]*${space}*>)${trailingSpace}*$`,
		'i'
	);
}

/**
 * Checks conservatively whether text consists of HTML blocks and blank lines
 * under both the reference renderer and Prettier’s Markdown parser. A block
 * that continues across blank lines may stay open at the end only if the source
 * HTML leaves a block with the same end condition open.
 */
export function isHTMLBlockSequence(text: string, sourceHTML = ''): boolean {
	const reading = readHTMLBlocks(text);
	const sourceReading = readHTMLBlocks(sourceHTML);

	// A block left open takes in the Markdown after it, which is safe only if
	// the source already does the same.
	return (
		reading.nonBlockLine === undefined &&
		(reading.openEnd === undefined ||
			(sourceReading.nonBlockLine === undefined &&
				reading.openEnd === sourceReading.openEnd))
	);
}

/**
 * Checks whether HTML can interrupt a paragraph under the selected grammar.
 */
export function canInterruptParagraph(
	line: string,
	grammar: 'either' | MarkdownGrammar
): boolean {
	return readHTMLBlockStart(line, grammar, true) !== undefined;
}

/**
 * Checks whether a line can start an HTML block outside a paragraph.
 */
export function startsHTMLBlock(
	line: string,
	grammar: 'either' | MarkdownGrammar = 'either'
): boolean {
	return readHTMLBlockStart(line, grammar) !== undefined;
}

/**
 * Checks for an HTML block start recognized by GFM alone.
 */
export function startsGFMOnlyHTMLBlock(line: string): boolean {
	return startsHTMLBlock(line, 'gfm') && !startsHTMLBlock(line, 'prettier');
}

/**
 * Checks whether a block’s first tag needs a complete tag on its own line to
 * start an HTML block under both parsers.
 */
export function needsCompleteTagLine(html: string): boolean {
	// Block placement aligns the first tag with its container’s content edge.
	const content = html.replace(/^[\t ]+/, '');

	return (
		HTML_TAG_START_PATTERN.test(content) &&
		readParagraphInterrupt(content)?.grammar !== 'both'
	);
}

/**
 * Finds the first non-blank line that neither continues an HTML block nor
 * starts one, reading as `isHTMLBlockSequence` does. Returns `undefined` if
 * every line reads as part of an HTML block or as a blank line.
 */
export function findNonBlockLine(text: string): number | undefined {
	return readHTMLBlocks(text).nonBlockLine;
}

/**
 * Checks whether text ends inside an HTML block that continues until a blank
 * line, which would take in a line of Markdown right after it.
 */
export function endsInContinuingBlock(text: string): boolean {
	return readHTMLBlocks(text).isInBlock;
}

/**
 * Checks for HTML blocks that end on the line with their closing delimiter.
 */
export function endsAtEndCondition(html: string): boolean {
	return readHTMLBlockStart(html, 'both')?.end !== undefined;
}

/**
 * Checks how far an open HTML block extends into the HTML that follows. Returns
 * `continues` if there is no blank line, `splits` if the first blank line
 * interrupts another HTML block, or `ends` otherwise.
 */
export function readTakenInHTML(html: string): 'continues' | 'ends' | 'splits' {
	const lines = html.split('\n');
	const blankLine = lines.findIndex((line) => /^[\t ]*$/.test(line));

	if (blankLine === -1) {
		return 'continues';
	}

	return readHTMLBlocks(lines.slice(0, blankLine).join('\n')).openEnd
		? 'splits'
		: 'ends';
}

/**
 * Lists the zero-based indices of lines that start HTML blocks, reading as
 * `isHTMLBlockSequence` does. Stops at the first non-blank line that neither
 * starts nor continues an HTML block.
 */
export function findBlockStartLines(text: string): number[] {
	return readHTMLBlocks(text).blockStartLines;
}

/**
 * Lists the zero-based indices of later HTML block starts and the first line of
 * ordinary Markdown, if present.
 */
export function findBlockBoundaryLines(text: string): number[] {
	const { blockStartLines, nonBlockLine } = readHTMLBlocks(text);
	const boundaries = blockStartLines.slice(1);

	if (nonBlockLine !== undefined) {
		boundaries.push(nonBlockLine);
	}

	return boundaries;
}

/**
 * Reads HTML blocks and blank lines until it encounters other Markdown.
 */
function readHTMLBlocks(text: string): {
	blockStartLines: number[];
	isInBlock: boolean;
	nonBlockLine: number | undefined;
	openEnd: RegExp | undefined;
} {
	const blockStartLines: number[] = [];
	let isInBlock = false;
	let openEnd: RegExp | undefined;

	for (const [index, line] of text.split('\n').entries()) {
		if (openEnd) {
			if (openEnd.test(line)) {
				openEnd = undefined;
			}
			continue;
		}

		if (/^[\t ]*$/.test(line)) {
			isInBlock = false;
			continue;
		}

		if (isInBlock) {
			continue;
		}

		const start = readHTMLBlockStart(line, 'both');

		if (!start) {
			return { blockStartLines, isInBlock, nonBlockLine: index, openEnd };
		}

		blockStartLines.push(index);

		if (start.end && !start.end.test(line)) {
			openEnd = start.end;
			continue;
		}

		isInBlock = !start.end;
	}

	return { blockStartLines, isInBlock, nonBlockLine: undefined, openEnd };
}

/**
 * Reads a block start from the container’s content edge. Supply indentation as
 * spaces matching the original columns beyond the container prefix.
 */
function readHTMLBlockStart(
	line: string,
	grammar: 'either' | MarkdownGrammar,
	inParagraph = false
): HTMLBlockStart | undefined {
	const content = line.replace(/^ {0,3}/, '');

	if (/^[\t ]/.test(content)) {
		return undefined;
	}

	const interrupt = readParagraphInterrupt(content);

	if (
		interrupt &&
		(interrupt.grammar === 'both' ||
			grammar === 'either' ||
			interrupt.grammar === grammar)
	) {
		return interrupt;
	}

	if (inParagraph) {
		return undefined;
	}

	const gfm =
		grammar !== 'prettier' && GFM_COMPLETE_TAG_LINE_PATTERN.test(content);
	const prettier =
		grammar !== 'gfm' && PRETTIER_COMPLETE_TAG_LINE_PATTERN.test(content);

	return (grammar === 'both' ? gfm && prettier : gfm || prettier)
		? {}
		: undefined;
}

/**
 * Identifies which grammars allow HTML to start a block within a paragraph.
 */
function readParagraphInterrupt(
	content: string
): (HTMLBlockStart & { grammar: MarkdownGrammar }) | undefined {
	const condition = HTML_CONTINUING_BLOCK_CONDITIONS.find(({ start }) =>
		start.test(content)
	);

	if (condition) {
		return { end: condition.end, grammar: 'both' };
	}

	if (HTML_CDATA_START_PATTERN.test(content)) {
		return {
			end: HTML_CDATA_END_PATTERN,
			grammar: content.startsWith('<![CDATA[') ? 'both' : 'gfm',
		};
	}

	if (HTML_DECLARATION_START_PATTERN.test(content)) {
		return {
			end: HTML_DECLARATION_END_PATTERN,
			grammar: /^<![A-Z]/.test(content) ? 'both' : 'prettier',
		};
	}

	const tag = HTML_TAG_START_PATTERN.exec(content);

	if (!tag) {
		return undefined;
	}

	const [, closing, name, delimiter] = tag;
	const tagName = name!.toLowerCase();
	// GFM also accepts vertical tabs and form feeds as tag-name delimiters.
	const grammar = delimiter === '\v' || delimiter === '\f' ? 'gfm' : 'both';

	if (
		!closing &&
		delimiter !== '/>' &&
		HTML_RAW_BLOCK_TAG_NAMES.has(tagName)
	) {
		return { end: HTML_RAW_BLOCK_END_PATTERN, grammar };
	}

	if (HTML_BLOCK_TAG_NAMES.has(tagName)) {
		return { grammar };
	}

	if (tagName === 'source') {
		return { grammar: 'gfm' };
	}

	return tagName === 'search' && grammar === 'both'
		? { grammar: 'prettier' }
		: undefined;
}
