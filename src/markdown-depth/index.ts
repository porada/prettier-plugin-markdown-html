import type { AST } from '../types/index.d.ts';

// The plugin formats HTML only in Markdown trees at or below this depth.
export const MAX_MARKDOWN_DEPTH = 100;

/**
 * Finds the first node in source order beyond the depth limit, counting the
 * root as level one. The search uses an explicit stack so even deeply nested
 * trees cannot exhaust the call stack.
 */
export default function findNodeBeyondDepth(
	root: AST.Node,
	maxDepth: number
): AST.Node | undefined {
	for (const { depth, node } of walkMarkdown(root)) {
		if (depth > maxDepth) {
			return node;
		}
	}
	return undefined;
}

/**
 * Visits nodes in source order even in deep or wide trees.
 */
export function* walkMarkdown(
	root: AST.Node
): Generator<{ depth: number; node: AST.Node }> {
	const pending = [{ depth: 1, node: root }];

	while (pending.length > 0) {
		const entry = pending.pop()!;
		yield entry;
		const { depth, node } = entry;
		const children = node.children ?? [];

		// Push children in reverse to visit them in source order. Passing all
		// children to `push` at once can exceed the argument limit.
		for (let index = children.length - 1; index >= 0; index--) {
			pending.push({ depth: depth + 1, node: children[index]! });
		}
	}
}
