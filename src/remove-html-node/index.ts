import type { AST } from '../types/index.d.ts';

/**
 * Removes an emptied HTML node while leaving the saved children array intact.
 */
export default function removeHTMLNode(node: AST.Node, parent: AST.Node): void {
	parent.children = parent.children?.filter((child) => child !== node);
}
