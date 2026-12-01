// Prettier’s HTML whitespace characters for use inside a regex character class
export const HTML_WHITESPACE = String.raw`\t-\x20\u00a0`;

export const MARKDOWN_HTML_AST_FORMAT = 'markdown-html-mdast';

export const PARAGRAPH_LAYOUT_REASON =
	'The formatted text wouldn’t read as a single Markdown paragraph with inline HTML. Check for a tag or Markdown block marker at the start of a line.';
