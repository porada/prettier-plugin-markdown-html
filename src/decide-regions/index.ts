import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import checkRegionAcceptance from '../check-region-acceptance/index.ts';
import decideCorrections, {
	findHTMLIgnoreTargets,
} from '../decide-corrections/index.ts';
import findDocumentRegions, {
	findEndFragment,
} from '../find-document-regions/index.ts';
import formatHTML, { findParseErrorLocation } from '../format-html/index.ts';
import readRawHTML from '../read-raw-html/index.ts';
import renderRegionHTML, {
	locateHTMLOffset,
} from '../render-region-html/index.ts';
import { isFormatterFailure } from '../report-error/index.ts';

// Why the plugin can’t preserve or verify a region’s layout in Markdown
type LayoutProblem =
	| {
			// The plugin’s layout error
			cause: unknown;
			kind: 'unsafe-layout';
			position: AST.Point;
	  }
	| {
			kind: 'changed-role';
			position: AST.Point;
	  }
	| {
			kind: 'moved-block';
			position: AST.Point;
	  }
	| {
			kind: 'open-block';
			position: AST.Point;
	  }
	| {
			kind: 'paragraph-block';
			position: AST.Point;
	  }
	| {
			kind: 'reindented-block';
			position: AST.Point;
	  }
	| {
			kind: 'split-block';
			position: AST.Point;
	  }
	| {
			kind: 'unmarkable';
			position: AST.Point;
	  };

export type RegionDecisions = {
	documentRegions: Regions.DocumentRegions;
	// Why each region was rejected during acceptance, formatting, or layout
	problems: Map<Regions.Region, Rejection>;
	// HTML nodes that corrections remove from the current layout: inline
	// fragments and HTML blocks left without content
	removedNodes: Set<AST.Node>;
};

export type Rejection = LayoutProblem | Regions.Problem;

// The innermost region that owns each fragment of a document’s regions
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

	const htmlIgnoreTargets = findHTMLIgnoreTargets(
		document,
		listRegions(decisions),
		corrections
	);

	// An HTML ignore directive reaches only its own HTML block, so a protected
	// element that continues past it crosses the protection
	for (const { element } of htmlIgnoreTargets) {
		const { fragment, position } = element.opening;

		if (findEndFragment(element) === fragment) {
			continue;
		}

		const region = findFragmentRegion(decisions, fragment);
		const existing = problems.get(region);

		// At the same source position, keep the existing reason
		if (!existing || comparePoints(position, existing.position) < 0) {
			problems.set(region, {
				element,
				kind: 'crossed-protection',
				position,
			});
		}
	}

	return decisions;
}

/**
 * Lists every region in source order, each before the regions nested in it.
 */
export function listRegions(decisions: RegionDecisions): Regions.Region[] {
	const regions: Regions.Region[] = [];

	const visit = (region: Regions.Region): void => {
		regions.push(region);

		for (const nested of region.regions) {
			visit(nested);
		}
	};

	for (const region of decisions.documentRegions.regions) {
		visit(region);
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

	const visit = (
		region: Regions.Region,
		isInRejectedRegion: boolean
	): void => {
		const isRejectedRegion =
			isInRejectedRegion || decisions.problems.has(region);

		if (isRejectedRegion) {
			nodes.push(...region.fragments.map(({ node }) => node));
		}

		for (const nested of region.regions) {
			visit(nested, isRejectedRegion);
		}
	};

	for (const region of decisions.documentRegions.regions) {
		visit(region, false);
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
 * Finds the innermost region whose source contains a point, among the given
 * regions and the regions nested in them.
 */
export function findRegionAt(
	regions: ReadonlyArray<Regions.Region>,
	point: Pick<AST.Point, 'column' | 'line'>
): Regions.Region | undefined {
	for (const region of regions) {
		const nodes = region.kind === 'block' ? region.nodes : [region.node];
		const start = nodes[0]!.position?.start;
		const end = nodes.at(-1)!.position?.end;

		if (
			start &&
			end &&
			comparePoints(start, point) <= 0 &&
			comparePoints(point, end) <= 0
		) {
			return findRegionAt(region.regions, point) ?? region;
		}
	}

	return undefined;
}

/**
 * Describes why a region’s formatting or layout failed. The error’s own
 * location in the original Markdown applies when it lies in the region.
 */
export function describeLayoutFailure(
	error: unknown,
	region: Regions.Region
): Rejection {
	const location = (error as { loc?: { start?: AST.Point } }).loc?.start;
	const position =
		location && findRegionAt([region], location)
			? { column: location.column, line: location.line }
			: region.position;

	return isFormatterFailure(error)
		? { cause: error.cause, kind: 'unformattable', position }
		: { cause: error, kind: 'unsafe-layout', position };
}

/**
 * Finds the first formatting failure, checking nested regions before their
 * parents. Uses the parser’s error location or the region’s start.
 */
export async function diagnoseFormatting(
	regions: ReadonlyArray<Regions.Region>,
	decisions: RegionDecisions,
	options: ParserOptions
): Promise<{ problem: Rejection; region: Regions.Region } | undefined> {
	const diagnose = async (
		region: Regions.Region
	): Promise<{ problem: Rejection; region: Regions.Region } | undefined> => {
		for (const nested of region.regions.filter((candidate) =>
			regions.includes(candidate)
		)) {
			const diagnosis = await diagnose(nested);

			if (diagnosis) {
				return diagnosis;
			}
		}

		const regionHTML = renderRegionHTML(
			region,
			decisions.documentRegions.corrections,
			(nested) => !decisions.problems.has(nested)
		);

		try {
			await formatHTML(regionHTML.html, options);
		} catch (error: unknown) {
			const location = await findParseErrorLocation(
				regionHTML.html,
				options
			);

			return {
				region,
				problem: {
					cause: (error as Error).cause,
					kind: 'unformattable',
					position:
						(location &&
							locateHTMLOffset(
								regionHTML,
								location,
								decisions.documentRegions.document
							)) ??
						region.position,
				},
			};
		}

		return undefined;
	};

	for (const region of regions.filter(
		({ parent }) => !parent || !regions.includes(parent)
	)) {
		const diagnosis = await diagnose(region);

		if (diagnosis) {
			return diagnosis;
		}
	}

	return undefined;
}

/**
 * Lists the outermost rejected regions in source order. A Markdown ignore
 * directive suppresses the notice if it protects the whole region.
 */
export function listNotices(
	decisions: RegionDecisions
): Array<{ problem: Rejection; region: Regions.Region }> {
	const notices: Array<{ problem: Rejection; region: Regions.Region }> = [];

	const visit = (region: Regions.Region): void => {
		const problem = decisions.problems.get(region);

		if (problem) {
			if (!region.isProtected) {
				notices.push({ region, problem });
			}

			return;
		}

		for (const nested of region.regions) {
			visit(nested);
		}
	};

	for (const region of decisions.documentRegions.regions) {
		visit(region);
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

		// A region comes before the regions nested in it, so the innermost region
		// that owns a fragment comes last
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

/**
 * Compares two points in source order.
 */
function comparePoints(
	a: Pick<AST.Point, 'column' | 'line'>,
	b: Pick<AST.Point, 'column' | 'line'>
): number {
	return a.line - b.line || a.column - b.column;
}
