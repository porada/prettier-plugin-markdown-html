# Agent Instructions

## Overview

- **Repository:** Formats raw HTML in Markdown with Prettier.
- **Disclosure:** The repository is public and open source.

## Agent Documentation

| Source | Authority and Ownership |
| --- | --- |
| `AGENTS.md` | Defines project instructions, scope, and documentation authority. Applicable project instructions override global defaults. |
| `.agents/PROJECT.md` | Records constraints, durable facts, maintenance decisions, and rationale. It doesn’t override agent instructions. |
| `SPEC.md` | Defines the formatting contract. |

## General

- **Navigation:** Consult the relevant sections of `.agents/PROJECT.md`.
- **Durable knowledge:** Add project knowledge to `.agents/PROJECT.md` only when its absence would likely cause a wrong future decision or substantial repeated investigation. Capture non-obvious constraints and rationale not already clear from canonical configuration, instructions, or source. Don’t record optimization recaps, routine implementation details, or workflow summaries. Prefer updating existing material over adding another explanation. If the task doesn’t permit the edit, report deferred documentation work only if it meets this threshold.
- **Case matching:** Match case as the parser or tool that defines the syntax does. HTML tag names match without regard to case, GFM block starts match as the reference renderer reads them, and Prettier’s ignore directives match exactly as Prettier writes them. A case variant that Prettier doesn’t recognize as a directive is an ordinary comment.
- **Project references:** Keep third-party project names and links out of tracked files, including documentation, comments, test titles, and fixtures. When you need an example from one of those projects, paste the relevant fragment. Replace identifying project names, account names, and URLs while preserving the markup that illustrates the behavior. The exceptions are the maintainer’s own projects and the tools and references that define the plugin’s behavior, including Prettier, GFM, and the reference renderer. When a real document or user report justifies a formatting decision, cite it in an audit report or proposal outside tracked files.

## Review Formatting Behavior

- **Audit scope:** Review the diff since the last cleared revision and the behavior those changes affect. Identify that revision by commit in the audit prompt and include the defect criteria below.
- **Defects:** With Prettier’s own Markdown and HTML parsers and printers, report a formatting defect only when the plugin changes rendering that plain Prettier preserves in a supported shape, changes the text of a rejected region relative to plain Prettier, changes accepted HTML in a supported shape on the second pass, or throws outside debug mode on input that plain Prettier formats. Use [Conformance](SPEC.md#conformance), [Stability](SPEC.md#stability), and their [limits](SPEC.md#limits) to evaluate those four outcomes. The spec’s examples and other formatting rules remain contracts for implementation and tests.
- **Limit boundaries:** An input limit must identify the inputs it covers. A permission to reject must identify which regions fall back under [Conformance](SPEC.md#conformance). Once that scope is defined, the spec may leave the rejection trigger open. See the [rationale for rejection](.agents/PROJECT.md#rejected-regions) and apply **Evidence** when reopening settled behavior.
- **Evidence:** For a rendering finding, render the input, plain Prettier’s output, and the plugin’s output with the same options and the renderer in [Verify Examples](#verify-examples). For stability, compare two consecutive passes with identical settings and check whether plain Prettier itself changes the affected text. A constructed example can demonstrate a defect. To reopen behavior outside those four criteria, the audit report must cite a public file at a specific commit or a user report. Report code hygiene separately as an adjacent opportunity.
- **Remedies:** Fix a defect by falling back to plain Prettier for the affected region unless the audit report cites a real document that needs the formatting. If an already rejected region differs from plain Prettier, restore its exact fallback text. When a formatting mechanism produces a second distinct defect, identify the earlier finding, remove the mechanism, and leave the affected shape to plain Prettier.
- **Upstream defects:** For Markdown, verify the change against plain Prettier’s output. For HTML, run Prettier’s HTML formatter with the same input, effective options, and layout context that the plugin supplied. For instability, repeat the relevant formatter pass. The plugin’s documented handling of [block placement](SPEC.md#block-html) and [inline tags at the start of a line](SPEC.md#line-breaks) still applies where it improves on plain Prettier.

## Specification Work

- **Scope:** Keep formatting behavior and its constraints in `SPEC.md`. Keep authoring and verification instructions here. Record settled rules rather than open questions, implementation history, or a catalog of current defects.
- **Evidence:** Add a formatting rule, exception, or guarantee only when a real document needs it or a user reports the need. In the proposal, cite a public file at a specific commit or the user’s report. A constructed example alone cannot establish the need.
- **Changes During Implementation:** During implementation, change `SPEC.md` only to narrow or remove a guarantee. A new guarantee requires the user’s decision.
- **Organization:** Lead with formatting outcomes. State each opening principle in one line, link it to the section that defines it, and follow the principles with one example of ordinary formatting. Cover ordinary formatting before corrections and rejections, then introduce Formatting Controls. Put reference material, including specific renderer versions and example settings, at the end.
- **Rule Sections:** When a section introduces a formatting rule, state the rule in the opening sentence and show an example before explaining the details. Examples are optional in sections devoted to limits, options, notices, edge cases, or reference material.
- **Options:** Keep the option mapping and override rules with Formatting Controls. Explain individual option effects alongside the formatting rules they change, and include an option only when it affects a defined rule or example.
- **Voice:** Write `SPEC.md` as a description of observable formatting behavior and its reasons. Use direct, explanatory prose rather than instructions addressed to the reader, and preserve the force of each rule.
- **Durability:** Keep short-lived details such as current dates and counts out of the rules and examples. Give an exact version only when it defines a reference, as the GFM renderer’s version does. For Prettier, say that the examples use the version installed by the repository.
- **Examples:** Use a realistic document fragment with meaningful content. Choose input that isolates one feature and would produce different output without the rule. Show the input and the required formatted Markdown under **Input** and **Output**. Include **Rendered HTML** only when the example illustrates how that output renders. Put `<!-- prettier-ignore -->` immediately before each `md` fence and only those fences. Let the formatter format the paired HTML.
- **Test Organization:** Keep spec integration tests in `src/spec.test.ts`. Group them in `describe` blocks for the sections or subsections that define the tested behavior. Use the exact section heading text as each block’s title, and order the blocks as those sections appear in `SPEC.md`. Within each block, keep example-based tests in the same order as their examples.
- **Tests and Examples:** Treat each spec example as a contract for integration tests that exercise the plugin. Make the correspondence clear in the tests, using the documented input and effective options. Assert the exact documented Markdown output, and format that output again with the same options to check that it remains unchanged.
- **Contract Consistency:** When implementing or changing a rule illustrated by a spec example, keep the example and corresponding test expectations consistent. Resolve disagreements against the intended rule rather than updating examples or test expectations to match current plugin output. Additional tests may cover variations without adding examples to the spec.
- **Conformance Status:** `SPEC.md` may define contracts ahead of their tests and implementation. When reporting coverage, distinguish examples with passing integration tests for the intended behavior from examples whose coverage remains outstanding. Skipped tests and expected failures remain outstanding. An example’s presence alone doesn’t establish coverage.
- **Proposals:** When proposing a formatting rule, show its intended output and the current plugin’s output. Use slightly unformatted input so the example shows what the plugin formats. Check a second pass, and distinguish observed behavior from the proposed contract.
- **Verification:** Follow [Verify Examples](#verify-examples). Use only the specified renderer for the rendered HTML comparison. Recheck all affected examples after edits and preserve the spec’s literal examples during document formatting.

## Verify Examples

Use the renderer version, extensions, and baseline Prettier options in [Settings](SPEC.md#settings). If the required renderer isn’t installed, build the source linked from the spec’s [GFM Profile](SPEC.md#gfm-profile) in a task temporary directory, following its upstream build instructions. For a temporary build, replace `cmark-gfm` in the commands below with the built executable’s path. Check the renderer version before comparing rendered HTML.

```sh
cmark-gfm --version
```

For each example with **Rendered HTML**, save the **Output** fence’s contents in a task temporary file. In the commands below, replace the file placeholders with task temporary paths and the option placeholders with the spec’s baseline values. Render first, and continue only if rendering succeeds.

```sh
cmark-gfm --unsafe -e autolink -e strikethrough -e table -e tasklist \
    < "<markdown-file>" > "<rendered-html-file>"
```

This deliberately omits `tagfilter`, since the examples show HTML before filtering. Format that output without repository or editor configuration, which can override Prettier’s defaults.

```sh
pnpm exec prettier --no-config --no-editorconfig --parser html \
    --print-width "<print-width>" --tab-width "<tab-width>" < "<rendered-html-file>"
```

Compare the successful command’s complete output with the paired HTML fence, including its final newline. A match verifies the rendered example. The integration test checks whether the plugin produces the documented Markdown.

For rejected regions, protected source, and Markdown outside raw HTML, the comparison starts with **Input**. Save that fence’s contents in `<input-file>` and format them with plain Prettier. Add any options the example specifies to the baseline options below.

```sh
pnpm exec prettier --no-config --no-editorconfig --parser markdown \
    --print-width "<print-width>" --tab-width "<tab-width>" < "<input-file>"
```

Compare those portions of the result with the corresponding text under **Output**. Require an exact match for [each rejected region’s own text](SPEC.md#conformance) and for protected Markdown source. For a rejected table cell, compare its [content](SPEC.md#document-regions) without column padding. Check the blank lines around HTML blocks against plain Prettier’s output. In the surrounding prose, account for the effect of [inline tag layout](SPEC.md#line-breaks) on wrapping.
