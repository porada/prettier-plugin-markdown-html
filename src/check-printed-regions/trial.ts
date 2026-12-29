import type { LayoutRejections } from '../decide-regions/index.ts';
import type { HTMLLocation } from '../read-raw-html/index.ts';
import type { AST, Regions } from '../types/index.ts';
import type { PrintedMarkdown } from './markers.ts';
import {
	createContainer,
	locateOffset,
	walkHTML,
} from '../read-raw-html/index.ts';
import { findDefinitionContinuations } from './reference-definitions.ts';

export type InlineHTML = {
	block: AST.Node;
	container: Regions.Container;
	index: number;
	isInReferenceLabel: boolean;
	tag: AST.HTMLNode;
};

export type Trial = PrintedMarkdown & {
	blocks: HTMLLocation[];
	inlineStarts: Map<number | undefined, InlineHTML>;
	printedContinuations: Set<number>;
	root: AST.RootNode;
	sourceContinuations: Set<number>;
};

/**
 * Indexes block and inline HTML together to share container boundaries.
 */
export function indexTrial(
	root: AST.RootNode,
	source: string,
	printed: PrintedMarkdown
): Trial {
	const blocks: HTMLLocation[] = [];
	const inlineStarts: Trial['inlineStarts'] = new Map();

	for (const location of walkHTML(createContainer(root), 'trial')) {
		const { container, inline, isInReferenceLabel, node } = location;

		if (inline) {
			inlineStarts.set(node.position?.start.offset, {
				block: inline.node,
				container,
				index: inline.index,
				isInReferenceLabel,
				tag: node,
			});
		} else if (node.position) {
			blocks.push(location);
		}
	}
	return {
		...printed,
		root,
		blocks,
		inlineStarts,
		printedContinuations: findDefinitionContinuations(printed.text),
		sourceContinuations: findDefinitionContinuations(source),
	};
}

// A changed tag supplies the notice position. Paragraph changes use the
// position of the region itself.
export type Changes = Map<Regions.Region, Regions.Fragment | undefined>;

export function describeChanges(
	document: Regions.Document,
	changes: Changes
): LayoutRejections {
	return [...changes].map(([region, fragment]) => {
		const offset = fragment?.node.position?.start.offset;
		const position =
			offset === undefined
				? region.position
				: locateOffset(document, offset);
		return { region, problem: { kind: 'unsafe-layout', position } };
	});
}
