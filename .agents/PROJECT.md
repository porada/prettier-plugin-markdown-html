# Project Documentation

This document records constraints, durable facts, maintenance decisions, and rationale that are not obvious from source and configuration. `AGENTS.md` remains authoritative for agent instructions.

## Formatting Contract

### Block Placement

Plain Prettier can reindent a list while keeping an HTML block’s original indentation. That moves the outer item’s `</details>` into the nested RepoCloud item in the [Flowise README](https://github.com/FlowiseAI/Flowise/blob/9291856d1ea4a4ceea9f8fef8ce14f4f6c81e8eb/README.md#L188-L219). In the [TrendRadar README](https://github.com/sansan0/TrendRadar/blob/86584f5544c66d4e22132f9b87c44a7ea3a32fea/README.md#L1358-L1364), it moves `<br>` into the last nested item and makes the list loose. Printing each block at [its container’s content edge](../SPEC.md#block-html) preserves both list structures.

### Corrections

The two [corrections](../SPEC.md#corrections) act on a single closing token. Closing an unclosed container would require choosing which later Markdown belongs inside it. Removing a stray tag could join text on either side into new Markdown syntax. Even an adjacent `</img>` can matter. Removing it would leave the logo’s opening tag alone on its line and turn a paragraph into an HTML block in the [Kazumi README](https://github.com/Predidit/Kazumi/blob/9ed884b195e40daa924c0068803943e8e18c9869/README.md#L5).

### Ignore Directives

Formatting can move an embedded ignore comment into a Markdown block of its own. On the next pass it can protect a different node, start a range, or end one. A trial print alone can miss this when a line break separates a block’s closing delimiter from the comment. The [ignore rules](../SPEC.md#ignore-directives) therefore distinguish comments by where they occur in the input.

### Nesting Limits

The plugin uses additional stack frames for each level it traverses in the Markdown tree. In deeply nested lists and block quotes, it exhausted the call stack on inputs plain Prettier could still format.

Without a limit, the work of building regions for raw elements that remain open across Markdown blocks grows with the square of their nesting depth. The cap bounds that work while allowing much deeper nesting than typical documents use. Malformed HTML can leave the plugin tracking elements that a browser would close during error recovery. Each tracked element still comes from a distinct non-void opening tag in the source.

The [nesting limits](../SPEC.md#limits) define both thresholds in terms of the input. That gives tests a stable boundary for each fallback even when the runtime’s stack or heap size changes.

### Plain Prettier Baseline

[Plain Prettier’s output](../SPEC.md#baseline) shows whether its Markdown formatting already changed how the input renders. That distinction matters around wraps, fences, tables, and math near raw HTML.

The [space after a leading inline tag](../SPEC.md#line-breaks) can determine whether Markdown parses the whole paragraph as HTML. With `proseWrap` set to `always`, plain Prettier wraps an email address to the next line and leaves the image tag alone at the start of a list item in the [k9s README](https://github.com/derailed/k9s/blob/8d011cb21ab9a145220100898bce49f3c3571aa4/README.md#L1528).

### Raw HTML Recognition

Prettier’s parsed nodes can hide written tags inside image descriptions and syntax specific to Prettier. [Letting Prettier identify raw HTML](../SPEC.md#formatting-scope) avoids a separate rule for every construct the reference renderer reads differently. The two rarely disagree about raw HTML in real documents.

Raw HTML inside footnote definitions stays with plain Prettier. The reference profile has no footnotes, so the end of a definition provides no rendered boundary for pairing tags or closing an element.

### Rejected Regions

An HTML error used to prevent Prettier from formatting even the surrounding Markdown. When an acceptance check finds a problem, the [rejected region](../SPEC.md#rejected-regions) takes its exact text from plain Prettier’s output, and formatting can continue elsewhere.

When the HTML formatter itself fails during layout, formatting regions separately can miss a failure that occurs only when their HTML is combined. Falling back for the [affected container and its descendants](../SPEC.md#errors) avoids relying on that diagnosis. The same scope lets formatting finish when the plugin detects a layout violation but cannot identify the responsible region. If a later check identifies only regions already rejected, falling back for every remaining region in the document ends the retry loop. Audits, fuzzing, and corpus tests with Prettier’s own parsers and printers have found no input that produces either the unidentified violation or the repeated rejection. The specification therefore defines how far each fallback extends.

The [next pass](../SPEC.md#limits) can see an HTML block where the first pass rejected a paragraph. Plain Prettier exposes just such a block when it removes indentation before a `<p>` tag on a paragraph continuation in the [mirai README](https://github.com/mamoe/mirai/blob/5651d642fa65b6f80cedbeddae2851a4fac9fc6f/README.md#L13-L15).

### Replacement Parsers and Printers

Two Markdown parsers can declare the same syntax tree format and still divide the source into different nodes. A replacement printer can also reuse nodes. Both differences affect how the plugin identifies raw HTML regions, so the [formatting contract](../SPEC.md#supported-syntax) depends on Prettier’s own parser and printer.

### Supported Shapes

The earlier contract promised preservation for every input under both Prettier’s parser and the GFM renderer. Each disagreement could reopen a review, even when a fix changed nothing in the real documents that prompted the work. The [supported shapes](../SPEC.md#supported-shapes) give review a boundary grounded in those documents. The renderer can check their output in tests without the plugin having to reproduce its reading of the surrounding Markdown.

### Tag Matching

[Tag matching](../SPEC.md#tag-matching) considers only raw tags. Including elements generated from Markdown would require reproducing the renderer’s handling of every Markdown construct. For example, raw `<p>` and `</p>` tags around a Markdown paragraph pair as written. The browser closes the raw `p` when the generated paragraph starts, both before and after formatting.

An element can extend beyond the HTML block that Prettier parses in isolation. Requiring an explicit closing tag across blocks keeps the plugin from accepting a closing tag that Prettier supplied just because its input ended.
