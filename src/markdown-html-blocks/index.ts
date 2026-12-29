type MarkdownGrammar = 'both' | 'either' | 'gfm' | 'prettier';

// The source and formatted blocks share these patterns so their end conditions
// can be compared directly.
const BLANK_LINE = /^[\t ]*$/;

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

const HTML_CDATA_END = /\]\]>/;

const HTML_COMMENT_END = /-->/;

const HTML_DECLARATION_END = />/;

const HTML_INSTRUCTION_END = /\?>/;

const HTML_RAW_BLOCK_TAG_NAMES = new Set([
	'pre',
	'script',
	'style',
	'textarea',
]);

const HTML_RAW_BLOCK_END_PATTERN = new RegExp(
	`</(?:${[...HTML_RAW_BLOCK_TAG_NAMES].join('|')})>`,
	'i'
);

const HTML_TAG_START_PATTERN =
	/^<(\/?)([a-z][a-z0-9-]*)([\t\n\v\f\r >]|\/>|$)/i;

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
export function formsHTMLBlocks(
	reading: BlockReading,
	sourceReading: BlockReading
): boolean {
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
	grammar: MarkdownGrammar
): boolean {
	return readHTMLBlockStart(line, grammar, true) !== undefined;
}

/**
 * Checks whether a line can start an HTML block outside a paragraph.
 */
export function startsHTMLBlock(
	line: string,
	grammar: MarkdownGrammar = 'either'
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
		readHTMLBlockStart(content, 'both', true) === undefined
	);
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
	const end = readHTMLBlockStart(html, 'both');
	return end !== undefined && end !== BLANK_LINE;
}

export type BlockReading = {
	blockCount: number;
	isInBlock: boolean;
	nonBlockLine: number | undefined;
	openEnd: RegExp | undefined;
};

/**
 * Reads HTML blocks and blank lines until it encounters other Markdown.
 */
export function readHTMLBlocks(text: string): BlockReading {
	let blockCount = 0;
	let end: RegExp | undefined;
	let nonBlockLine: number | undefined;

	for (const [index, line] of text.split('\n').entries()) {
		if (!end) {
			if (BLANK_LINE.test(line)) {
				continue;
			}

			end = readHTMLBlockStart(line, 'both');

			if (!end) {
				nonBlockLine = index;
				break;
			}

			blockCount++;
		}

		if (end.test(line)) {
			end = undefined;
		}
	}

	return {
		blockCount,
		isInBlock: end === BLANK_LINE,
		nonBlockLine,
		openEnd: end === BLANK_LINE ? undefined : end,
	};
}

/**
 * Returns the end condition of a block starting at the container’s content
 * edge. Up to three spaces of indentation can precede the opening delimiter.
 */
function readHTMLBlockStart(
	line: string,
	grammar: MarkdownGrammar,
	inParagraph = false
): RegExp | undefined {
	const content = line.replace(/^ {0,3}/, '');
	const allowGFMOnly = grammar === 'gfm' || grammar === 'either';
	const allowPrettierOnly = grammar === 'prettier' || grammar === 'either';

	if (content.startsWith('<!--')) {
		return HTML_COMMENT_END;
	}

	if (content.startsWith('<?')) {
		return HTML_INSTRUCTION_END;
	}

	if ((allowGFMOnly ? /^<!\[CDATA\[/i : /^<!\[CDATA\[/).test(content)) {
		return HTML_CDATA_END;
	}

	if ((allowPrettierOnly ? /^<![A-Za-z]/ : /^<![A-Z]/).test(content)) {
		return HTML_DECLARATION_END;
	}

	const tag = HTML_TAG_START_PATTERN.exec(content);

	if (!tag) {
		return undefined;
	}

	const [, closing, name, delimiter] = tag;
	const tagName = name!.toLowerCase();
	// Only GFM allows vertical tabs and form feeds after the name.
	const gfmOnly = delimiter === '\v' || delimiter === '\f';

	if (gfmOnly && !allowGFMOnly) {
		return undefined;
	}

	if (
		!closing &&
		delimiter !== '/>' &&
		HTML_RAW_BLOCK_TAG_NAMES.has(tagName)
	) {
		return HTML_RAW_BLOCK_END_PATTERN;
	}

	if (
		HTML_BLOCK_TAG_NAMES.has(tagName) ||
		(allowGFMOnly && tagName === 'source') ||
		(allowPrettierOnly && !gfmOnly && tagName === 'search')
	) {
		return BLANK_LINE;
	}

	// Other tags must stand alone on a line and can’t interrupt a paragraph.
	if (inParagraph) {
		return undefined;
	}

	const completeGFM =
		grammar !== 'prettier' && GFM_COMPLETE_TAG_LINE_PATTERN.test(content);
	const completePrettier =
		grammar !== 'gfm' && PRETTIER_COMPLETE_TAG_LINE_PATTERN.test(content);

	return (
		grammar === 'both'
			? completeGFM && completePrettier
			: completeGFM || completePrettier
	)
		? BLANK_LINE
		: undefined;
}
