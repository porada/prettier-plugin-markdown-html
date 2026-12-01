// Elements whose content is foreign, where HTML void names can take content and
// closing tags, and self-closing syntax closes any element
export const FOREIGN_TAG_NAMES: ReadonlySet<string> = new Set(['math', 'svg']);

const HTML_RAW_TEXT_TAG_NAMES = new Set([
	'script',
	'style',
	'textarea',
	'title',
]);

const HTML_VOID_TAG_NAMES = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr',
]);

/**
 * Checks whether an element’s contents are parsed as text rather than markup.
 */
export function isRawTextTag(tagName: string): boolean {
	return HTML_RAW_TEXT_TAG_NAMES.has(tagName.toLowerCase());
}

/**
 * Checks whether an element has no contents or closing tag.
 */
export function isVoidTag(tagName: string): boolean {
	return HTML_VOID_TAG_NAMES.has(tagName.toLowerCase());
}
