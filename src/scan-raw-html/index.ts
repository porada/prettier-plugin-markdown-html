import type { Regions } from '../types/index.d.ts';
import { HTML_WHITESPACE } from '../constants/index.ts';
import findTagEnd from '../find-tag-end/index.ts';
import { isRawTextTag } from '../html-tags/index.ts';

type ScannedToken =
	Regions.ClosingTagToken | Regions.OpaqueToken | Regions.OpeningTagToken;

type ScanResult = {
	// Where scanning continues, or `undefined` if the HTML ends first
	end: number | undefined;
	state?: ScanState | undefined;
	tokens: ScannedToken[];
};

// What a fragment leaves for the next one: an opaque construct that continues
// to the end of the container or the raw text of an element with this name
export type ScanState =
	| { construct: Regions.OpaqueConstruct; kind: 'opaque' }
	| { kind: 'raw-text'; name: string };

// Opaque delimiters in the order Prettier’s HTML parser tries them. The first
// `>` closes a declaration or processing instruction
const OPAQUE_DELIMITERS: ReadonlyArray<
	readonly [start: string, end: string, construct: Regions.OpaqueConstruct]
> = [
	['<!--', '-->', 'comment'],
	['<![CDATA[', ']]>', 'cdata'],
	['<!', '>', 'declaration'],
	['<?', '>', 'processing-instruction'],
];

// Prettier’s HTML lexer ends a tag name at whitespace, a quote, `/`, `<`, `=`,
// or `>`. Opening names start with an ASCII letter. Closing names allow leading
// whitespace and any character allowed in a tag name
const TAG_NAME = String.raw`[^\0${HTML_WHITESPACE}/<=>"']`;
const TAG_START_PATTERN = new RegExp(
	String.raw`<(?:(\/[${HTML_WHITESPACE}]*)(${TAG_NAME}*)|([a-z]${TAG_NAME}*))`,
	'iy'
);

// A closing tag ends at `>` after its name and any whitespace
const CLOSING_TAG_END_PATTERN = new RegExp(
	String.raw`[${HTML_WHITESPACE}]*>`,
	'y'
);

/**
 * Scans raw tags and opaque constructs in source order. Passes open raw text
 * and unfinished opaque constructs to the next fragment.
 */
export default function scanRawHTML(
	html: string,
	state?: ScanState
): { state: ScanState | undefined; tokens: ScannedToken[] } {
	if (state?.kind === 'opaque') {
		return {
			state,
			tokens: [
				{
					construct: state.construct,
					end: undefined,
					kind: 'opaque',
					start: 0,
				},
			],
		};
	}

	const tokens: ScannedToken[] = [];
	let result: ScanResult =
		state?.kind === 'raw-text'
			? scanRawText(html, 0, state.name)
			: { end: 0, tokens: [] };

	while (true) {
		tokens.push(...result.tokens);

		if (result.end === undefined) {
			return { state: result.state, tokens };
		}

		const index = html.indexOf('<', result.end);

		if (index === -1) {
			return { state: undefined, tokens };
		}

		result = scanToken(html, index);
	}
}

/**
 * Reads a tag or opaque construct at `<` when one is present.
 */
function scanToken(html: string, index: number): ScanResult {
	const delimiter = OPAQUE_DELIMITERS.find(([start]) =>
		html.startsWith(start, index)
	);

	if (delimiter) {
		const [start, endMarker, construct] = delimiter;
		const markerStart = html.indexOf(endMarker, index + start.length);
		const end =
			markerStart === -1 ? undefined : markerStart + endMarker.length;

		return {
			end,
			state: { construct, kind: 'opaque' },
			tokens: [{ construct, end, kind: 'opaque', start: index }],
		};
	}

	TAG_START_PATTERN.lastIndex = index;
	const match = TAG_START_PATTERN.exec(html);

	if (!match) {
		return { end: index + 1, tokens: [] };
	}

	const [, closingPrefix, closingName, openingName] = match as unknown as [
		string,
		string | undefined,
		string | undefined,
		string | undefined,
	];
	const sourceName = (closingName ?? openingName)!;
	const name = sourceName.toLowerCase();
	let end: number | undefined;

	if (closingPrefix === undefined) {
		end = findTagEnd(html, index);
	} else {
		CLOSING_TAG_END_PATTERN.lastIndex = index + match[0].length;
		end = CLOSING_TAG_END_PATTERN.test(html)
			? CLOSING_TAG_END_PATTERN.lastIndex
			: undefined;

		// Text in another form is no tag, so scanning resumes after `</`
		if (end === undefined && html.includes('>', index)) {
			return { end: index + 2, tokens: [] };
		}
	}

	if (end === undefined) {
		const construct = 'incomplete-tag';

		return {
			end,
			state: { construct, kind: 'opaque' },
			tokens: [{ construct, end, kind: 'opaque', start: index }],
		};
	}

	if (closingPrefix !== undefined) {
		return {
			end,
			tokens: [
				{
					end,
					kind: 'closing-tag',
					name,
					sourceName,
					start: index,
				},
			],
		};
	}

	const isSelfClosing = html.slice(index, end).endsWith('/>');
	const opening: Regions.OpeningTagToken = {
		end,
		isSelfClosing,
		kind: 'opening-tag',
		name,
		sourceName,
		start: index,
	};

	// Prettier’s parser closes a raw text element at self-closing syntax
	if (!isRawTextTag(name) || isSelfClosing) {
		return { end, tokens: [opening] };
	}

	const rawText = scanRawText(html, end, name);

	return { ...rawText, tokens: [opening, ...rawText.tokens] };
}

/**
 * Scans raw text through its closing tag.
 */
function scanRawText(html: string, start: number, name: string): ScanResult {
	const pattern = new RegExp(
		String.raw`<\/[${HTML_WHITESPACE}]*(${name})[${HTML_WHITESPACE}]*>`,
		'gi'
	);
	pattern.lastIndex = start;
	const match = pattern.exec(html);
	const textEnd = match?.index ?? html.length;
	const tokens: ScannedToken[] = [];

	// Raw text left open continues into the next fragment
	if (textEnd > start) {
		tokens.push({
			construct: 'raw-text',
			end: match?.index,
			kind: 'opaque',
			start,
		});
	}

	if (!match) {
		return { end: undefined, state: { kind: 'raw-text', name }, tokens };
	}

	const end = match.index + match[0].length;
	tokens.push({
		end,
		kind: 'closing-tag',
		name,
		sourceName: match[1]!,
		start: match.index,
	});

	return { end, tokens };
}
