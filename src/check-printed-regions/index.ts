import type { ParserOptions } from 'prettier';
import type {
	LayoutDecisions,
	LayoutRejections,
} from '../decide-regions/index.ts';
import type { AST } from '../types/index.ts';
import type { RoleSentinels } from './printed-fragments/index.ts';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import {
	createRoleSentinels,
	findChangedBlocks,
	findChangedRoles,
	indexTrial,
	listUnmarkableRegions,
	locateRoleSentinels,
} from './printed-fragments/index.ts';

export type TrialPrinter = (
	root: AST.RootNode,
	sentinels: RoleSentinels
) => Promise<string>;

/**
 * Checks the trial print for changes to HTML block layout and inline roles.
 */
export default async function checkPrintedRegions(
	root: AST.RootNode,
	decisions: LayoutDecisions,
	options: ParserOptions,
	print: TrialPrinter,
	checkListWidths: (
		root: AST.RootNode,
		printed: ReturnType<typeof locateRoleSentinels>,
		inlineStarts: ReturnType<typeof indexTrial>['inlineStarts']
	) => Promise<LayoutRejections>
): Promise<LayoutRejections> {
	// Exclude characters that also appear outside sentinels in the trial print.
	const excluded = new Set<string>();
	let printed: ReturnType<typeof locateRoleSentinels>;

	// Each ambiguous trial print excludes at least one more character.
	for (;;) {
		const sentinels = createRoleSentinels(decisions, excluded);

		// Without sentinels, the affected regions fall back to plain Prettier.
		// Print first so Prettier can report its own error if printing fails.
		if (sentinels.markers.size === 0) {
			await print(root, sentinels);

			return listUnmarkableRegions(decisions);
		}

		printed = locateRoleSentinels(await print(root, sentinels), sentinels);

		if (printed.ambiguous.size === 0) {
			break;
		}

		for (const character of printed.ambiguous) {
			excluded.add(character);
		}
	}

	// The Markdown parser strips a leading byte order mark. Its offsets would
	// no longer match the markers or the text used to measure list widths.
	if (printed.text.startsWith('\uFEFF')) {
		return listUnmarkableRegions(decisions);
	}

	const formattedRoot = (await markdownParsers[
		options.parser === 'remark' ? 'remark' : 'markdown'
	].parse(printed.text, {
		originalText: '',
	} as ParserOptions)) as AST.RootNode;
	const trial = indexTrial(
		formattedRoot,
		decisions.document.source,
		printed.text
	);
	const changedBlocks = findChangedBlocks(decisions, trial, printed);

	// Check roles on the next pass. A changed block can absorb later fragments.
	if (changedBlocks.length > 0) {
		return changedBlocks;
	}

	const changes = findChangedRoles(decisions, trial, printed);

	return changes.length > 0
		? changes
		: checkListWidths(formattedRoot, printed, trial.inlineStarts);
}
