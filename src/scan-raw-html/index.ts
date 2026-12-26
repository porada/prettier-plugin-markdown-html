import type { AST, Regions } from '../types/index.ts';
import { HTML_WHITESPACE } from '../constants/index.ts';
import findTagEnd from '../find-tag-end/index.ts';
import {
	isPreformattedOrRawTextTag,
	isRawTextTag,
} from '../html-tags/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';

type ScannedToken =
	Regions.ClosingTagToken | Regions.OpaqueToken | Regions.OpeningTagToken;

// A fragment can leave an opaque construct open to the end of its container or
// leave raw text open inside the named element.
export type ScanState =
	| { construct: Regions.OpaqueConstruct; kind: 'opaque' }
	| { kind: 'raw-text'; name: string };

// Try opaque delimiters in the same order as Prettier’s HTML parser. The first
// `>` closes a declaration or processing instruction.
const OPAQUE_DELIMITERS: ReadonlyArray<
	readonly [start: string, end: string, construct: Regions.OpaqueConstruct]
> = [
	['<!--', '-->', 'comment'],
	['<![CDATA[', ']]>', 'cdata'],
	['<!', '>', 'declaration'],
	['<?', '>', 'processing-instruction'],
];

// Prettier’s HTML lexer treats NUL as a tag name delimiter. Only opening tag
// names must start with an ASCII letter. Closing tags allow whitespace after
// `</` and even an empty name.
const TAG_NAME = String.raw`[^\0${HTML_WHITESPACE}/<=>"']`;

// Stop after the opening tag name because quoted attributes can contain `>`.
const TAG_START_PATTERN = new RegExp(
	String.raw`<(?:\/[${HTML_WHITESPACE}]*(${TAG_NAME}*)[${HTML_WHITESPACE}]*>?|([a-z]${TAG_NAME}*))`,
	'iy'
);

/**
 * Scans raw tags and opaque constructs in source order. Source scans carry open
 * raw text and unfinished opaque constructs into the next fragment. In
 * formatted blocks, the scanner also treats preformatted text as opaque.
 */
export default function scanRawHTML(
	html: string,
	state?: ScanState,
	formattedBlock?: AST.HTMLNode
): { state: ScanState | undefined; tokens: ScannedToken[] } {
	const tokens: ScannedToken[] = [];

	if (state?.kind === 'opaque') {
		tokens.push({ ...state, start: 0, end: undefined });
		return { state, tokens };
	}

	let offset = 0;
	let rawText = state?.name;

	for (;;) {
		if (rawText) {
			const end = findRawTextEnd(html, offset, rawText, formattedBlock);

			if (formattedBlock !== undefined || (end ?? html.length) > offset) {
				tokens.push({
					kind: 'opaque',
					construct: 'raw-text',
					start: offset,
					end,
				});
			}

			if (end === undefined) {
				return { state: { kind: 'raw-text', name: rawText }, tokens };
			}

			// Let the tag scanner read the closing tag.
			offset = end;
			rawText = undefined;
		}

		const start = html.indexOf('<', offset);

		if (start === -1) {
			return { state: undefined, tokens };
		}

		const delimiter = OPAQUE_DELIMITERS.find(([prefix]) =>
			html.startsWith(prefix, start)
		);

		if (delimiter) {
			const [prefix, suffix, construct] = delimiter;
			const close = html.indexOf(suffix, start + prefix.length);
			const end = close === -1 ? undefined : close + suffix.length;
			tokens.push({ construct, kind: 'opaque', start, end });

			if (end === undefined) {
				return { state: { construct, kind: 'opaque' }, tokens };
			}

			offset = end;
			continue;
		}

		TAG_START_PATTERN.lastIndex = start;
		const match = TAG_START_PATTERN.exec(html);

		if (!match) {
			offset = start + 1;
			continue;
		}

		const closing = match[1] !== undefined;
		const sourceName = (match[1] ?? match[2])!;
		const name = sourceName.toLowerCase();
		let end: number | undefined;

		if (closing) {
			if (match[0].endsWith('>')) {
				end = TAG_START_PATTERN.lastIndex;
			} else if (html.includes('>', start)) {
				// Resume after `</` if the closing tag is malformed.
				offset = start + 2;
				continue;
			}
		} else {
			end = findTagEnd(html, start);
		}

		if (end === undefined) {
			const construct = 'incomplete-tag';
			tokens.push({ kind: 'opaque', construct, end, start });
			return { state: { kind: 'opaque', construct }, tokens };
		}

		if (closing) {
			tokens.push({ kind: 'closing-tag', start, end, name });
		} else {
			const isSelfClosing = html[end - 2] === '/';
			tokens.push({
				kind: 'opening-tag',
				start,
				end,
				name,
				sourceName,
				isSelfClosing,
			});

			// Self-closing tags leave no raw text to scan.
			if (
				!isSelfClosing &&
				(formattedBlock
					? isPreformattedOrRawTextTag(name)
					: isRawTextTag(name))
			) {
				rawText = name;
			}
		}

		offset = end;
	}
}

/**
 * Finds the start of the closing tag, ignoring tag-like text in the element.
 */
function findRawTextEnd(
	html: string,
	start: number,
	name: string,
	formattedBlock?: AST.HTMLNode
): number | undefined {
	const space = `[${HTML_WHITESPACE}]`;
	const end = formattedBlock
		? `(?=[${HTML_WHITESPACE}/>])${space}*`
		: `${space}*>`;
	const closing = new RegExp(`</${space}*${name}${end}`, 'gi');
	closing.lastIndex = start;
	const match = closing.exec(html);

	// A closing tag with an extra slash or attributes can be part of a script.
	// Treating it as a boundary could split embedded code.
	if (formattedBlock && match && html[closing.lastIndex] !== '>') {
		reportUnsafeLayout(formattedBlock);
	}

	// Only source scans continue into the next fragment.
	return match?.index ?? (formattedBlock ? html.length : undefined);
}
