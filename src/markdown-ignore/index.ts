import type { AST } from '../types/index.d.ts';

// A comment that Prettier’s Markdown printer honors as an ignore directive
export const IGNORE_COMMENT_PATTERN =
	/^<!--\s*prettier-ignore(?:-(end|start))?\s*-->$/;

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
