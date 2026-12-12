import type { ParserOptions } from 'prettier';
import type {
	LayoutDecisions,
	LayoutProblem,
} from '../decide-regions/index.ts';
import type { AST, Regions } from '../types/index.d.ts';
import type { RoleSentinels } from './printed-fragments/index.ts';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import {
	createRoleSentinels,
	findChangedBlocks,
	findChangedRoles,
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
		printed: ReturnType<typeof locateRoleSentinels>
	) => Promise<void>
): Promise<Array<{ problem: LayoutProblem; region: Regions.Region }>> {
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

	const formattedRoot = (await markdownParsers[
		options.parser === 'remark' ? 'remark' : 'markdown'
	].parse(printed.text, {
		originalText: '',
	} as ParserOptions)) as AST.RootNode;
	const changedBlocks = findChangedBlocks(decisions, formattedRoot, printed);

	// Check roles on the next pass. A changed block can absorb later fragments.
	if (changedBlocks.length > 0) {
		return changedBlocks;
	}

	const changes = findChangedRoles(decisions, formattedRoot, printed);

	if (changes.length === 0) {
		await checkListWidths(formattedRoot, printed);
	}

	return changes;
}
