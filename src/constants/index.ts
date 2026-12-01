// Prettier’s HTML whitespace characters for use inside a regex character class
export const HTML_WHITESPACE = String.raw`\t-\x20\u00a0`;

// A comment that Prettier’s Markdown printer honors as an ignore directive
export const IGNORE_COMMENT_PATTERN =
	/^<!--\s*prettier-ignore(?:-(end|start))?\s*-->$/;

export const MARKDOWN_HTML_AST_FORMAT = 'markdown-html-mdast';
