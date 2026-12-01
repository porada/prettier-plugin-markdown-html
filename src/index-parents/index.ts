import type { AST } from '../types/index.d.ts';

/**
 * Maps each node of a syntax tree to its parent.
 */
export default function indexParents(root: AST.Node): Map<AST.Node, AST.Node> {
	const parents = new Map<AST.Node, AST.Node>();
	const pending = [root];

	for (const node of pending) {
		for (const child of node.children ?? []) {
			parents.set(child, node);
			pending.push(child);
		}
	}

	return parents;
}
