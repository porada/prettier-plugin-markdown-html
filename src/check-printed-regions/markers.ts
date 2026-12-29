import type { LayoutDecisions } from '../decide-regions/index.ts';
import type { AST } from '../types/index.ts';

export type PrintedMarkdown = {
	offsets: ReadonlyMap<AST.Node, number>;
	paragraphStarts: ReadonlyMap<AST.Node, number>;
	text: string;
};

export type RoleSentinels = {
	digits: string;
	markers: ReadonlyMap<AST.Node, string>;
	nodes: ReadonlyMap<string, AST.Node>;
	paragraphStartSuffix: string;
};

// Use characters that Prettier prints at zero width for sentinels. These
// include control characters other than tabs and line breaks, and diacritics in
// the Combining Diacritical Marks block.
const SENTINEL_CHARACTERS = [
	// Each pair gives a range’s first code point and length.
	[0x0, 32],
	[0x80, 32],
	[0x3_00, 112],
]
	.flatMap(([start, length]) =>
		Array.from({ length: length! }, (_, index) =>
			String.fromCodePoint(start! + index)
		)
	)
	.filter((character) => !/[\t\n\r]/.test(character));

const SENTINEL_PATTERN = new RegExp(`[${SENTINEL_CHARACTERS.join('')}]`, 'gu');

/**
 * Creates markers for unprotected fragments and both ends of paragraphs
 * containing accepted, unprotected fragments. A suffix distinguishes the
 * paragraph start from its end and from an adjacent fragment marker.
 */
export function createRoleSentinels(
	decisions: LayoutDecisions,
	excluded: ReadonlySet<string>
): RoleSentinels {
	const { fragments, source } = decisions.document;
	const used = new Set(source.match(SENTINEL_PATTERN));
	const [paragraphStartSuffix = '\0', ...digits] = SENTINEL_CHARACTERS.filter(
		(character) => !used.has(character) && !excluded.has(character)
	);
	const markers = new Map<AST.Node, string>();
	const nodes = new Map<string, AST.Node>();

	function mark(node: AST.Node): void {
		if (markers.has(node)) {
			return;
		}

		const marker = encodeSentinel(markers.size, digits);
		markers.set(node, marker);
		nodes.set(marker, node);

		if (node.type === 'paragraph') {
			nodes.set(marker + paragraphStartSuffix, node);
		}
	}

	if (digits.length > 0) {
		for (const { node, protection } of fragments) {
			if (!protection) {
				mark(node);
			}
		}

		for (const { block } of decisions.checkedFragments) {
			if (block?.type === 'paragraph') {
				mark(block);
			}
		}
	}
	// The first markers use each available digit once before combining them.
	return {
		markers,
		nodes,
		paragraphStartSuffix,
		digits: digits.slice(0, markers.size).join(''),
	};
}

/**
 * Locates fragments and removes recognized markers from the trial print.
 * Reports ambiguous characters to exclude from the next attempt.
 */
export function locateRoleSentinels(
	printed: string,
	{ digits, nodes, paragraphStartSuffix }: RoleSentinels
): PrintedMarkdown & { ambiguous: Set<string> } {
	const offsets = new Map<AST.Node, number>();
	const paragraphStarts = new Map<AST.Node, number>();
	const ambiguous = new Set<string>();
	let text = '';
	let offset = 0;

	for (const match of printed.matchAll(
		new RegExp(
			`[${digits}]+${paragraphStartSuffix}?|${paragraphStartSuffix}`,
			'gu'
		)
	)) {
		const node = nodes.get(match[0]);
		const positions = match[0].endsWith(paragraphStartSuffix)
			? paragraphStarts
			: offsets;

		if (!node || positions.has(node)) {
			for (const character of match[0]) {
				ambiguous.add(character);
			}

			continue;
		}

		text += printed.slice(offset, match.index);
		offset = match.index + match[0].length;
		// Indentation can follow a fragment’s sentinel before its text.
		positions.set(
			node,
			text.length +
				(node.type === 'html'
					? /^[\t ]*/.exec(printed.slice(offset))![0].length
					: 0)
		);
	}

	return {
		ambiguous,
		offsets,
		paragraphStarts,
		text: text + printed.slice(offset),
	};
}

/**
 * Produces distinct markers even when only one character is available.
 */
function encodeSentinel(index: number, digits: ReadonlyArray<string>): string {
	let sentinel = '';

	for (
		let rest = index + 1;
		rest > 0;
		rest = Math.floor((rest - 1) / digits.length)
	) {
		sentinel = digits[(rest - 1) % digits.length]! + sentinel;
	}

	return sentinel;
}
