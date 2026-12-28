# Project Documentation

See [`AGENTS.md`](../AGENTS.md) for project instructions.

## Accepted Limitations

### Changes in HTML Blocks and Tag Pairing

When Prettier moves a rejected tag or exposes a new tag in an HTML block, the plugin can leave the enclosing region to plain Prettier. [Without an accepted enclosing region](../SPEC.md#rejected-regions-on-later-passes), the current tag pairs don’t identify which other regions the change will affect. Falling back for the whole document would also skip unrelated HTML.

For example, when Prettier moves a rejected image out of a list item, the resulting HTML block can absorb an image from the next item and change its layout. Moving a rejected image out of a nested task can also make the outer list loose, causing a link in an earlier item to wrap differently on a later pass.

A region accepted on the first pass can also [fall back on a later pass](../SPEC.md#rejected-regions-on-later-passes) when plain Prettier moves or exposes HTML or an ignore directive. For example, an ignore range can move out of a list item and cover only an element’s closing tag. A range that covers the whole element can leave the region intact. Rejecting both cases early could break a link that would otherwise stay inline with an image.

### CLI Debug Check

Prettier’s `--debug-check` compares the raw text of HTML nodes in the Markdown tree. It can report an AST mismatch even when formatting only changes the quotes around an attribute value. Ignoring those nodes would also hide changes to their content.

### Depth Notice

Beyond the [Markdown depth limit](../SPEC.md#limits), the plugin leaves all HTML to plain Prettier and checks individual fragments for the depth notice. It skips region detection, so an unprotected fragment can trigger the notice even when its region contains an embedded `prettier-ignore` comment.

### Embedded Formatting

If Prettier [never returns from formatting embedded code](../SPEC.md#conformance), the plugin cannot fall back to plain Markdown. This can happen with `<style>a| b{c:d}</style>`. Setting `htmlFragmentEmbeddedLanguageFormatting` to `'off'` skips embedded formatting and still lets Prettier lay out the HTML.

### Hidden Link Definitions in Tasks

Prettier can read a [hidden link definition after a checkbox](../SPEC.md#hidden-task-definitions) as a paragraph. A blank line after it can then make the list look loose to the plugin even when GFM renders it as tight. Guessing from the brackets and colon also misclassifies visible task text such as `[WIP]: update the guide`.

### HTML Blocks in Lists

Moving an HTML block into or out of a list item can split the list or change which blocks a blank line separates. Falling back to plain Prettier to preserve [paragraph wrappers](../SPEC.md#list-paragraphs) could separate an image from its task or pull an unrelated image into the list.

When plain Prettier leaves a rejected tag on its own line in a task list item, it can read the tag and following text as an HTML block on the next pass. It can then indent the block’s continuation lines further on each pass. The plugin preserves [plain Prettier’s text for rejected regions](../SPEC.md#conformance).

### Leading Tags in List Items

Keeping a [leading tag](../SPEC.md#line-breaks) with the next word can add or remove paragraph wrappers elsewhere in the list. Plain Prettier can leave the tag alone on its line, turning it into an HTML block. A following link, heading, or code fence can then render as literal text.

### List Marker Width

When indented code follows a list, Prettier can add more padding around the list markers than the plugin allows for in its [width calculation](../SPEC.md#effective-html-options). Block HTML in the list can then exceed `printWidth`.

### Multi-Line Comments in List Items

When a list item contains a multi-line inline HTML comment, Prettier’s Markdown printer can [indent the continuation lines further on each pass](../SPEC.md#rejected-regions-on-later-passes). This can happen even when plain Prettier’s output is stable. Formatting nearby HTML can keep the comment in a paragraph that plain Prettier would turn into an HTML block.

For example, with `printWidth: 30`, `proseWrap: 'always'`, and `tabWidth: 4`, each pass adds two spaces before `b` in this comment.

<!-- prettier-ignore -->
```md
- item

  word word <img src=a.png> <!-- a
  b --> tail
```

### Option Definitions

The plugin registers Prettier’s HTML and Markdown options for standalone formatting. When multiple plugins define the same option, Prettier uses the last plugin’s definition across languages unless Prettier core defines the option. Adding this plugin can therefore replace another plugin’s defaults or accepted values, even when formatting an HTML file.

### Void Closing Tags

In Prettier’s HTML parser, a [void element](../SPEC.md#tag-matching) ends at its opening tag. A closing tag such as `</br>` therefore has no matching opener, so the plugin leaves the [rejected region](../SPEC.md#rejected-regions) to plain Prettier. Authors can remove the stray tag or use `<br>` for a line break.

Repairing a stray tag can change region boundaries or leave a node empty. The plugin would have to check the regions again, accounting for ignore directives, foreign content (`svg` and `math`), standalone tags, and both nesting limits.

## Formatting Contract

### Block Placement

Plain Prettier can reindent a list while keeping an HTML block’s original indentation. An outer item’s `</details>` can then fall inside a nested item. A `<br>` can become part of the last nested item and make the list loose. Printing each block at [its container’s content edge](../SPEC.md#block-html) keeps it in the intended list item.

### Ignore Directives

Formatting can move an embedded ignore comment into a Markdown block of its own. On the next pass it can protect a different node, start a range, or end one. A trial print alone can miss this when a line break separates a block’s closing delimiter from the comment. The [ignore rules](../SPEC.md#ignore-directives) therefore distinguish comments by where they occur in the input.

### Nesting Limits

When formatting HTML, the plugin wraps Prettier’s Markdown printer. Each level of nesting adds another call to the wrapper. The Markdown depth limit keeps those calls from exhausting the stack in deeply nested lists and block quotes that plain Prettier can still format.

Without a limit, the work of building regions for raw elements that remain open across Markdown blocks grows with the square of their nesting depth. The cap bounds that work while allowing much deeper nesting than typical documents use. Malformed HTML can leave the plugin tracking elements that a browser would close during error recovery. Each tracked element still comes from a distinct non-void opening tag in the source.

The [nesting limits](../SPEC.md#limits) define both thresholds in terms of the input. That gives tests a stable boundary for each fallback even when the runtime’s stack or heap size changes.

### Plain Prettier Baseline

[Plain Prettier’s output](../SPEC.md#baseline) shows whether its Markdown formatting already changed how the input renders. That distinction matters around wraps, fences, tables, and math near raw HTML.

The [space after a leading inline tag](../SPEC.md#line-breaks) can determine whether Markdown parses the whole paragraph as HTML. With `proseWrap` set to `always`, plain Prettier can wrap an email address onto the next line, leaving an image tag alone on the first line of a list item.

### Raw HTML Recognition

Prettier’s parsed nodes can hide written tags inside image descriptions and syntax specific to Prettier. [Letting Prettier identify raw HTML](../SPEC.md#formatting-scope) avoids a separate rule for every construct the reference renderer reads differently. The two rarely disagree about raw HTML in real documents.

Raw HTML inside footnote definitions stays with plain Prettier. The reference profile has no footnotes, so the end of a definition provides no rendered boundary for pairing tags or closing an element.

### Rejected Regions

When an acceptance check finds a problem, the plugin uses plain Prettier’s exact text for the [rejected region](../SPEC.md#rejected-regions). Outside [debug mode](../SPEC.md#notices), formatting can continue in the surrounding Markdown and other HTML regions.

The [container fallback](../SPEC.md#errors) avoids having to isolate the region responsible for an HTML layout error. Formatting regions separately can miss an error that occurs only when their HTML is combined.

The layout fallbacks also let formatting finish when the plugin cannot identify which region violated a layout rule or when retrying would reject the same regions again. Audits, fuzzing, and corpus tests with Prettier’s own parsers and printers have found no input that triggers either case. The specification therefore defines how far each fallback extends and leaves open which inputs can trigger it.

The [next pass](../SPEC.md#limits) can see an HTML block where the first pass rejected a paragraph. Plain Prettier can expose such a block by removing indentation before a `<p>` tag on a continuation line of the paragraph.

### Replacement Parsers and Printers

Two Markdown parsers can declare the same syntax tree format and still divide the source into different nodes. A replacement printer can also reuse nodes. Both differences affect how the plugin identifies raw HTML regions, so the [formatting contract](../SPEC.md#supported-syntax) depends on Prettier’s own parser and printer.

### Standalone Tags

Some project READMEs place a logo image in a paragraph of its own. GFM can read a single-line `<img>` as an HTML block and omit the surrounding `<p>` from the rendered output. To preserve the paragraph, the plugin asks Prettier to [split the tag across lines](../SPEC.md#standalone-tags) or leaves it to plain Prettier if the tag won’t split.

### Supported Shapes

Prettier’s parser and the GFM renderer can interpret the Markdown around raw HTML differently. Limiting the rendering guarantee to [supported shapes](../SPEC.md#supported-shapes) keeps reviews focused on patterns found in real documents.

The plugin checks individual block boundaries. Reviewers can [verify examples](../AGENTS.md#verify-examples) with the GFM renderer, so the plugin doesn’t have to reproduce the renderer’s full interpretation of the surrounding Markdown.

### Tag Matching

[Tag matching](../SPEC.md#tag-matching) considers only raw tags. Including elements generated from Markdown would require reproducing the renderer’s handling of every Markdown construct. For example, raw `<p>` and `</p>` tags around a Markdown paragraph pair as written. The browser closes the raw `p` when the generated paragraph starts, both before and after formatting.

An element can extend beyond the HTML block that Prettier parses in isolation. Requiring an explicit closing tag across blocks keeps the plugin from accepting a closing tag that Prettier supplied just because its input ended.

## Plugin Registration

The plugin supports only one registration per formatting call. This limit covers repeated entries for the same object and separately loaded copies of any version.
