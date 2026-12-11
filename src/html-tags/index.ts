import type { AST, Regions } from '../types/index.d.ts';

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
 * Checks whether a tag name marks the root of SVG or MathML content.
 */
function isForeignTag(name: string): name is 'math' | 'svg' {
	return name === 'math' || name === 'svg';
}

/**
 * Finds the first `svg` or `math` tag in the region’s own fragments.
 */
export function findForeignTag(
	region: Regions.Region
): { name: 'math' | 'svg'; position: AST.Point } | undefined {
	for (const { tokens } of region.fragments) {
		for (const token of tokens) {
			if (token.kind !== 'opaque' && isForeignTag(token.name)) {
				return { name: token.name, position: token.position };
			}
		}
	}

	return undefined;
}

/**
 * Checks whether the plugin treats an element as preformatted.
 */
export function isPreformattedTag(tagName: string): boolean {
	return HTML_PREFORMATTED_TAG_NAMES.has(tagName.toLowerCase());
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
