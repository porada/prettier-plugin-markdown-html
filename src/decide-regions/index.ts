import type { ParserOptions } from 'prettier';
import type { AST, Regions } from '../types/index.ts';
import checkRegionAcceptance from '../check-region-acceptance/index.ts';
import findDocumentRegions, {
	walkRegions,
} from '../find-document-regions/index.ts';
import {
	findEmbeddedIgnore,
	getIgnoreCommentKind,
} from '../markdown-ignore/index.ts';
import readRawHTML from '../read-raw-html/index.ts';
import { getFormatterFailure } from '../report-error/index.ts';

export type LayoutProblem = Extract<Regions.Problem, { kind: 'unsafe-layout' }>;

type LayoutRejection =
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
};

export type Notice = NestingProblem | Regions.Problem;

export type LayoutDecisions = RegionDecisions & {
	blockFragments: ReadonlyMap<AST.Node, Regions.Region>;
	checkedFragments: ReadonlyArray<Regions.Fragment>;
	rejectedNodes: ReadonlySet<AST.Node>;
};

/**
 * Divides the Markdown tree into regions and decides which can be formatted.
 */
export default async function decideRegions(
	root: AST.RootNode,
	options: ParserOptions
): Promise<RegionDecisions> {
	const document = readRawHTML(root, options.originalText);
	const documentRegions = await findDocumentRegions(document);
	return {
		...documentRegions,
		allRegions: await checkRegionAcceptance(documentRegions),
	};
}

/**
 * Checks whether ignore directives silence a rejection. An ordinary region
 * needs full protection, a `prettier-ignore` comment in its own HTML, or only
 * ignore directives. Unless fully protected, an extended rejection needs each
 * outermost region it covers to qualify separately.
 */
function isSilenced(region: Regions.Region): boolean {
	const pending: Array<Regions.JoinedRegion | Regions.Region> = [region];

	for (const current of pending) {
		if (current.isProtected) {
			continue;
		}

		if ('joinedRegions' in current && current.joinedRegions) {
			for (const joined of current.joinedRegions) {
				pending.push(joined);
			}

			for (const later of current.laterRegions!) {
				pending.push(later);
			}
			continue;
		}

		if (findEmbeddedIgnore(current)) {
			continue;
		}

		const regions =
			'regions' in current ? walkRegions([current]) : [current];

		for (const { fragments } of regions) {
			if (
				fragments.some(
					({ node }) => getIgnoreCommentKind(node) === undefined
				)
			) {
				return false;
			}
		}
	}

	return true;
}

/**
 * Selects fragments for each layout attempt as more regions are rejected.
 * Protected blocks still contribute to their container’s layout.
 */
export function prepareLayout(decisions: RegionDecisions): LayoutDecisions {
	// Parents precede children, so one pass propagates each rejection.
	for (const region of decisions.allRegions) {
		region.isRejected =
			region.problem !== undefined || region.parent?.isRejected === true;
	}

	const rejectedNodes = new Set<AST.Node>();
	const blockFragments = new Map<AST.Node, Regions.Region>();
	const checkedFragments: Regions.Fragment[] = [];

	for (const fragment of decisions.document.fragments) {
		const region = fragment.region!;

		if (region.isRejected) {
			rejectedNodes.add(fragment.node);
			continue;
		}

		if (fragment.isBlock) {
			blockFragments.set(fragment.node, region);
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
	};
}

/**
 * Records layout failures and returns whether to retry. If all affected regions
 * already have problems, the rest fall back to plain Prettier.
 */
export function applyRejections(
	regions: ReadonlyArray<Regions.Region>,
	rejections: LayoutRejections
): boolean {
	if (rejections.some(({ region }) => !region.problem)) {
		for (const { problem, region } of rejections) {
			region.problem = problem;
		}
		return true;
	}

	let changed = false;

	for (const region of regions) {
		if (!region.problem) {
			region.problem = {
				...rejections[0]!.problem,
				position: region.position,
			};
			changed = true;
		}
	}
	return changed;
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
	const failure = getFormatterFailure(error);

	if (!failure) {
		return { cause: error, kind: 'unsafe-layout', position };
	}

	return {
		cause: failure.cause,
		kind: 'unformattable',
		position: useFormatterPosition
			? (failure.loc?.start ?? position)
			: position,
	};
}

/**
 * Lists notices from outermost rejected regions that aren’t silenced.
 */
export function listNotices(
	decisions: RegionDecisions
): Array<{ problem: Notice; region: Regions.Region }> {
	const notices: Array<{ problem: Notice; region: Regions.Region }> = [];

	for (const region of walkRegions(decisions.regions, true)) {
		const rejection = region.problem;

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
