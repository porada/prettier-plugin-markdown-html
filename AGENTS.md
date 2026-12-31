# Agent Instructions

| Source | Authority and Ownership |
| --- | --- |
| `AGENTS.md` | Defines project instructions, scope, and documentation authority. Applicable project instructions override global defaults. |
| [`.agents/PROJECT.md`](.agents/PROJECT.md) | Consult the relevant sections for project constraints, durable facts, maintenance decisions, and rationale. This file doesn’t override agent instructions. |
| [`SPEC.md`](SPEC.md) | Defines the formatting contract. |

## General

- **Disclosure:** The repository is public and open source.
- **Option documentation:** The `PluginOptions` block in the [README](README.md#options) mirrors the JSDoc on [`PluginOptions`](src/types/index.ts). Update both in the same change.
- **Case matching:** Match case as the parser or tool that defines the syntax does. HTML tag names match without regard to case, GFM block starts match as the reference renderer reads them, and Prettier’s ignore directives match exactly as Prettier writes them. A case variant that Prettier doesn’t recognize as a directive is an ordinary comment.
- **Project references:** Keep third-party project names and links out of tracked files, including documentation, comments, test titles, and fixtures. When you need an example from one of those projects, paste the relevant fragment. Replace identifying project names, account names, and URLs while preserving the markup that illustrates the behavior. The exceptions are the maintainer’s own projects and the tools and references that define the plugin’s behavior, including Prettier, GFM, and the reference renderer. When a real document or user report justifies a formatting decision, cite it in an audit report or proposal outside tracked files.

## Review Formatting Behavior

- **Defects:** With Prettier’s own Markdown and HTML parsers and printers, report a formatting defect only when the plugin changes rendering that plain Prettier preserves in a supported shape, changes the text of a rejected region relative to plain Prettier, changes accepted HTML in a supported shape on the second pass, or throws outside debug mode on input that plain Prettier formats. Use [Conformance](SPEC.md#conformance), [Stability](SPEC.md#stability), and their [limits](SPEC.md#limits) to evaluate those four outcomes. The spec’s examples and other formatting rules remain contracts for implementation and tests.
- **Limit boundaries:** An input limit must identify the inputs it covers. A permission to reject must identify which regions fall back under [Conformance](SPEC.md#conformance). Once that scope is defined, the spec may leave the rejection trigger open. See the [rationale for rejection](.agents/PROJECT.md#rejected-regions) and apply **Evidence** when reopening settled behavior.
- **Evidence:** For a rendering finding, render the input, plain Prettier’s output, and the plugin’s output with the same options and the renderer in [Verify Examples](#verify-examples). For instability, show both plugin passes with identical settings and check whether plain Prettier makes the same change to the affected text on its second pass. A constructed example can demonstrate a defect. To reopen behavior outside those four criteria, the audit report must cite a public file at a specific commit or a user report. Report code hygiene separately as an adjacent opportunity.
- **Remedies:** Fix a defect by falling back to plain Prettier for the affected region unless the audit report cites a real document that needs the formatting. Prefer extending an existing fallback. If an already rejected region differs from plain Prettier, restore its exact fallback text. When a formatting mechanism produces a second distinct defect, identify the earlier finding, remove the mechanism, and leave the affected shape to plain Prettier.
- **Markdown structure:** When formatting HTML depends on Markdown structure that Prettier’s parser doesn’t reliably expose, leave that HTML to plain Prettier. Add structural analysis to recover formatting only when a real document or user report demonstrates the need.
- **Upstream defects:** For Markdown, verify the change against plain Prettier’s output. For HTML, run Prettier’s HTML formatter with the same input, effective options, and layout context that the plugin supplied. For instability, repeat the relevant formatter pass. The plugin’s documented handling of [block placement](SPEC.md#block-html) and [inline tags at the start of a line](SPEC.md#line-breaks) still applies where it improves on plain Prettier.

## Test Organization

- **Module and public API tests:** Keep each test file beside the code it exercises in `src/`.
- **Spec integration tests:** Use `tests/spec.test.ts` for integration tests of `SPEC.md`, including all documented examples. To run expensive or extensive groups of additional cases in parallel, use `tests/spec.<topic>.test.ts` with a single word for the topic, as in `tests/spec.limits.test.ts`. In each file, group tests in flat `describe` blocks named after the exact section or subsection headings in `SPEC.md`. Keep the blocks and examples in spec order.
- **Benchmarks:** Keep [benchmarks](#run-benchmarks), their fixtures, and their Vitest configuration in `tests/benchmarks/`.
- **Helpers:** Keep helpers in the file that uses them. If more than one test or benchmark file needs the same helper, you may keep local copies or share one implementation in `tests/utilities/`.

## Size and Performance

- **Published size:** For runtime or packaging changes, compare byte counts for the published JavaScript and the package tarball separately before and after the change. Explain growth. To measure how source edits affect the size of the published JavaScript, use the same toolchain and build settings. Report packaging changes separately. Keep source and published code readable. Leave the published JavaScript unminified and retain documentation on public types.
- **Performance:** Reuse the plugin’s analysis of the document when the code stays clear. Justify new passes over the document or its regions and extra formatter calls per region or fragment. For those changes and for code optimizations, compare repeated timings before and after the change under the same conditions. Include Markdown without HTML, typical mixed content, and cases that exercise the affected path. Accept a repeatable slowdown when it’s confined to an uncommon input, protects a formatting guarantee, and avoiding it would introduce disproportionate complexity. Report the measured cost and rationale. Resolve other repeatable slowdowns or raise the trade-off for a decision.
- **Formatting coverage:** For every timed case, compare accepted regions, Markdown output, and notices before and after the change with identical inputs and options. The plugin can suppress or combine [notices](SPEC.md#notices). If acceptance is unclear, inspect the final decision for each region by source span in a separate untimed run. Assess behavior changes under [Review Formatting Behavior](#review-formatting-behavior). [Conformance](SPEC.md#conformance) allows discretionary rejection, so exclude gains from formatting less HTML. If an optimization reduces acceptance, restore it or raise the trade-off for a decision.

### Run Benchmarks

Run `pnpm bench` locally to build the plugin and time each [fixture](tests/benchmarks/fixtures) with Vitest. Add a case if the fixtures miss the affected path. Keep the fixtures out of automatic formatting.

Give each accepted HTML region in the source fixture a single-quoted attribute so the [benchmark](tests/benchmarks/format.bench.ts) can verify that the plugin formatted it. Before timing an already formatted document, check that each build formats the source and preserves the expected output on the next pass. Unchanged text alone doesn’t establish which regions the plugin accepted.

Before editing, save the baseline build. Replace `<baseline-file>` with the absolute path to a temporary `.mjs` file outside the repository. If you expect output or notices to change, use `pnpm bench` in place of `pnpm build` to record the original timings.

```sh
pnpm build
```

```sh
cp dist/index.mjs "<baseline-file>"
```

After editing, run both builds together. The command rebuilds the current plugin and loads the saved file as executable code. Use only a build you trust.

```sh
BENCHMARK_BASELINE="<baseline-file>" pnpm bench
```

The benchmark checks formatting coverage and compares output and notices before timing each case in both orders. A difference in output or notices stops that case. For intentional changes, apply the [formatting coverage rules](#size-and-performance), update the affected expectations, and compare separate `pnpm bench` runs from before and after the edit.

Report the change in median time per document and the variability across runs. Keep results out of version control.

## Specification Work

- **Scope:** Keep formatting behavior and its constraints in `SPEC.md`. Keep authoring and verification instructions here. Record settled rules rather than open questions, implementation history, or a catalog of current defects.
- **Evidence:** Add a formatting rule, exception, or guarantee only when a real document needs it or a user reports the need. In the proposal, cite a public file at a specific commit or the user’s report. A constructed example alone cannot establish the need.
- **Changes During Implementation:** During implementation, change `SPEC.md` only to narrow or remove a guarantee. A new guarantee requires the user’s decision.
- **Organization:** Lead with formatting outcomes. State each opening principle in one line, link it to the section that defines it, and follow the principles with one example of ordinary formatting. Cover ordinary formatting before rejections, then introduce Formatting Controls. Put reference material, including specific renderer versions and example settings, at the end.
- **Rule Sections:** When a section introduces a formatting rule, state the rule in the opening sentence and show an example before explaining the details. Examples are optional in sections devoted to limits, options, notices, edge cases, or reference material.
- **Options:** Keep the option mapping and override rules with Formatting Controls. Explain individual option effects alongside the formatting rules they change, and include an option only when it affects a defined rule or example.
- **Voice:** Write `SPEC.md` as a description of observable formatting behavior and its reasons. Use direct, explanatory prose rather than instructions addressed to the reader, and preserve the force of each rule.
- **Editorial Changes:** When editing only the prose of `SPEC.md`, check that the old and new wording require, allow, and forbid the same behavior. Keep the conditions, exceptions, and extent of each rejection explicit. Favor clarity over brevity.
- **Durability:** Keep short-lived details such as current dates and counts out of the rules and examples. Give an exact version only when it defines a reference, as the GFM renderer’s version does. For Prettier, say that the examples use the version installed by the repository.
- **Examples:** Use a realistic document fragment with meaningful content. Choose input that isolates one feature and would produce different output without the rule. Show the input and the required formatted Markdown under **Input** and **Output**. Include **Rendered HTML** only when the example illustrates how that output renders. Put `<!-- prettier-ignore -->` immediately before each `md` fence and only those fences. Let the formatter format the paired HTML.
- **Tests and Examples:** Treat each spec example as a contract for integration tests that exercise the plugin. Make the correspondence clear in the tests, using the documented input and effective options. Assert the exact documented Markdown output, and format that output again with the same options to check that it remains unchanged.
- **Contract Consistency:** When implementing or changing a rule illustrated by a spec example, keep the example and corresponding test expectations consistent. Resolve disagreements against the intended rule rather than updating examples or test expectations to match current plugin output. Additional tests may cover variations without adding examples to the spec.
- **Conformance Status:** `SPEC.md` may define contracts ahead of their tests and implementation. When reporting coverage, distinguish examples with passing integration tests for the intended behavior from examples whose coverage remains outstanding. Skipped tests and expected failures remain outstanding. An example’s presence alone doesn’t establish coverage.
- **Proposals:** When proposing a formatting rule, show its intended output and the current plugin’s output. Use slightly unformatted input so the example shows what the plugin formats. Check a second pass, and distinguish observed behavior from the proposed contract.
- **Verification:** Follow [Verify Examples](#verify-examples). Recheck all affected examples after edits and preserve the spec’s literal examples during document formatting.

## Verify Examples

Use the renderer version, extensions, and baseline Prettier options in [Settings](SPEC.md#settings). If the required renderer isn’t installed, build the source linked from the spec’s [GFM Profile](SPEC.md#gfm-profile) in a task temporary directory, following its upstream build instructions. For a temporary build, replace `cmark-gfm` in the commands below with the built executable’s path. Check the renderer version before comparing rendered HTML.

```sh
cmark-gfm --version
```

For each example with **Rendered HTML**, save the **Output** fence’s contents in a task temporary file. In the commands below, replace the file placeholders with task temporary paths and the option placeholders with the spec’s baseline values. Render first, and continue only if rendering succeeds.

```sh
cmark-gfm --unsafe -e autolink -e strikethrough -e table -e tasklist < "<markdown-file>" > "<rendered-html-file>"
```

This deliberately omits `tagfilter`, since the examples show HTML before filtering. Format that output without repository or editor configuration, which can override Prettier’s defaults.

```sh
pnpm exec prettier --no-config --no-editorconfig --parser html --print-width "<print-width>" --tab-width "<tab-width>" < "<rendered-html-file>"
```

Compare the successful command’s complete output with the paired HTML fence, including its final newline. A match verifies the rendered example. The integration test checks whether the plugin produces the documented Markdown.

For rejected regions, protected source, and Markdown outside raw HTML, the comparison starts with **Input**. Save that fence’s contents in `<input-file>` and format them with plain Prettier. Add any options the example specifies to the baseline options below.

```sh
pnpm exec prettier --no-config --no-editorconfig --parser markdown --print-width "<print-width>" --tab-width "<tab-width>" < "<input-file>"
```

Compare those portions of the result with the corresponding text under **Output**. Require an exact match for [each rejected region’s own text](SPEC.md#conformance) and for protected Markdown source. For a rejected table cell, compare its [content](SPEC.md#document-regions) without column padding. Check the blank lines around HTML blocks against plain Prettier’s output. In the surrounding prose, account for the effect of [inline tag layout](SPEC.md#line-breaks) on wrapping.
