import type { ParserOptions } from 'prettier';
import type { NativeHTMLNode } from '../format-html/index.ts';
import type { AST } from '../types/index.d.ts';
import * as pluginHTML from 'prettier/plugins/html';
import findTagEnd from '../find-tag-end/index.ts';
import formatHTML, { checkFormattedHTML } from '../format-html/index.ts';
import { isRawTextTag } from '../html-tags/index.ts';
import { findBlockBoundaryLines } from '../markdown-html-blocks/index.ts';
import { IGNORE_COMMENT_PATTERN } from '../markdown-ignore/index.ts';
import { reportUnsafeLayout } from '../report-error/index.ts';

type FragmentPiece = {
	end: number;
	kind: 'fragment';
	node: AST.HTMLNode;
	start: number;
	text: string;
};

type MarkerPiece = {
	end: number;
	id: number;
	// Whether the marker separates adjacent fragments without Markdown
	isSeparator: boolean;
	kind: 'marker';
	// The Markdown block that the marker stands for
	node?: AST.Node;
	start: number;
	text: string;
};

type SkeletonPiece = FragmentPiece | MarkerPiece;

type MarkupToken = {
	end: number;
	start: number;
} & (
	{ kind: 'comment' | 'markup' | 'tag' } | { kind: 'preserved'; name: string }
);

type Skeleton = {
	pieces: SkeletonPiece[];
	text: string;
};

// The start of a raw `p` element’s opening tag
const RAW_P_PATTERN = /<p(?=[\t\n\f\r />]|$)/i;

export type SkeletonFormatter = (
	scope: AST.BlockScope,
	brokenFragments: ReadonlySet<AST.HTMLNode>,
	options: ParserOptions
) => Promise<ReadonlyMap<AST.HTMLNode, string>>;

/**
 * Creates a formatter that reuses the source scope’s markers across layouts.
 */
export default function createSkeletonFormatter(
	sourceScope: AST.BlockScope
): SkeletonFormatter {
	const marker = createMarker(sourceScope);

	return formatSkeleton.bind(undefined, marker);
}

/**
 * Formats a scope’s HTML and returns the formatted text for each fragment.
 */
async function formatSkeleton(
	marker: Marker,
	scope: AST.BlockScope,
	brokenFragments: ReadonlySet<AST.HTMLNode>,
	options: ParserOptions
): Promise<ReadonlyMap<AST.HTMLNode, string>> {
	const paragraphContent = await findParagraphContent(
		scope,
		marker,
		brokenFragments
	);
	const isInParagraph = (node: AST.Node): boolean =>
		paragraphContent.has(node);
	const skeleton = buildSkeleton(
		scope,
		marker,
		brokenFragments,
		isInParagraph
	);
	const printed = await formatHTML(renderSkeleton(scope, skeleton), options);

	await checkFormattedHTML(printed, options);

	const formatted = marker.removeBreaks(printed);

	const markers = marker.find(formatted);
	const values = new Map<AST.HTMLNode, string>();

	let offset = 0;
	let markerIndex = 0;

	for (const [index, piece] of skeleton.pieces.entries()) {
		if (piece.kind === 'fragment') {
			const next = skeleton.pieces[index + 1];
			const followedByFragment = next?.kind === 'fragment';
			const end = followedByFragment
				? findCommentEnd(formatted, offset, piece.node.value)
				: markers[markerIndex]?.start;

			if (end === undefined) {
				reportMisplacedMarkdown(
					followedByFragment ? piece.node : undefined
				);
			}

			values.set(
				piece.node,
				removeAddedBlankLines(
					formatted.slice(offset, end).trim(),
					piece.node
				)
			);
			offset = end;
			continue;
		}

		const match = markers[markerIndex];

		if (match?.id !== piece.id) {
			reportMisplacedMarkdown();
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
	const start = formatted.indexOf(comment.trim(), offset);

	return start === -1 || /\S/.test(formatted.slice(offset, start))
		? undefined
		: start + comment.trim().length;
}

/**
 * Joins a skeleton’s pieces into the HTML that Prettier formats, closing the
 * raw ancestors at the end.
 */
function renderSkeleton(scope: AST.BlockScope, skeleton: Skeleton): string {
	const lines = skeleton.pieces.map((piece) => piece.text);

	if (scope.ancestors.length > 0) {
		lines.unshift(
			scope.ancestors.map((name) => `<${getAncestorName(name)}>`).join('')
		);
	}

	lines.push(
		scope.ancestors
			.toReversed()
			.map((name) => `</${getAncestorName(name)}>`)
			.join('')
	);

	return lines.join('\n');
}

/**
 * Returns the tag name to use during layout. Substitutes `div` for an open `p`
 * so the container’s HTML blocks and Markdown cannot close it early.
 */
function getAncestorName(name: string): string {
	return name === 'p' ? 'div' : name;
}

/**
 * Finds Markdown blocks that need a comment marker inside a raw `p` element.
 */
async function findParagraphContent(
	scope: AST.BlockScope,
	marker: Marker,
	brokenFragments: ReadonlySet<AST.HTMLNode>
): Promise<Set<AST.Node>> {
	const content = new Set<AST.Node>();

	if (
		!scope.children.some(
			(child) =>
				isFragment(scope, child) && RAW_P_PATTERN.test(child.value)
		)
	) {
		return content;
	}

	const skeleton = buildSkeleton(scope, marker, brokenFragments, () => true);
	// Each fragment belongs to an accepted region, so Prettier can parse them
	const root = (await pluginHTML.parsers.html.parse(skeleton.text, {
		parser: 'html',
	} as ParserOptions)) as NativeHTMLNode;
	const blocks = new Map(
		skeleton.pieces.flatMap((piece) =>
			piece.kind === 'marker' && piece.node
				? [[piece.start, piece.node]]
				: []
		)
	);

	const visit = (node: NativeHTMLNode, isInParagraph: boolean): void => {
		const block = blocks.get(node.sourceSpan.start.offset);

		if (isInParagraph && node.kind === 'comment' && block) {
			content.add(block);
		}

		for (const child of node.children ?? []) {
			visit(
				child,
				isInParagraph || (node.kind === 'element' && node.name === 'p')
			);
		}
	};

	visit(root, false);

	return content;
}

/**
 * Builds the pieces of the HTML that Prettier formats for a scope: its HTML
 * fragments and markers in place of the Markdown between them. Offsets refer to
 * the skeleton with the raw ancestors opened before the pieces. Markdown blocks
 * in a raw `p` element take comment markers.
 */
function buildSkeleton(
	scope: AST.BlockScope,
	marker: Marker,
	brokenFragments: ReadonlySet<AST.HTMLNode>,
	isInParagraph: (node: AST.Node) => boolean
): Skeleton {
	const pieces: SkeletonPiece[] = [];
	let text = scope.ancestors
		.map((name) => `<${getAncestorName(name)}>`)
		.join('');

	/**
	 * Adds a piece on a line of its own.
	 */
	function addLine(line: string): number {
		text += text ? '\n' : '';
		const start = text.length;
		text += line;
		return start;
	}

	/**
	 * Adds a marker for Markdown content or a fragment boundary.
	 */
	function addMarker(
		form: MarkerForm,
		isSeparator: boolean,
		node?: AST.Node
	): void {
		const id = pieces.length;
		const markerText = marker.create(id, form);
		const start = addLine(markerText);
		pieces.push({
			end: text.length,
			id,
			isSeparator,
			kind: 'marker',
			node,
			start,
			text: markerText,
		});
	}

	if (scope.ancestors.length > 0) {
		addMarker('comment', false);
	}

	let previous: AST.Node | undefined;

	/**
	 * Keeps closing tags outside an ignored fragment’s formatted slice, which
	 * is discarded in favor of its source.
	 */
	function addSeparatorAfterIgnored(): void {
		if (isFragment(scope, previous) && scope.ignoredNodes.has(previous)) {
			addMarker('comment', true);
		}
	}

	for (const child of scope.children) {
		if (isFragment(scope, child)) {
			// A complete comment needs no separator unless it matches an ignore
			// directive after trimming. The separator keeps Prettier’s HTML
			// printer from applying a directive beyond its own HTML block
			const isSeparated =
				isFragment(scope, previous) &&
				(!isComment(previous.value) ||
					IGNORE_COMMENT_PATTERN.test(previous.value.trim()) ||
					isHTMLIgnoreDirective(previous.value.trim()));

			if (isSeparated) {
				addMarker('comment', true);
			}

			const source = getBlockSource(child);
			const line = brokenFragments.has(child)
				? marker.insertBreak(source)
				: source;

			const start = addLine(line);

			pieces.push({
				end: text.length,
				kind: 'fragment',
				node: child,
				start,
				text: line,
			});
		} else {
			addSeparatorAfterIgnored();
			addMarker(
				isInParagraph(child)
					? 'comment'
					: (getGeneratedTagName(child) ?? 'comment'),
				false,
				child
			);
		}

		previous = child;
	}

	addSeparatorAfterIgnored();
	addMarker('comment', false);

	return { pieces, text };
}

/**
 * Checks whether HTML consists of one complete comment that Prettier prints as
 * written. Prettier formats the contents and conditions of conditional
 * comments, which start with `<!--[if` or `<!--<!`.
 */
function isComment(html: string): boolean {
	const comment = html.trim();
	return (
		comment.startsWith('<!--') &&
		!/^<!--(?:\[if|<!)/.test(comment) &&
		comment.indexOf('-->', 4) === comment.length - 3
	);
}

type MarkerForm = 'comment' | (string & {});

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
	// across lines when the print width is narrow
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
			// blank line around the break
			const rest = html.slice(tagEnd);
			return `${html.slice(0, tagEnd)}\n<div ${name}-break></div>${/^[\t ]*\n/.test(rest) ? '' : '\n'}${rest}`;
		},
		removeBreaks(text) {
			return text.replaceAll(breakPattern, '');
		},
	};
}

/**
 * Uses `p` to model how a Markdown block closes an open paragraph in HTML.
 * Definitions and front matter have no element marker.
 */
function getGeneratedTagName(node: AST.Node): string | undefined {
	return node.type === 'definition' || node.type === 'frontMatter'
		? undefined
		: 'p';
}

/**
 * Leaves fragments with existing blank lines alone. Otherwise, keeps added
 * blank lines in opening tags and preserved content for the Markdown block
 * check, rejects them in comments or other markup, and removes the rest.
 */
function removeAddedBlankLines(value: string, node: AST.HTMLNode): string {
	if (/\n[\t ]*\n/.test(node.value)) {
		return value;
	}

	const tokens = scanMarkup(value);

	return value.replaceAll(
		/\n(?:[\t ]*\n)+/g,
		(blankLines, offset: number) => {
			const token = tokens.find(
				({ end, start }) => start <= offset && offset < end
			);

			if (token && token.kind !== 'preserved' && token.kind !== 'tag') {
				reportUnsafeLayout({
					position: node.position?.start,
					reason: 'Removing the blank line that Prettier’s HTML formatter adds would change a comment or other markup.',
				});
			}

			return token ? blankLines : /* v8 ignore next -- @preserve */ '\n';
		}
	);
}

/**
 * Finds a raw text or preformatted element that crosses a Markdown block
 * boundary through its preserved content or closing tag.
 */
export function findSplitPreservedElement(html: string): string | undefined {
	const boundaries = new Set(findBlockBoundaryLines(html));

	if (boundaries.size === 0) {
		return undefined;
	}

	const preserved = scanMarkup(html).filter(
		(token) => token.kind === 'preserved'
	);
	let offset = 0;

	for (const [index, line] of html.split('\n').entries()) {
		if (boundaries.has(index)) {
			const lineOffset = offset;
			const token = preserved.find(
				({ end, start }) => start <= lineOffset && lineOffset <= end
			);

			if (token) {
				return token.name;
			}
		}

		offset += line.length + 1;
	}

	return undefined;
}

/**
 * Scans HTML for comments, opening tags, other markup, and preserved raw text
 * and preformatted content, in source order. Quoted attribute values stay
 * within their tags. Ordinary text is skipped.
 */
function scanMarkup(html: string): MarkupToken[] {
	const tokens: MarkupToken[] = [];
	const tagNamePattern = /<([a-z][^\s/>]*)/iy;

	for (let index = html.indexOf('<'); index !== -1;) {
		tagNamePattern.lastIndex = index;
		const name = tagNamePattern.exec(html)?.[1];
		let next: number;

		if (html.startsWith('<!--', index)) {
			const commentEnd = html.indexOf('-->', index + 4);
			next =
				commentEnd === -1
					? /* v8 ignore next -- @preserve */ html.length
					: commentEnd + 3;
			tokens.push({ end: next, kind: 'comment', start: index });
		} else if (name) {
			/* v8 ignore start -- @preserve */
			next = findTagEnd(html, index) ?? html.length;
			/* v8 ignore stop -- @preserve */
			tokens.push({ end: next, kind: 'tag', start: index });
		} else if (/^<[!/?]/.test(html.slice(index, index + 2))) {
			// Declarations, processing instructions, and closing tags end at
			// the first `>`, regardless of quotes
			const markupEnd = html.indexOf('>', index);
			next =
				markupEnd === -1
					? /* v8 ignore next -- @preserve */ html.length
					: markupEnd + 1;
			tokens.push({ end: next, kind: 'markup', start: index });
		} else {
			next = index + 1;
		}

		// Prettier’s parser closes self-closing tags of any element
		if (
			name &&
			(isRawTextTag(name) || name.toLowerCase() === 'pre') &&
			!html.slice(index, next).endsWith('/>')
		) {
			const closingTagPattern = new RegExp(
				String.raw`<\/${name}(?=[\s/>])`,
				'gi'
			);
			closingTagPattern.lastIndex = next;
			/* v8 ignore start -- @preserve */
			const end = closingTagPattern.exec(html)?.index ?? html.length;
			/* v8 ignore stop -- @preserve */

			tokens.push({ end, kind: 'preserved', name, start: next });
			next = end;
		}

		index = html.indexOf('<', next);
	}

	return tokens;
}

/**
 * Checks for ignore and attribute ignore directives in HTML comments.
 */
export function isHTMLIgnoreDirective(comment: string): boolean {
	const value = comment.slice(4, -3).trim();

	return (
		value === 'prettier-ignore' ||
		/^prettier-ignore-attribute(?:\s+.+)?$/s.test(value)
	);
}

/**
 * Lists the comments in HTML, outside preserved content, in source order.
 */
export function listComments(html: string): MarkupToken[] {
	return scanMarkup(html).filter(({ kind }) => kind === 'comment');
}

/**
 * Reports a missing or misplaced comment or Markdown marker in printed HTML.
 */
function reportMisplacedMarkdown(comment?: AST.HTMLNode): never {
	reportUnsafeLayout({
		position: comment?.position?.start,
		reason: comment
			? 'The plugin can’t match this HTML comment to its expected place in Prettier’s output.'
			: 'The plugin can’t restore the Markdown between these HTML blocks to its original place after Prettier formats the HTML.',
	});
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
 * Returns an HTML block’s source without the line break that ends it.
 */
export function getBlockSource(node: AST.HTMLNode): string {
	return node.value.replace(/\r?\n$/, '');
}

/**
 * Recognizes HTML nodes with source text that can be formatted.
 */
export function isHTMLNode(node: AST.Node | undefined): node is AST.HTMLNode {
	return node?.type === 'html' && typeof node.value === 'string';
}
