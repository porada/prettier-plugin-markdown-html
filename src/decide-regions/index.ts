import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.d.ts';
import checkRegionAcceptance from '../check-region-acceptance/index.ts';
import findDocumentRegions, {
	walkRegions,
} from '../find-document-regions/index.ts';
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

export type LayoutRejections = Array<{
	problem: LayoutRejection;
	region: Regions.Region;
}>;

// The Markdown tree exceeds the depth limit for HTML formatting.
export type NestingProblem = {
	kind: 'nesting';
	position: AST.Point | undefined;
};

export type RegionDecisions = Regions.DocumentRegions & {
	// The flat list includes nested regions, each following its parent.
	allRegions: ReadonlyArray<Regions.Region>;
	// Each entry gives the reason a region was rejected during acceptance,
	// formatting, or layout.
	problems: Map<Regions.Region, Rejection>;
};

type Rejection = Notice | Regions.Suppression;

export type Notice = LayoutProblem | NestingProblem | Regions.Problem;

export type LayoutDecisions = RegionDecisions & {
	blockFragments: ReadonlySet<AST.Node>;
	checkedFragments: ReadonlyArray<Regions.Fragment>;
	rejectedNodes: ReadonlySet<AST.Node>;
	rejectedRegions: ReadonlySet<Regions.Region>;
};

/**
 * Divides the Markdown tree into regions and decides which can be formatted.
 */
export default async function decideRegions(
	root: AST.RootNode,
	options: ParserOptions
): Promise<RegionDecisions> {
	const document = readRawHTML(root, options.originalText ?? '');
	const documentRegions = await findDocumentRegions(document);
	return {
		...documentRegions,
		...(await checkRegionAcceptance(documentRegions)),
	};
}

/**
 * Checks whether ignore directives silence a rejection. An ordinary region
 * needs full protection, a `prettier-ignore` comment in its own HTML, or only
 * ignore directives. Unless fully protected, an extended rejection needs each
 * outermost region it covers to qualify separately.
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

		if (hasFormattableHTML(current)) {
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
	return joinedRegions.every(
		(joined) =>
			joined.isProtected ||
			findEmbeddedIgnore(joined) !== undefined ||
			joined.fragments.every(
				({ node }) => getIgnoreCommentKind(node) !== undefined
			)
	);
}

/**
 * Checks this region and its descendants for HTML beyond ignore directives.
 */
function hasFormattableHTML(region: Regions.Region): boolean {
	for (const current of walkRegions([region])) {
		if (
			current.fragments.some(
				({ node }) => getIgnoreCommentKind(node) === undefined
			)
		) {
			return true;
		}
	}

	return false;
}

/**
 * Selects fragments for each layout attempt as more regions are rejected.
 * Protected blocks still contribute to their container’s layout.
 */
export function prepareLayout(decisions: RegionDecisions): LayoutDecisions {
	const rejectedRegions = new Set(decisions.problems.keys());

	for (const region of rejectedRegions) {
		for (const nested of region.regions) {
			rejectedRegions.add(nested);
		}
	}

	const rejectedNodes = new Set<AST.Node>();
	const blockFragments = new Set<AST.Node>();
	const checkedFragments: Regions.Fragment[] = [];

	for (const fragment of decisions.document.fragments) {
		if (rejectedRegions.has(decisions.owners.get(fragment)!)) {
			rejectedNodes.add(fragment.node);
			continue;
		}

		if (fragment.isBlock) {
			blockFragments.add(fragment.node);
		}

		if (!fragment.protection) {
			checkedFragments.push(fragment);
		}
	}

	return {
		...decisions,
		blockFragments,
		checkedFragments,
		rejectedNodes,
		rejectedRegions,
	};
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

	for (const region of walkRegions(decisions.regions, decisions.problems)) {
		const rejection = decisions.problems.get(region);

		if (rejection && !isSilenced(region)) {
			notices.push({
				region,
				problem:
					rejection.kind === 'embedded-ignore'
						? { kind: 'input', position: region.position }
						: rejection,
			});
		}
	}
	return notices;
}
