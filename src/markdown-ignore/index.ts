import type { AST, Regions } from '../types/index.d.ts';

// Match ignore directives honored by Prettier’s Markdown printer.
export const IGNORE_COMMENT_PATTERN =
	/^<!--\s*prettier-ignore(?:-(end|start))?\s*-->$/;

/**
 * Finds a `prettier-ignore` comment inside a region’s raw HTML. Prettier’s
 * Markdown printer handles directives that occupy an entire HTML block.
 */
export function findEmbeddedIgnore(
	region: Pick<Regions.Region, 'fragments'>
): Regions.OpaqueSource | undefined {
	for (const { isBlock, source, tokens } of region.fragments) {
		for (const token of tokens) {
			if (
				token.kind !== 'opaque' ||
				token.construct !== 'comment' ||
				token.end === undefined ||
				(isBlock && token.start === 0 && token.end === source.length)
			) {
				continue;
			}

			const match = IGNORE_COMMENT_PATTERN.exec(
				source.slice(token.start, token.end)
			);

			if (match && match[1] === undefined) {
				return token;
			}
		}
	}

	return undefined;
}

/**
 * Identifies a Prettier ignore comment as `next`, `start`, or `end`. Returns
 * `undefined` for other nodes.
 */
export function getIgnoreCommentKind(
	node: AST.Node
): 'end' | 'next' | 'start' | undefined {
	const match =
		node.type === 'html'
			? IGNORE_COMMENT_PATTERN.exec((node as AST.HTMLNode).value)
			: null;

	if (!match) {
		return undefined;
	}

	return (match[1] as 'end' | 'start' | undefined) ?? 'next';
}
