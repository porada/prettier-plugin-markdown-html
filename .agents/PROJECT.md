# Project Documentation

See [`AGENTS.md`](../AGENTS.md) for project instructions.

## Accepted Limitations

### Depth Notice

Beyond the [Markdown depth limit](../SPEC.md#limits), the plugin checks individual HTML fragments to decide whether to report the limit. An unprotected fragment can trigger the notice even when its region contains an embedded `prettier-ignore` comment. Honoring that comment across the region would require finding regions in a document whose HTML the plugin leaves to plain Prettier.

### Void Closing Tags

The plugin treats a [closing tag for a void element](../SPEC.md#tag-matching) as unpaired and leaves the [rejected region](../SPEC.md#rejected-regions) to plain Prettier. These tags are rare in real documents, and authors can remove the stray closing tag or write `<br>` for a line break. Correcting them in place required a second pass over the document’s regions and special handling for ignore directives, `svg` and `math` elements, nodes left empty, standalone tags, and both nesting limits.

## Formatting Contract

### Block Placement

Plain Prettier can reindent a list while keeping an HTML block’s original indentation. In one list, this moved the outer item’s `</details>` into a nested item. In another, it moved `<br>` into the last nested item and made the list loose. Printing each block at [its container’s content edge](../SPEC.md#block-html) preserves both list structures.

### Ignore Directives

Formatting can move an embedded ignore comment into a Markdown block of its own. On the next pass it can protect a different node, start a range, or end one. A trial print alone can miss this when a line break separates a block’s closing delimiter from the comment. The [ignore rules](../SPEC.md#ignore-directives) therefore distinguish comments by where they occur in the input.

### Nesting Limits

The plugin uses additional stack frames for each level it traverses in the Markdown tree. In deeply nested lists and block quotes, it exhausted the call stack on inputs plain Prettier could still format.

Without a limit, the work of building regions for raw elements that remain open across Markdown blocks grows with the square of their nesting depth. The cap bounds that work while allowing much deeper nesting than typical documents use. Malformed HTML can leave the plugin tracking elements that a browser would close during error recovery. Each tracked element still comes from a distinct non-void opening tag in the source.

The [nesting limits](../SPEC.md#limits) define both thresholds in terms of the input. That gives tests a stable boundary for each fallback even when the runtime’s stack or heap size changes.

### Plain Prettier Baseline

[Plain Prettier’s output](../SPEC.md#baseline) shows whether its Markdown formatting already changed how the input renders. That distinction matters around wraps, fences, tables, and math near raw HTML.

The [space after a leading inline tag](../SPEC.md#line-breaks) can determine whether Markdown parses the whole paragraph as HTML. With `proseWrap` set to `always`, plain Prettier can wrap an email address onto the next line, leaving an image tag alone on the first line of a list item.

### Raw HTML Recognition

Prettier’s parsed nodes can hide written tags inside image descriptions and syntax specific to Prettier. [Letting Prettier identify raw HTML](../SPEC.md#formatting-scope) avoids a separate rule for every construct the reference renderer reads differently. The two rarely disagree about raw HTML in real documents.

Raw HTML inside footnote definitions stays with plain Prettier. The reference profile has no footnotes, so the end of a definition provides no rendered boundary for pairing tags or closing an element.

### Rejected Regions

An HTML error used to prevent Prettier from formatting even the surrounding Markdown. When an acceptance check finds a problem, the [rejected region](../SPEC.md#rejected-regions) takes its exact text from plain Prettier’s output, and formatting can continue elsewhere.

The [container fallback](../SPEC.md#errors) avoids having to isolate the region responsible for an HTML layout error. Formatting regions separately can miss an error that occurs only when their HTML is combined.

The layout fallbacks also let formatting finish when the plugin cannot identify which region violated a layout rule or when retrying would reject the same regions again. Audits, fuzzing, and corpus tests with Prettier’s own parsers and printers have found no input that triggers either case. The specification therefore defines how far each fallback extends and leaves open which inputs can trigger it.

The [next pass](../SPEC.md#limits) can see an HTML block where the first pass rejected a paragraph. Plain Prettier can expose such a block by removing indentation before a `<p>` tag on a continuation line of the paragraph.

### Replacement Parsers and Printers

Two Markdown parsers can declare the same syntax tree format and still divide the source into different nodes. A replacement printer can also reuse nodes. Both differences affect how the plugin identifies raw HTML regions, so the [formatting contract](../SPEC.md#supported-syntax) depends on Prettier’s own parser and printer.

### Standalone Tags

Some project READMEs place a logo image in a paragraph of its own. The plugin previously rejected that paragraph and left it to plain Prettier. Printing the [image tag across lines](../SPEC.md#standalone-tags) keeps GFM from reading it as an HTML block.

### Supported Shapes

The earlier contract promised preservation for every input under both Prettier’s parser and the GFM renderer. Each disagreement could reopen a review, even when a fix changed nothing in the real documents that prompted the work. The [supported shapes](../SPEC.md#supported-shapes) give review a boundary grounded in those documents. The renderer can check their output in tests without the plugin having to reproduce its reading of the surrounding Markdown.

### Tag Matching

[Tag matching](../SPEC.md#tag-matching) considers only raw tags. Including elements generated from Markdown would require reproducing the renderer’s handling of every Markdown construct. For example, raw `<p>` and `</p>` tags around a Markdown paragraph pair as written. The browser closes the raw `p` when the generated paragraph starts, both before and after formatting.

An element can extend beyond the HTML block that Prettier parses in isolation. Requiring an explicit closing tag across blocks keeps the plugin from accepting a closing tag that Prettier supplied just because its input ended.
