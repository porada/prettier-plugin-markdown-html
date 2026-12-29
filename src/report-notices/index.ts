import type { Notice } from '../decide-regions/index.ts';
import { MAX_OPEN_ELEMENTS } from '../find-document-regions/index.ts';
import { MAX_MARKDOWN_DEPTH } from '../markdown-depth/index.ts';
import {
	describeFormatterError,
	describeRejectedRegion,
	reportRejectedRegion,
} from '../report-error/index.ts';

// List this many notices individually before summarizing the rest.
const MAX_LISTED_NOTICES = 5;

/**
 * Reports the regions that fall back to plain Prettier on standard error, in
 * source order. Only the first few appear individually, followed by a count of
 * the rest. When `PRETTIER_DEBUG` is set, the first rejection throws instead.
 */
export default function reportNotices(
	notices: ReadonlyArray<{ problem: Notice }>,
	{ filepath }: { filepath?: string }
): void {
	const [first] = notices;

	if (!first) {
		return;
	}

	if (
		(globalThis as { process?: { env?: Record<string, unknown> } }).process
			?.env?.PRETTIER_DEBUG
	) {
		reportRejectedRegion(describeProblem(first.problem));
	}

	for (const { problem } of notices.slice(0, MAX_LISTED_NOTICES)) {
		// Notices go to standard error, as Prettier’s own warnings do.
		/* oxlint-disable-next-line eslint/no-console */
		console.warn(
			describeRejectedRegion(describeProblem(problem), filepath)
		);
	}

	const remaining = notices.length - MAX_LISTED_NOTICES;

	if (remaining > 0) {
		/* oxlint-disable-next-line eslint/no-console */
		console.warn(
			describeRejectedRegion(
				{
					reason: `${remaining} more ${remaining === 1 ? 'region' : 'regions'}`,
				},
				filepath
			)
		);
	}
}

/**
 * Describes why a region falls back to plain Prettier and where the problem
 * occurred in the Markdown source.
 */
function describeProblem(problem: Notice): {
	cause?: unknown;
	position: Notice['position'];
	reason: string;
	vendorMessage?: string;
} {
	const { position } = problem;

	switch (problem.kind) {
		case 'input':
			return {
				position,
				reason:
					problem.unmatchedTag &&
					!/[`\p{C}\p{Z}]/u.test(problem.unmatchedTag)
						? `No matching closing tag for \`<${problem.unmatchedTag}>\` in this Markdown container’s HTML blocks`
						: 'The plugin can’t format this markup in its Markdown context',
			};

		case 'nesting':
			return {
				position,
				reason: `The Markdown syntax tree is more than ${MAX_MARKDOWN_DEPTH} levels deep`,
			};

		case 'open-elements':
			return {
				position,
				reason: `More than ${MAX_OPEN_ELEMENTS} HTML elements remain open after this block`,
			};

		case 'unformattable':
			return {
				cause: problem.cause,
				position,
				reason: 'Prettier couldn’t format the HTML',
				vendorMessage: describeFormatterError(problem.cause),
			};

		case 'unsafe-layout':
			return {
				cause: problem.cause,
				position,
				reason: 'The plugin couldn’t verify the formatted Markdown layout',
			};
	}
}
