import type { AST, Regions } from '../types/index.ts';
import { locateFragmentOffset } from '../read-raw-html/index.ts';

// Segments map the copied parts of a region’s HTML back to their fragments.
type RegionHTML = { html: string; segments: Segment[] };

// Each segment represents text copied from one fragment into the region’s HTML.
type Segment = {
	fragment: Regions.Fragment;
	// This offset is relative to the start of the region’s HTML.
	start: number;
};

/**
 * Builds the region’s HTML inside its open ancestors. Includes accepted nested
 * blocks in the same container and maps copied text back to its source.
 */
export default function renderRegionHTML(region: Regions.Region): RegionHTML {
	const segments: Segment[] = [];
	let html = region.ancestors
		.map(({ opening }) => `<${opening.sourceName}>`)
		.join('');

	for (const [index, fragment] of listFragments(region).entries()) {
		if (index > 0 && region.kind === 'block') {
			html += '\n';
		}

		segments.push({
			fragment,
			start: html.length,
		});
		html += fragment.source;
	}

	return { html, segments };
}

/**
 * Maps a line and column in a region’s HTML back to the Markdown source.
 * Outside copied HTML, uses the nearest earlier segment, or the first segment
 * for leading context. Returns `undefined` if the HTML copies no fragment.
 */
export function locateHTMLOffset(
	{ html, segments }: RegionHTML,
	{ column, line }: { column: number; line: number },
	document: Regions.Document
): AST.Point | undefined {
	const offset =
		html
			.split('\n')
			.slice(0, line - 1)
			.reduce((total, text) => total + text.length + 1, 0) +
		column -
		1;
	const segment =
		segments.findLast((candidate) => candidate.start <= offset) ??
		segments[0];

	if (!segment) {
		return undefined;
	}

	return locateFragmentOffset(
		document,
		segment.fragment,
		Math.min(
			Math.max(offset - segment.start, 0),
			segment.fragment.source.length
		)
	);
}

/**
 * Lists a region’s fragments in source order, including accepted nested HTML
 * blocks in the same container.
 */
function listFragments(region: Regions.Region): Regions.Fragment[] {
	if (region.kind === 'inline' || region.regions.length === 0) {
		return region.fragments;
	}

	const pending = [region];

	// Nested regions can be thousands deep, so collect them without recursion.
	for (const current of pending) {
		for (const nested of current.regions) {
			if (
				nested.kind === 'block' &&
				nested.container === region.container &&
				!nested.problem
			) {
				pending.push(nested);
			}
		}
	}

	return pending
		.flatMap((block) => block.fragments)
		.toSorted((a, b) => a.index - b.index);
}
