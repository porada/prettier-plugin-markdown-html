const HTML_PREFORMATTED_TAG_NAMES = new Set([
	'listing',
	'plaintext',
	'pre',
	'xmp',
]);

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
 * Checks whether the contents of an element must stay in one fragment.
 */
export function isPreformattedOrRawTextTag(tagName: string): boolean {
	const name = tagName.toLowerCase();
	return (
		HTML_PREFORMATTED_TAG_NAMES.has(name) ||
		HTML_RAW_TEXT_TAG_NAMES.has(name)
	);
}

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
