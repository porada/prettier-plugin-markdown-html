import type { ParserOptions } from 'prettier';
import type {
	LayoutDecisions,
	LayoutRejections,
} from '../decide-regions/index.ts';
import type { AST } from '../types/index.ts';
import type { RoleSentinels } from './markers.ts';
import type { Changes, Trial } from './trial.ts';
import { parsers as markdownParsers } from 'prettier/plugins/markdown';
import { findChangedBlocks } from './blocks.ts';
import { findChangedRoles } from './inline.ts';
import { createRoleSentinels, locateRoleSentinels } from './markers.ts';
import { describeChanges, indexTrial } from './trial.ts';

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
	checkListWidths: (trial: Trial) => Promise<LayoutRejections>
): Promise<LayoutRejections> {
	// Exclude characters that also appear outside sentinels in the trial print.
	const excluded = new Set<string>();
	let printed: ReturnType<typeof locateRoleSentinels>;

	// Each ambiguous trial print excludes at least one more character.
	for (;;) {
		const sentinels = createRoleSentinels(decisions, excluded);
		// Print even without markers so Prettier can report errors.
		const output = await print(root, sentinels);

		if (sentinels.markers.size === 0) {
			return listUnmarkableRegions(decisions);
		}

		printed = locateRoleSentinels(output, sentinels);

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
	const trial = indexTrial(formattedRoot, decisions.document.source, printed);
	const changedBlocks = findChangedBlocks(decisions, trial);

	// Check roles on the next pass. A changed block can absorb later fragments.
	if (changedBlocks.length > 0) {
		return changedBlocks;
	}

	const changes = findChangedRoles(decisions, trial);

	return changes.length > 0 ? changes : checkListWidths(trial);
}

/**
 * Reports each accepted region at its first unprotected fragment if the trial
 * print has no markers or their positions are unreliable.
 */
function listUnmarkableRegions(decisions: LayoutDecisions): LayoutRejections {
	const changes: Changes = new Map();

	for (const fragment of decisions.checkedFragments) {
		const region = fragment.region!;

		if (!changes.has(region)) {
			changes.set(region, fragment);
		}
	}
	return describeChanges(decisions.document, changes);
}
