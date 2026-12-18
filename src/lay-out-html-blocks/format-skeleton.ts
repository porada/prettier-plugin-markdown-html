import type { ParserOptions } from 'prettier';
import type { AST } from '../types/index.d.ts';
import { HTML_WHITESPACE } from '../constants/index.ts';
import findTagEnd from '../find-tag-end/index.ts';
import createHTMLFormatter, {
	checkFormattedHTML,
	parseNativeHTML,
	trimHTMLWhitespace,
	visitHTML,
} from '../format-html/index.ts';
import { isPreformattedOrRawTextTag } from '../html-tags/index.ts';
import { IGNORE_COMMENT_PATTERN } from '../markdown-ignore/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';

type MarkupToken = {
	end: number;
	kind: 'markup' | 'preserved' | 'tag';
	start: number;
};

// An `undefined` slot represents a marker whose ID is the slot index.
type Skeleton = {
	blocks: Map<number, AST.Node>;
	pieces: Array<AST.HTMLNode | undefined>;
	text: string;
};

// Match the start of an opening `p` tag in raw HTML.
const RAW_P_PATTERN = new RegExp(
	String.raw`<p(?=[${HTML_WHITESPACE}/>]|$)`,
	'i'
);

/**
 * Reuses the same marker names for both layouts of a scope.
 */
export default function createSkeletonFormatter(
	scope: AST.BlockScope,
	options: ParserOptions
): (broken: ReadonlySet<AST.HTMLNode>) => Promise<Map<AST.HTMLNode, string>> {
	const formatHTML = createHTMLFormatter(options);
	const marker = createMarker(scope);
	// Use `div` for an enclosing `p` so a Markdown block can’t close it early.
	const ancestors = scope.ancestors.map((name) =>
		name === 'p' ? 'div' : name
	);
	const prefix = ancestors.map((name) => `<${name}>`).join('');
	const suffix = ancestors
		.toReversed()
		.map((name) => `</${name}>`)
		.join('');

	return async (broken) => {
		let paragraphs: Set<AST.Node> | undefined;

		if (
			scope.children.some(
				(node) =>
					isFragment(scope, node) && RAW_P_PATTERN.test(node.value)
			)
		) {
			paragraphs = await findParagraphContent(
				buildSkeleton(scope, marker, broken, prefix)
			);
		}

		const { pieces, text } = buildSkeleton(
			scope,
			marker,
			broken,
			prefix,
			paragraphs ?? new Set()
		);
		return splitFragments(
			marker,
			pieces,
			await formatHTML(`${text}\n${suffix}`),
			options
		);
	};
}

/**
 * Recovers each fragment from the HTML between consecutive markers.
 */
async function splitFragments(
	marker: Marker,
	pieces: Skeleton['pieces'],
	printed: string,
	options: ParserOptions
): Promise<Map<AST.HTMLNode, string>> {
	await checkFormattedHTML(printed, options);

	const formatted = marker.removeBreaks(printed);

	const markers = marker.find(formatted);
	const values = new Map<AST.HTMLNode, string>();

	let offset = 0;
	let markerIndex = 0;

	for (const [index, node] of pieces.entries()) {
		const match = markers[markerIndex];

		if (node) {
			// Complete comments can directly precede another fragment.
			const adjacent = pieces[index + 1] !== undefined;
			const end = adjacent
				? findCommentEnd(formatted, offset, node.value)
				: match?.start;

			if (end === undefined) {
				reportUnsafeLayout(adjacent ? node : undefined);
			}

			const value = trimHTMLWhitespace(formatted.slice(offset, end));
			checkAddedBlankLines(value, node);
			values.set(node, value);
			offset = end;
			continue;
		}

		if (match?.id !== index) {
			reportUnsafeLayout();
		}

		offset = match.end;
		markerIndex += 1;
	}

	return values;
}

/**
 * Finds where a fragment that consists of one complete comment ends in
 * Prettier’s output, which keeps comments unchanged.
 */
function findCommentEnd(
	formatted: string,
	offset: number,
	comment: string
): number | undefined {
	const text = trimHTMLWhitespace(comment);
	const start = formatted.indexOf(text, offset);

	return start === -1 ||
		trimHTMLWhitespace(formatted.slice(offset, start)) !== ''
		? undefined
		: start + text.length;
}

/**
 * Finds Markdown blocks inside raw `p` elements. The initial parse uses comment
 * markers because element markers could close a paragraph early.
 */
async function findParagraphContent({
	blocks,
	text,
}: Skeleton): Promise<Set<AST.Node>> {
	const content = new Set<AST.Node>();
	visitHTML(await parseNativeHTML(text), false, (node, isInParagraph) => {
		if (isInParagraph && node.kind === 'comment') {
			const block = blocks.get(node.sourceSpan.start.offset);

			if (block) {
				content.add(block);
			}
		}
		return isInParagraph || (node.kind === 'element' && node.name === 'p');
	});
	return content;
}

/**
 * Combines HTML fragments and records marker offsets for the initial parse.
 * Complete comments can delimit their own fragments.
 */
function buildSkeleton(
	scope: AST.BlockScope,
	marker: Marker,
	broken: ReadonlySet<AST.HTMLNode>,
	prefix: string,
	paragraphs?: ReadonlySet<AST.Node>
): Skeleton {
	const pieces: Skeleton['pieces'] = [];
	const blocks = new Map<number, AST.Node>();
	let text = prefix;

	function addMarker(node?: AST.Node): void {
		if (text) {
			text += '\n';
		}

		if (node && !paragraphs) {
			blocks.set(text.length, node);
		}

		const paragraph =
			node &&
			paragraphs &&
			!paragraphs.has(node) &&
			node.type !== 'definition' &&
			node.type !== 'frontMatter';
		text += marker.create(pieces.length, paragraph ? 'p' : 'comment');
		pieces.push(undefined);
	}

	if (prefix) {
		addMarker();
	}

	let previous: AST.HTMLNode | undefined;

	for (const child of scope.children) {
		if (isFragment(scope, child)) {
			if (
				previous &&
				(!isComment(previous.value) ||
					IGNORE_COMMENT_PATTERN.test(previous.value.trim()) ||
					isHTMLAttributeIgnoreDirective(previous.value.trim()))
			) {
				addMarker();
			}

			if (text) {
				text += '\n';
			}

			const source = child.value.replace(/\r?\n$/, '');
			text += broken.has(child) ? marker.insertBreak(source) : source;
			pieces.push(child);
			previous = child;
		} else {
			// Separate ignored HTML from closing tags and Markdown.
			if (previous && scope.ignoredNodes.has(previous)) {
				addMarker();
			}

			addMarker(child);
			previous = undefined;
		}
	}

	if (previous && scope.ignoredNodes.has(previous)) {
		addMarker();
	}

	addMarker();
	return { blocks, pieces, text };
}

/**
 * Checks whether HTML consists of one complete comment that Prettier prints as
 * written. Prettier formats the contents and conditions of conditional
 * comments, which start with `<!--[if` or `<!--<!`.
 */
function isComment(html: string): boolean {
	const comment = trimHTMLWhitespace(html);
	return (
		comment.startsWith('<!--') &&
		!/^<!--(?:\[if|<!)/.test(comment) &&
		comment.indexOf('-->', 4) === comment.length - 3
	);
}

type MarkerForm = 'comment' | 'p';

type Marker = {
	create: (id: number, form: MarkerForm) => string;
	find: (text: string) => Array<{ end: number; id: number; start: number }>;
	insertBreak: (html: string) => string;
	removeBreaks: (text: string) => string;
};

/**
 * Creates markers with an attribute name that doesn’t occur in the scope.
 */
function createMarker(scope: AST.BlockScope): Marker {
	const sourceText = scope.children
		.filter(isHTMLNode)
		.map(({ value }) => value)
		.join('\n');
	let name = 'data-prettier-markdown-html';

	while (sourceText.includes(name)) {
		name += '-';
	}

	// Markers contain no quotes, so they can stand inside a quoted attribute
	// value that spans several fragments. Prettier may break a marker’s tags
	// across lines when the print width is narrow.
	const markerPattern = new RegExp(
		String.raw`<([a-z][a-z0-9]*)\s+${name}-(\d+)\s*>(?:\s*<\/\1\s*>)?|<!--${name}-(\d+)-->`,
		'g'
	);
	const breakPattern = new RegExp(
		String.raw`\n[\t ]*<div\s+${name}-break\s*>\s*<\/div\s*>(?=\n)|<div\s+${name}-break\s*>\s*<\/div\s*>`,
		'g'
	);

	return {
		create(id, form) {
			if (form === 'comment') {
				return `<!--${name}-${id}-->`;
			}

			return `<${form} ${name}-${id}></${form}>`;
		},
		find(text) {
			return [...text.matchAll(markerPattern)].map((match) => ({
				end: match.index + match[0].length,
				id: Number(match[2] ?? match[3]),
				start: match.index,
			}));
		},
		insertBreak(html) {
			const tagEnd = findTagEnd(html, html.search(/\S/));

			/* v8 ignore next -- @preserve */
			if (tagEnd === undefined) {
				return html;
			}

			// Keep the source’s line structure so Prettier preserves no extra
			// blank line around the break.
			const rest = html.slice(tagEnd);
			return `${html.slice(0, tagEnd)}\n<div ${name}-break></div>${/^[\t ]*\n/.test(rest) ? '' : '\n'}${rest}`;
		},
		removeBreaks(text) {
			return text.replaceAll(breakPattern, '');
		},
	};
}

/**
 * Rejects ambiguous closing tags in formatted fragments with blank lines. If
 * the source had no blank lines, the formatter may add them only inside opening
 * tags or preserved content.
 */
function checkAddedBlankLines(value: string, node: AST.HTMLNode): void {
	if (!/\n[\t ]*\n/.test(value)) {
		return;
	}

	const tokens = scanMarkup(value, node);

	if (/\n[\t ]*\n/.test(node.value)) {
		return;
	}

	for (const { index } of value.matchAll(/\n(?:[\t ]*\n)+/g)) {
		if (
			!tokens.some(
				({ end, kind, start }) =>
					kind !== 'markup' && start <= index && index < end
			)
		) {
			reportUnsafeLayout(node);
		}
	}
}

/**
 * Checks whether a raw text or preformatted element crosses a Markdown block
 * boundary through its preserved content or closing tag.
 */
export function hasSplitPreservedElement(
	html: string,
	starts: ReadonlyArray<number>,
	node: AST.HTMLNode
): boolean {
	return (
		starts.length > 1 &&
		scanMarkup(html, node).some(
			({ end, kind, start }) =>
				kind === 'preserved' &&
				starts.some(
					(offset, index) =>
						index > 0 && start <= offset && offset <= end
				)
		)
	);
}

/**
 * Scans HTML for comments, opening tags, other markup, and preserved raw text
 * and preformatted content, in source order. Quoted attribute values stay
 * within their tags. Skips ordinary text and rejects ambiguous closing tags.
 */
function scanMarkup(html: string, node: AST.HTMLNode): MarkupToken[] {
	const tokens: MarkupToken[] = [];
	const markup = /<(?:([a-z][^\s/>]*)|[!/?])/gi;

	for (let match = markup.exec(html); match; match = markup.exec(html)) {
		const { index } = match;
		const [, name] = match;
		let next: number;

		if (name) {
			/* v8 ignore start -- @preserve */
			next = findTagEnd(html, index) ?? html.length;
			/* v8 ignore stop -- @preserve */
			tokens.push({ end: next, kind: 'tag', start: index });
		} else {
			// Except in comments, the first `>` ends this markup.
			const comment = html.startsWith('<!--', index);
			const delimiter = comment ? '-->' : '>';
			const close = html.indexOf(delimiter, comment ? index + 4 : index);
			next =
				close === -1
					? /* v8 ignore next -- @preserve */ html.length
					: close + delimiter.length;
			tokens.push({ end: next, kind: 'markup', start: index });
		}

		// Prettier’s parser closes self-closing tags of any element.
		if (
			name &&
			isPreformattedOrRawTextTag(name) &&
			!html.slice(index, next).endsWith('/>')
		) {
			// A slash or attribute after the name in a closing tag makes the
			// end of the element ambiguous. Prettier can read `</script/>` as
			// embedded code, so splitting there could break the script.
			const closingTagPattern = new RegExp(
				String.raw`<\/[${HTML_WHITESPACE}]*${name}(?=[${HTML_WHITESPACE}/>])[${HTML_WHITESPACE}]*`,
				'gi'
			);
			closingTagPattern.lastIndex = next;
			const closing = closingTagPattern.exec(html);

			if (closing && html[closingTagPattern.lastIndex] !== '>') {
				reportUnsafeLayout(node);
			}

			/* v8 ignore next -- @preserve */
			const end = closing?.index ?? html.length;

			tokens.push({ end, kind: 'preserved', start: next });
			next = end;
		}

		markup.lastIndex = next;
	}

	return tokens;
}

/**
 * Checks for attribute ignore directives in HTML comments.
 */
function isHTMLAttributeIgnoreDirective(comment: string): boolean {
	const value = comment.slice(4, -3).trim();

	return /^prettier-ignore-attribute(?:\s+.+)?$/s.test(value);
}

/**
 * Checks whether an HTML node is an HTML block of an accepted region.
 * Prettier’s other HTML blocks are left to its Markdown formatter.
 */
export function isFragment(
	scope: Pick<AST.BlockScope, 'blockFragments'>,
	node: AST.Node | undefined
): node is AST.HTMLNode {
	return isHTMLNode(node) && scope.blockFragments.has(node);
}

/**
 * Recognizes HTML nodes with source text that can be formatted.
 */
export function isHTMLNode(node: AST.Node | undefined): node is AST.HTMLNode {
	return node?.type === 'html' && typeof node.value === 'string';
}
