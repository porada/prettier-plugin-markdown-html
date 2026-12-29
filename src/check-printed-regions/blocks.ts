import type {
	LayoutDecisions,
	LayoutRejections,
} from '../decide-regions/index.ts';
import type { HTMLLocation } from '../read-raw-html/index.ts';
import type { AST, Regions } from '../types/index.ts';
import type { Changes, Trial } from './trial.ts';
import { isVerbatimComment } from '../format-html/index.ts';
import { isVoidTag } from '../html-tags/index.ts';
import { endsInContinuingBlock } from '../markdown-html-blocks/index.ts';
import scanRawHTML from '../scan-raw-html/index.ts';
import { describeChanges } from './trial.ts';

/**
 * Finds accepted regions whose HTML blocks change in the trial print. Includes
 * enclosing regions where moved or newly exposed tags can change which tags
 * pair on the next pass.
 */
export function findChangedBlocks(
	decisions: LayoutDecisions,
	{ blocks, offsets, printedContinuations, sourceContinuations, text }: Trial
): LayoutRejections {
	const absorbedAfter = new Map<AST.Node, number>();
	const changes: Changes = new Map();
	// Distinct block quotes or list items can have the same container type.
	const containers = new Map<Regions.Region, Regions.Container>();
	let nextBlock = 0;
	const protectedBlocks: string[] = [];

	for (const fragment of decisions.document.fragments) {
		if (!fragment.isBlock) {
			continue;
		}

		// Protected blocks keep their source text and have no markers.
		if (fragment.protection) {
			protectedBlocks.push(fragment.node.value);
			continue;
		}

		const region = fragment.region!;
		const rejected = region.isRejected;

		if (rejected && !region.parent) {
			continue;
		}

		const offset = offsets.get(fragment.node);

		if (offset === undefined) {
			if (!rejected && !changes.has(region)) {
				changes.set(region, fragment);
			}
			continue;
		}

		const index = blocks.findIndex(
			({ node }) =>
				node.position!.start.offset! <= offset &&
				offset < node.position!.end.offset!
		);
		const first = blocks[index];

		// Prettier can expose a tag in Markdown text, even beside an inline tag
		// that already has a marker. Check intervening blocks while their
		// container is still open.
		let protectedIndex = 0;
		const exposed =
			index > nextBlock &&
			(region.parent !== undefined || fragment !== region.fragments[0]) &&
			blocks.slice(nextBlock, index).some(({ container, node }) => {
				// A new tag can merge with the start of an ignore range.
				if (node.value === protectedBlocks[protectedIndex]) {
					protectedIndex++;
					return false;
				}

				return (
					container.node.position!.end.offset! > offset &&
					hasUnpairedTags(node.value)
				);
			});

		// A tag before the first marker can pair with the enclosing element’s
		// closing tag, even if all tags in the merged block pair up.
		let moved = false;

		if (rejected && first && index >= nextBlock) {
			const prefix = text.slice(
				first.node.position!.start.offset,
				offset
			);
			moved =
				(/[^\t ]/.test(prefix) ||
					!sameContainers(fragment.container, first.container)) &&
				(hasUnpairedTags(prefix) || hasUnpairedTags(first.node.value));
		}

		if (first) {
			nextBlock = index + 1;
			protectedBlocks.length = 0;
		}

		if (exposed || moved) {
			// Reject the outermost region to avoid a retry for each parent.
			let outermost = region;

			while (outermost.parent) {
				outermost = outermost.parent;
			}

			if (!outermost.isRejected && !changes.has(outermost)) {
				changes.set(outermost, fragment);
			}
			continue;
		}

		if (rejected) {
			continue;
		}

		// Each line of the fragment occupies one line in the trial print.
		const lines = fragment.node.value.split('\n');
		let end = offset - 1;

		for (
			let line = 0;
			line < lines.length && end < text.length;
			line += 1
		) {
			const lineEnd = text.indexOf('\n', end + 1);

			end =
				lineEnd === -1
					? /* v8 ignore next -- @preserve */ text.length
					: lineEnd;
		}

		// The fragment’s own role becomes visible on the next trial, after the
		// block that absorbed it falls back.
		if (
			first &&
			offset > (absorbedAfter.get(first.node) ?? Number.POSITIVE_INFINITY)
		) {
			continue;
		}

		const last = blocks.find(
			({ node }) =>
				node.position!.start.offset! < end &&
				end <= node.position!.end.offset!
		);
		// The parsed block can include the line feed that ends this fragment.
		const extendsPastFragment =
			last !== undefined && last.node.position!.end.offset! > end + 1;

		// Defer checks on absorbed fragments even if an earlier problem already
		// requires this region to fall back.
		if (extendsPastFragment) {
			absorbedAfter.set(last.node, end);
		}

		if (changes.has(region)) {
			continue;
		}

		const previous = containers.get(region);

		if (
			!first ||
			first !== last ||
			sourceContinuations.has(fragment.node.position!.start.line) ||
			printedContinuations.has(first.node.position!.start.line) ||
			(previous !== undefined && previous !== first.container) ||
			extendsPastFragment ||
			!matchesBlock(
				first,
				fragment,
				lines,
				text.slice(first.node.position!.start.offset, offset)
			)
		) {
			changes.set(region, fragment);
		} else {
			containers.set(region, first.container);
		}
	}

	return describeChanges(decisions.document, changes);
}

/**
 * Checks whether tags in a printed block might pair with tags outside it.
 */
function hasUnpairedTags(html: string): boolean {
	const open: string[] = [];
	const { state, tokens } = scanRawHTML(html);

	for (const token of tokens) {
		if (token.kind === 'opening-tag' && !isVoidTag(token.name)) {
			open.push(token.name);
		} else if (token.kind === 'closing-tag' && open.pop() !== token.name) {
			return true;
		}
	}

	return state !== undefined || open.length > 0;
}

/**
 * Checks that the fragment starts on the block’s first line and keeps its
 * container and text. The `display` directive must also match unless the
 * fragment starts with a closing tag or is a verbatim comment. An open block
 * needs a blank line before the next sibling.
 */
function matchesBlock(
	block: HTMLLocation,
	fragment: Regions.Fragment,
	lines: string[],
	prefix: string
): boolean {
	const { container, index, node } = block;

	if (
		!sameContainers(fragment.container, container) ||
		(fragment.tokens[0]?.kind !== 'closing-tag' &&
			getDisplayDirective(fragment) !== getDisplayDirective(block) &&
			!isVerbatimComment(fragment.source)) ||
		prefix.includes('\n')
	) {
		return false;
	}

	const parsed = node.value.split('\n');
	const next = container.node.children[index + 1];
	return (
		lines.every((line, i) => parsed[i]?.trimEnd() === line.trimEnd()) &&
		!(
			endsInContinuingBlock(fragment.node.value) &&
			next?.position?.start.line === node.position!.end.line + 1
		)
	);
}

/**
 * Returns the preceding comment’s `display` value, if any. A directive that
 * leaves a paragraph or list item can affect the next block.
 */
function getDisplayDirective({
	container,
	index,
}: HTMLLocation): string | undefined {
	const previous = container.node.children[index - 1];

	return previous?.type === 'html'
		? /^\s*<!--\s*display:\s*([a-z]+)\s*-->\s*$/.exec(previous.value!)?.[1]
		: undefined;
}

/**
 * Compares container types from the inside out. Only roots lack parents.
 */
function sameContainers(
	source: Regions.Container,
	trial: Regions.Container
): boolean {
	return (
		source.kind === trial.kind &&
		(!source.parent || sameContainers(source.parent, trial.parent!))
	);
}
