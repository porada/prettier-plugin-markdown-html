import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import checkRegionAcceptance from '../check-region-acceptance/index.ts';
import decideCorrections from '../decide-corrections/index.ts';
import findDocumentRegions from '../find-document-regions/index.ts';
import {
	findEmbeddedIgnore,
	getIgnoreCommentKind,
} from '../markdown-ignore/index.ts';
import readRawHTML from '../read-raw-html/index.ts';
import { isFormatterFailure } from '../report-error/index.ts';

export type LayoutProblem = {
	cause?: unknown;
	kind: 'unsafe-layout';
	position: AST.Point;
};

export type LayoutRejection =
	Extract<Regions.Problem, { kind: 'unformattable' }> | LayoutProblem;

// The Markdown tree exceeds the depth limit for HTML formatting.
export type NestingProblem = {
	kind: 'nesting';
	position: AST.Point | undefined;
};

export type RegionDecisions = {
	documentRegions: Regions.DocumentRegions;
	// Each entry gives the reason a region was rejected during acceptance,
	// formatting, or layout.
	problems: Map<Regions.Region, Rejection>;
	// This set holds the inline fragments and HTML blocks that corrections
	// emptied and removed from the current layout.
	removedNodes: Set<AST.Node>;
};

export type Rejection = Notice | Regions.Suppression;

export type Notice = LayoutProblem | NestingProblem | Regions.Problem;

// Map each fragment to the innermost region that owns it.
const fragmentOwners = new WeakMap<
	Regions.DocumentRegions,
	ReadonlyMap<Regions.Fragment, Regions.Region>
>();

/**
 * Divides the Markdown tree into regions and decides which can be formatted.
 */
export default async function decideRegions(
	root: AST.RootNode,
	options: ParserOptions
): Promise<RegionDecisions> {
	const document = readRawHTML(root, options.originalText ?? '');
	const corrections = await decideCorrections(document);
	const documentRegions = await findDocumentRegions(document, corrections);
	const verdicts = await checkRegionAcceptance(documentRegions);
	const problems = new Map<Regions.Region, Rejection>();
	const decisions: RegionDecisions = {
		documentRegions,
		problems,
		removedNodes: new Set(),
	};

	for (const [region, verdict] of verdicts) {
		if (!verdict.isAccepted) {
			problems.set(region, verdict.problem);
		}
	}

	return decisions;
}

/**
 * Checks whether any outermost region warrants a notice when the Markdown tree
 * exceeds the depth limit. Ignore directives can suppress the notice.
 */
export async function hasUnprotectedRegion(
	root: AST.RootNode,
	source: string
): Promise<boolean> {
	const document = readRawHTML(root, source);
	// Skip enclosed containers to keep the HTML passed to tag matching shallow.
	// Revisit any container that a closing tag correction exposes.
	const uncovered = new Set<Regions.Container>();

	for (;;) {
		const readWithoutCorrections = new Set<Regions.Container>();
		const corrections = await decideCorrections(
			document,
			(container, isEnclosed) => {
				const isRead = !isEnclosed || uncovered.has(container);

				if (isRead) {
					readWithoutCorrections.add(container);
				}

				return isRead;
			}
		);
		const read = new Set<Regions.Container>();
		const { regions } = await findDocumentRegions(
			document,
			corrections,
			(container, isEnclosed) => {
				if (!isEnclosed) {
					read.add(container);
				}

				return !isEnclosed;
			}
		);

		// Both reads find the same containers when no closing tags change.
		const newlyUncovered = corrections.closingTags?.size
			? [...read].filter(
					(container) => !readWithoutCorrections.has(container)
				)
			: [];

		if (newlyUncovered.length === 0) {
			return regions.some(
				(region) =>
					!region.isProtected &&
					!findEmbeddedIgnore(region) &&
					hasFormattableHTML(region)
			);
		}

		for (const container of newlyUncovered) {
			uncovered.add(container);
		}
	}
}

/**
 * Checks this region and its descendants for HTML beyond ignore directives.
 */
function hasFormattableHTML(region: Regions.Region): boolean {
	const pending = [region];

	for (const current of pending) {
		if (
			current.fragments.some(
				({ node }) => getIgnoreCommentKind(node) === undefined
			)
		) {
			return true;
		}

		for (const nested of current.regions) {
			pending.push(nested);
		}
	}

	return false;
}

/**
 * Lists every region in source order, each before the regions nested in it.
 */
export function listRegions(decisions: RegionDecisions): Regions.Region[] {
	const regions: Regions.Region[] = [];
	const pending = decisions.documentRegions.regions.toReversed();

	for (let region = pending.pop(); region; region = pending.pop()) {
		regions.push(region);

		for (const nested of region.regions.toReversed()) {
			pending.push(nested);
		}
	}

	return regions;
}

/**
 * Checks whether this region or any enclosing region was rejected.
 */
export function isRejected(
	decisions: RegionDecisions,
	region: Regions.Region
): boolean {
	for (
		let current: Regions.Region | undefined = region;
		current;
		current = current.parent
	) {
		if (decisions.problems.has(current)) {
			return true;
		}
	}

	return false;
}

/**
 * Lists HTML nodes in rejected regions and their descendants in source order.
 */
export function listRejectedNodes(decisions: RegionDecisions): Set<AST.Node> {
	const nodes: AST.Node[] = [];
	const pending = decisions.documentRegions.regions
		.toReversed()
		.map((region) => ({ isInRejectedRegion: false, region }));

	for (let entry = pending.pop(); entry; entry = pending.pop()) {
		const { isInRejectedRegion, region } = entry;
		const isRejectedRegion =
			isInRejectedRegion || decisions.problems.has(region);

		if (isRejectedRegion) {
			// A region can hold more fragments than `push` accepts in one call.
			for (const { node } of region.fragments) {
				nodes.push(node);
			}
		}

		for (const nested of region.regions.toReversed()) {
			pending.push({
				isInRejectedRegion: isRejectedRegion,
				region: nested,
			});
		}
	}

	return new Set(
		nodes.toSorted(
			(a, b) =>
				/* v8 ignore start -- @preserve */
				(a.position?.start.offset ?? 0) -
				(b.position?.start.offset ?? 0)
			/* v8 ignore stop -- @preserve */
		)
	);
}

/**
 * Lists enclosing raw element names from outermost to innermost.
 */
export function listContainerAncestors(
	decisions: RegionDecisions,
	containerNode: AST.Node
): string[] {
	const region = listRegions(decisions).find(
		({ container }) => container.node === containerNode
	);

	return (region?.ancestors ?? [])
		.filter(
			({ opening }) => opening.fragment.container !== region!.container
		)
		.map(({ opening }) => opening.name);
}

/**
 * Records a layout failure and its cause. For formatter errors in the affected
 * inline region, uses the tag’s original Markdown position when available.
 */
export function describeLayoutFailure(
	error: unknown,
	position: AST.Point,
	useFormatterPosition = false
): LayoutRejection {
	return isFormatterFailure(error)
		? {
				cause: error.cause,
				kind: 'unformattable',
				position:
					(useFormatterPosition ? error.loc?.start : undefined) ??
					position,
			}
		: { cause: error, kind: 'unsafe-layout', position };
}

/**
 * Lists notices from outermost rejected regions. Embedded ignore comments and
 * Markdown directives that protect the whole region suppress notices.
 */
export function listNotices(
	decisions: RegionDecisions
): Array<{ problem: Notice; region: Regions.Region }> {
	const notices: Array<{ problem: Notice; region: Regions.Region }> = [];
	const pending = decisions.documentRegions.regions.toReversed();

	for (let region = pending.pop(); region; region = pending.pop()) {
		const problem = decisions.problems.get(region);

		if (problem) {
			if (problem.kind !== 'embedded-ignore' && !region.isProtected) {
				notices.push({ region, problem });
			}

			continue;
		}

		for (const nested of region.regions.toReversed()) {
			pending.push(nested);
		}
	}

	return notices;
}

/**
 * Finds the innermost region that holds a fragment.
 */
export function findFragmentRegion(
	decisions: RegionDecisions,
	fragment: Regions.Fragment
): Regions.Region {
	let owners = fragmentOwners.get(decisions.documentRegions);

	if (!owners) {
		const map = new Map<Regions.Fragment, Regions.Region>();

		// Parents come first, so a fragment’s innermost owner is recorded last.
		for (const region of listRegions(decisions)) {
			for (const owned of region.fragments) {
				map.set(owned, region);
			}
		}

		owners = map;
		fragmentOwners.set(decisions.documentRegions, map);
	}

	return owners.get(fragment)!;
}
