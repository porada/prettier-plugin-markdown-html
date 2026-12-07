import type { ParserOptions } from 'prettier';
import type { ContainerFilter } from '../find-document-regions/index.ts';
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

// Record whether every region that an extended rejection joins is silenced.
const joinedSilences = new WeakMap<
	ReadonlyArray<Regions.JoinedRegion>,
	boolean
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
	// Limit tag matching to containers that could affect the depth notice.
	// Revisit containers exposed by a closing tag correction.
	const uncovered = new Set<Regions.Container>();

	for (;;) {
		const readWithoutCorrections = new Set<Regions.Container>();
		const isUndecidedWithoutCorrections = createUndecidedFilter();
		const corrections = await decideCorrections(
			document,
			(container, enclosing) => {
				const isRead =
					isUndecidedWithoutCorrections(container, enclosing) ||
					uncovered.has(container);

				if (isRead) {
					readWithoutCorrections.add(container);
				}

				return isRead;
			}
		);
		const read = new Set<Regions.Container>();
		const isUndecided = createUndecidedFilter();
		const { regions } = await findDocumentRegions(
			document,
			corrections,
			(container, enclosing) => {
				const isRead = isUndecided(container, enclosing);

				if (isRead) {
					read.add(container);
				}

				return isRead;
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
				(region) => !isSilenced(region) && hasFormattableHTML(region)
			);
		}

		for (const container of newlyUncovered) {
			uncovered.add(container);
		}
	}
}

/**
 * Creates a filter for the depth notice. An ordinary region decides the notice
 * for its descendants. Within an extended rejection, check containers outside
 * the joined regions only when all joined regions are silent.
 */
function createUndecidedFilter(): ContainerFilter {
	const isUndecided = new Map<Regions.Container, boolean>();
	// Containers arrive in source order, so the search can resume at the last
	// joined region it reached.
	const nextJoinedRegions = new Map<
		ReadonlyArray<Regions.JoinedRegion>,
		number
	>();

	const isOutsideJoinedRegions = (
		joinedRegions: ReadonlyArray<Regions.JoinedRegion>,
		index: number
	): boolean => {
		let next = nextJoinedRegions.get(joinedRegions) ?? 0;

		while (
			next < joinedRegions.length &&
			joinedRegions[next]!.lastIndex < index
		) {
			next++;
		}

		nextJoinedRegions.set(joinedRegions, next);

		return (
			next === joinedRegions.length ||
			index < joinedRegions[next]!.firstIndex
		);
	};

	return (container, enclosing) => {
		// Only the document root has no parent, and it’s always read.
		const isParentUndecided = isUndecided.get(container.parent!) ?? true;
		let result = isParentUndecided;

		// An enclosing region from an outer container leaves this container
		// with its parent’s status.
		if (enclosing && enclosing.container === container.parent) {
			const { joinedRegions } = enclosing;

			result &&=
				joinedRegions !== undefined &&
				areJoinedRegionsSilenced(joinedRegions) &&
				isOutsideJoinedRegions(joinedRegions, container.index!);
		}

		isUndecided.set(container, result);

		return result;
	};
}

/**
 * Checks whether ignore directives silence a rejection. An ordinary region
 * needs full protection or a `prettier-ignore` comment in its own HTML. Unless
 * fully protected, an extended rejection needs each outermost region it covers
 * to qualify separately or contain only ignore directives.
 */
function isSilenced(region: Regions.Region): boolean {
	const pending = [region];

	for (const current of pending) {
		if (current.isProtected) {
			continue;
		}

		if (current.kind === 'block' && current.joinedRegions) {
			if (!areJoinedRegionsSilenced(current.joinedRegions)) {
				return false;
			}

			for (const later of current.laterRegions!) {
				pending.push(later);
			}

			continue;
		}

		if (findEmbeddedIgnore(current)) {
			continue;
		}

		if (current === region || hasFormattableHTML(current)) {
			return false;
		}
	}

	return true;
}

/**
 * Checks whether each joined region is fully protected, has an embedded
 * `prettier-ignore` comment, or contains only ignore directives.
 */
function areJoinedRegionsSilenced(
	joinedRegions: ReadonlyArray<Regions.JoinedRegion>
): boolean {
	let areSilenced = joinedSilences.get(joinedRegions);

	if (areSilenced === undefined) {
		areSilenced = joinedRegions.every(
			(joined) =>
				joined.isProtected ||
				findEmbeddedIgnore(joined) !== undefined ||
				joined.fragments.every(
					({ node }) => getIgnoreCommentKind(node) !== undefined
				)
		);
		joinedSilences.set(joinedRegions, areSilenced);
	}

	return areSilenced;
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
 * Lists notices from outermost rejected regions that aren’t silenced.
 */
export function listNotices(
	decisions: RegionDecisions
): Array<{ problem: Notice; region: Regions.Region }> {
	const notices: Array<{ problem: Notice; region: Regions.Region }> = [];
	const pending = decisions.documentRegions.regions.toReversed();

	for (let region = pending.pop(); region; region = pending.pop()) {
		const rejection = decisions.problems.get(region);

		if (rejection) {
			// An extended rejection can still warrant a notice when an embedded
			// ignore comment silences only part of it.
			if (!isSilenced(region)) {
				notices.push({
					region,
					problem:
						rejection.kind === 'embedded-ignore'
							? { kind: 'input', position: region.position }
							: rejection,
				});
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
