# Formatting Specification

`prettier-plugin-markdown-html` formats raw HTML fragments in GitHub Flavored Markdown (GFM). This specification defines its behavior relative to plain Prettier when [Prettier supplies the Markdown and HTML parsers and printers](#supported-syntax).

## Principles

- The [comparison with plain Prettier](#baseline) uses the same input, version, and options.
- Prettier lays out and normalizes HTML under the [effective options](#effective-html-options).
- The plugin’s own tag layout keeps [inline HTML](#inline-html) inline and preserves the opening of each [HTML block](#block-boundaries).
- In [supported shapes](#supported-shapes), the plugin [preserves the rendering that plain Prettier preserves](#conformance) and accepted HTML is [stable after one pass](#stability).
- Outside debug mode, [formatting continues](#conformance) after HTML errors. Rejected [regions](#document-regions) print exactly as plain Prettier prints them.

## Overview

In this README example, the logo and heading each fit on one line. The tagline and its tags exceed the preferred width, so Prettier puts each of the tagline’s `p` tags on its own line.

**Input**

<!-- prettier-ignore -->
```md
<p align="center"><img src="https://prettier.io/icon.png" alt=""></p>
<h1 align="center">Prettier</h1>
<p align="center">Format code in your editor.<br>Check it on the command line.</p>
```

**Output**

<!-- prettier-ignore -->
```md
<p align="center"><img src="https://prettier.io/icon.png" alt="" /></p>
<h1 align="center">Prettier</h1>
<p align="center">
    Format code in your editor.<br />Check it on the command line.
</p>
```

In each example, **Output** shows the Markdown the plugin must produce under the [reference settings](#settings) and any options given with the example. That Markdown defines the expected result for integration tests. When an example includes **Rendered HTML**, reviewers can compare it separately with the [GFM rendering](#gfm-profile) of **Output**.

## Formatting Scope

Only raw HTML in the top-level Markdown document receives HTML formatting. The plugin supports Prettier’s `markdown` and `remark` parsers. A **fragment** is a stretch of source the Markdown parser reads as HTML.

Here the inline `kbd` tags and the `p` in the block quote get formatted. The code span contains literal text, so it keeps its single quotes.

**Input**

<!-- prettier-ignore -->
```md
Press <kbd class='key'>⌘</kbd>+<kbd class='key'>S</kbd> to save the file.

> <p align='center'><b>Tip:</b> enable format on save in your editor.</p>

Write `<kbd class='key'>` to style a key.
```

**Output**

<!-- prettier-ignore -->
```md
Press <kbd class="key">⌘</kbd>+<kbd class="key">S</kbd> to save the file.

> <p align="center"><b>Tip:</b> enable format on save in your editor.</p>

Write `<kbd class='key'>` to style a key.
```

Fragments include inline tags, comments, and HTML blocks at any nesting depth. If the Markdown tree exceeds the [depth limit](#limits), the plugin skips all HTML formatting.

Plain Prettier handles Markdown embedded in another document, including fenced Markdown samples. It handles literal markup outside fragments, as in code and frontmatter. Neither produces plugin notices.

Raw HTML in footnote definitions stays as plain Prettier prints it because the reference profile has no footnotes. Plain Prettier also handles inline HTML in setext headings, which have an underline in the source.

In both cases, the HTML can lie within a [block region](#document-regions) but forms no region of its own. The plugin skips it without a separate rejection or notice, even when the same markup would cause rejection elsewhere. A setext heading can still [extend rejection to later blocks](#rejected-regions), with the usual [notice rules](#notices).

In a shortcut or collapsed reference link, raw HTML in the label stays as plain Prettier prints it so the label still matches its definition. If formatting would turn bracketed text into such a link, the plugin rejects the region.

### Supported Shapes

The [rendering guarantee](#conformance) covers these shapes, subject to the [limits](#limits). Accepted HTML in these shapes is also [stable after one pass](#stability).

- An HTML block at the document root, in a block quote, or in a list item.
- An element whose tags pair by name across HTML blocks in one Markdown container, enclosing intervening Markdown.
- Inline HTML in a paragraph, ATX heading (marked with `#`), or table cell, with tags paired within that region.
- A [comment, preformatted element, or raw text element](#comments-scripts-preformatted-text) confined to one fragment.
- Source protected by a [Markdown ignore directive](#ignore-directives) with no raw element crossing its target boundary, or a raw HTML region containing an embedded `prettier-ignore` comment.

Boundaries for comments, preformatted text, and protected source apply throughout. Formatting requires [matching tags](#tag-matching) and [supported syntax](#supported-syntax).

### Document Regions

The plugin rejects the smallest region containing an input problem unless rejection [extends to later blocks](#rejected-regions) or [includes an enclosing region](#comments-scripts-preformatted-text). A **region** is the unit the plugin formats or rejects.

The `<project-directory>` placeholder looks like an unclosed tag, so even the valid `KBD` tags in its paragraph keep their spelling. The enclosing `details`, the link in the nested `div`, and the final paragraph format independently.

**Input**

<!-- prettier-ignore -->
```md
<details><summary>Install Prettier</summary>

In <project-directory>, type `npm install --save-dev --save-exact prettier` and press <KBD>Enter</KBD>.

<div><a href='https://prettier.io/docs/install'>Installation guide</a></div>

</details>

Try the options in the <A href='https://prettier.io/playground'>playground</A>.
```

**Output**

<!-- prettier-ignore -->
```md
<details>
    <summary>Install Prettier</summary>

In <project-directory>, type `npm install --save-dev --save-exact prettier` and press <KBD>Enter</KBD>.

<div><a href="https://prettier.io/docs/install">Installation guide</a></div>

</details>

Try the options in the <a href="https://prettier.io/playground">playground</a>.
```

- An **inline region** spans a paragraph, an ATX heading, or the content of a table cell, including all its inline HTML. Prettier pads columns to fit the printed cells. That padding belongs to the table.
- A **block region** is the smallest run of sibling blocks that contains a given HTML block and has no raw element crossing the run’s boundary. All blocks in the run share one Markdown container. A raw element crosses the boundary if one tag lies inside and the other outside.

The document root, each block quote, and each list item are Markdown containers. Paired tags across HTML blocks join those blocks and everything between them into a region. Regions can nest, like `div` inside `details`. Intervening paragraphs, ATX headings, and cells retain their own inline regions.

An unclosed inner tag belongs to the region where its enclosing element closes. An unpaired closing tag belongs to its HTML block’s region.

## Block HTML

An accepted HTML block starts at its container’s printed content edge. Prettier’s Markdown parser identifies the container. The HTML formatter lays out the block, and surrounding blank lines match plain Prettier’s output exactly.

Plain Prettier keeps all three HTML lines indented two spaces. Here the `p` tags move flush left and the link sits one level inside them. The heading and prose stay in place.

**Input**

<!-- prettier-ignore -->
```md
## Try the playground

  <p align="center">
  <a href="https://prettier.io/playground">Open the Prettier playground</a>
  </p>

Paste a snippet to compare the source with the formatted code.
```

**Output**

<!-- prettier-ignore -->
```md
## Try the playground

<p align="center">
    <a href="https://prettier.io/playground">Open the Prettier playground</a>
</p>

Paste a snippet to compare the source with the formatted code.
```

Prettier must read each formatted fragment as one HTML block in its original container. The block must end on the fragment’s last printed line and match the formatted HTML line for line, apart from trailing whitespace Prettier drops. If GFM leaves the block open, no sibling may start on the next line. Any failure rejects the region.

### Fragment Indentation

HTML indentation follows the nesting of raw elements across intervening Markdown.

After each Markdown paragraph in these cells, the first closing tag starts flush left. Later tags in the same block still reflect their nesting depth.

**Input**

<!-- prettier-ignore -->
```md
<table>
<tr>
<td>

**Before**: `const ready=true`

</td>
<td>

**After**: `const ready = true;`

</td>
</tr>
</table>
```

**Output**

<!-- prettier-ignore -->
```md
<table>
    <tr>
        <td>

**Before**: `const ready=true`

</td>
        <td>

**After**: `const ready = true;`

</td>
    </tr>
</table>
```

At the root, formatted HTML blocks start flush left. In block quotes and list items, they start where Prettier prints the container’s content. Later lines take their indentation from all enclosing raw elements, even those opened in earlier fragments. Wrappers generated from Markdown add no HTML indentation.

Intervening Markdown follows its own indentation rules. Outside `pre`, [opaque content](#comments-scripts-preformatted-text), and [ignored source](#ignore-directives), blank lines carry at most the required container prefix, such as a block quote marker.

### Block Boundaries

Formatting preserves the opening that identifies an HTML block.

Splitting this long `a` tag would turn the block into a paragraph, so the whole tag stays on the first line.

**Input**

<!-- prettier-ignore -->
```md
<a href="https://opencollective.com/prettier" title="Support Prettier on Open Collective">
  <img src="https://prettier.io/icon.png" width="48" alt="Sponsor Prettier">
</a>
```

**Output**

<!-- prettier-ignore -->
```md
<a href="https://opencollective.com/prettier" title="Support Prettier on Open Collective">
    <img src="https://prettier.io/icon.png" width="48" alt="Sponsor Prettier" />
</a>
```

The plugin rejects a block’s region if Prettier recognizes the block but the source fails GFM’s HTML block start conditions. In an accepted block, the first complete tag, opening or closing, gets its own line if sharing it with content would start a GFM paragraph. If splitting the tag would prevent block recognition, it stays on one line regardless of width or attribute settings.

Even a short element expands when its tag needs a separate line. Prettier puts the opening and closing tags on separate lines, indents the content as usual, and preserves significant whitespace.

When an element spans Markdown, the first line of each later HTML block must establish the block for the indented lines below it, as in the [table example](#fragment-indentation).

Prettier chooses the remaining breaks. A break must never expose HTML as Markdown or turn a following line into indented code. If boundary and indentation adjustments cannot prevent this, the plugin rejects the region.

Rejection also applies if keeping later content outside the block would require joining trailing closing tags to the preceding line.

## Inline HTML

Each formatted inline tag stays on one physical line, even past the preferred width, unless a [standalone void tag](#standalone-tags) must break to stay in its paragraph.

Prettier would normally break this long opening tag. Here the attributes and closing bracket stay together.

**Input**

<!-- prettier-ignore -->
```md
See <a href='https://prettier.io/docs/cli' target="_blank" rel="noreferrer">the CLI reference</a> for details.
```

**Output**

<!-- prettier-ignore -->
```md
See <a href="https://prettier.io/docs/cli" target="_blank" rel="noreferrer">the CLI reference</a> for details.
```

Inline fragments get no padding. The plugin first lays out each tag on one line regardless of width, bracket placement, or the one-attribute-per-line setting. If a break remains, even inside an attribute value, the region takes plain Prettier’s output. The surrounding text follows the Markdown [line break rules](#line-breaks).

### Line Breaks

A formatted inline tag must never start a GFM HTML block at its printed position, even if plain Prettier would break there too.

With `proseWrap` set to `always`, plain Prettier wraps before this link. The image alone would start an HTML block, making the link literal text. The plugin keeps the space after the image unbreakable so the link still renders.

**Input**

<!-- prettier-ignore -->
```md
<img src="https://prettier.io/icon.png" width="16" alt=""> [Read about formatting options](https://prettier.io/docs/options)
```

**Output**

<!-- prettier-ignore -->
```md
<img src="https://prettier.io/icon.png" width="16" alt="" /> [Read about formatting options](https://prettier.io/docs/options)
```

**Rendered HTML**

```html
<p>
    <img src="https://prettier.io/icon.png" width="16" alt="" />
    <a href="https://prettier.io/docs/options">Read about formatting options</a>
</p>
```

Prettier chooses soft breaks according to `proseWrap`. Outside list items, if a break would leave a complete leading tag alone on the first line, the following space becomes unbreakable. With `preserve`, the plugin can replace a soft break there with a space. In a list item, the paragraph takes plain Prettier’s output if the break would turn the tag into a block.

If a later tag would start an HTML block at the beginning of a printed line, the whole paragraph takes plain Prettier’s output. A tag that cannot interrupt a paragraph can still begin a continuation line.

HTML layout must never introduce a heading, setext underline, block quote, fence, thematic break, list item, HTML block, or table delimiter row. If no permitted layout avoids this, the plugin rejects the region.

### Standalone Tags

A void tag alone in a paragraph breaks across lines if printing it on one line would start an HTML block.

**Input**

<!-- prettier-ignore -->
```md
<img src="https://prettier.io/icon.png"
     width="64" alt="Prettier">
```

**Output**

<!-- prettier-ignore -->
```md
<img
    src="https://prettier.io/icon.png"
    width="64"
    alt="Prettier"
/>
```

**Rendered HTML**

```html
<p><img src="https://prettier.io/icon.png" width="64" alt="Prettier" /></p>
```

Prettier uses the [effective HTML options](#effective-html-options) and full HTML print width, even in lists and block quotes. If the tag fits on one line, the plugin requests one attribute per line, as for a long tag. If it still prints on one line, the region takes plain Prettier’s output.

### Single Lines

In ATX headings and GFM table rows, inline tags share one physical line with the surrounding content.

Even with `htmlFragmentSingleAttributePerLine` set to `true`, the `img` in the heading and the `a` in the table keep their attributes together. Splitting either tag would break its Markdown line.

**Input**

<!-- prettier-ignore -->
```md
# <img src="https://prettier.io/icon.png" width="32" alt=""> Editor setup

| Editor | Setup |
| --- | --- |
| Web IDE | <a href='https://prettier.io/docs/editors' title='Editor integration'>Setup guide</a> |
```

**Output**

<!-- prettier-ignore -->
```md
# <img src="https://prettier.io/icon.png" width="32" alt="" /> Editor setup

| Editor  | Setup                                                                                 |
| ------- | ------------------------------------------------------------------------------------- |
| Web IDE | <a href="https://prettier.io/docs/editors" title="Editor integration">Setup guide</a> |
```

Attribute values and significant content stay intact.

## Content Preservation

Text in an HTML block keeps its literal meaning even where Markdown would read it differently.

Joining this `a` tag to the text would turn the block into a paragraph and the literal asterisks into emphasis.

**Input**

<!-- prettier-ignore -->
```md
<a href="https://prettier.io/docs/install">
**Install Prettier locally**
</a>
```

**Output**

<!-- prettier-ignore -->
```md
<a href="https://prettier.io/docs/install">
    **Install Prettier locally**
</a>
```

**Rendered HTML**

```html
<a href="https://prettier.io/docs/install"> **Install Prettier locally** </a>
```

Prettier formats Markdown between raw tags. Inside an HTML block, adding a blank line or collapsing HTML must never activate Markdown syntax.

Prettier applies HTML whitespace directives, preformatted text rules, and the effective `htmlWhitespaceSensitivity` setting. With `css` or `strict`, it accounts for spacing between inline items. With `ignore`, it may change that spacing.

A whitespace directive affects an inline tag only in the same fragment. [Embedded languages](#embedded-languages) and [ignored source](#ignore-directives) follow their own rules.

Comments stay where Prettier puts them. If the indentation, container prefixes, or line joins the plugin adds around Prettier’s HTML output would change text or whitespace in preformatted elements or [opaque content](#comments-scripts-preformatted-text), the plugin rejects the region. It adds no comments, wrappers, markers, or escapes to control parsing or indentation.

### Normalization

The plugin accepts Prettier’s HTML normalization within each block.

HTML allows omitted `li` closing tags. Each new `li` closes the previous one, and `</ul>` closes the last. Prettier makes all three endings explicit.

**Input**

<!-- prettier-ignore -->
```md
<ul><li>CSS<li>JavaScript<li>Markdown</ul>
```

**Output**

<!-- prettier-ignore -->
```md
<ul>
    <li>CSS</li>
    <li>JavaScript</li>
    <li>Markdown</li>
</ul>
```

The plugin makes no changes of its own to text, attribute values, element order, or which element owns content. It adds no rules to sort attributes, rename elements, rewrite URLs, or insert escapes. It never adds tags or wrappers to make a fragment parse.

Prettier can supply a closing tag simply because its input ended. The plugin keeps a supplied closing tag only if another tag in the same HTML block closes the element.

## Rejected Regions

A rejected region prints exactly as plain Prettier prints it. Formatting continues elsewhere.

The license placeholders look like unclosed tags. Plain Prettier removes a space but keeps the link’s single quotes. The plugin reports the rejection and formats the next paragraph’s link.

**Input**

<!-- prettier-ignore -->
```md
Copyright © <year> <copyright-holder>.  <a href='LICENSE'>MIT License</a>.

Read the <a href='CONTRIBUTING.md'>contributing guide</a> before opening a pull request.
```

**Output**

<!-- prettier-ignore -->
```md
Copyright © <year> <copyright-holder>. <a href='LICENSE'>MIT License</a>.

Read the <a href="CONTRIBUTING.md">contributing guide</a> before opening a pull request.
```

The plugin must reject regions that violate the rules in [Block Boundaries](#block-boundaries), [Tag Matching](#tag-matching), [Comments, Scripts, Preformatted Text](#comments-scripts-preformatted-text), [Supported Syntax](#supported-syntax), or [Ignore Directives](#ignore-directives). It must also reject a region if formatting would [create a shortcut or collapsed reference link](#formatting-scope) or violate the [layout rules](#conformance).

Exactly three input problems extend rejection from the [smallest affected region](#document-regions) through the last block of its Markdown container.

- An HTML block leaves an element open, and no later HTML block in that container closes it with its own or an enclosing element’s closing tag. Tags in paragraphs, headings, and table cells cannot close it.
- A paragraph, heading, or table cell leaves a [preformatted or raw text element](#comments-scripts-preformatted-text) open. This includes setext headings, whose own HTML stays as plain Prettier prints it.
- An HTML block contains an [unfinished tag, comment, CDATA section, declaration, or processing instruction](#reading-tags). In an inline fragment, only the inline region is rejected.

### Tag Matching

[Raw tags](#reading-tags) must pair within their region and form [HTML that Prettier accepts](#region-html), regardless of intervening Markdown.

The `a` tags enclose a Markdown image and the `sup` tags enclose a Markdown link. Both pairs format normally.

**Input**

<!-- prettier-ignore -->
```md
<a href='https://prettier.io'>![Prettier](https://prettier.io/icon.png)</a>

Run Prettier locally<SUP>[install guide](https://prettier.io/docs/install)</SUP>.
```

**Output**

<!-- prettier-ignore -->
```md
<a href="https://prettier.io">![Prettier](https://prettier.io/icon.png)</a>

Run Prettier locally<sup>[install guide](https://prettier.io/docs/install)</sup>.
```

A closing tag pairs with the nearest open element of the same name. Unpaired or crossing raw tags cause rejection.

Prettier’s HTML parser recognizes only `area`, `base`, `br`, `col`, `embed`, `hr`, `img`, `input`, `link`, `meta`, `param`, `source`, `track`, and `wbr` as **void elements**, regardless of browser behavior.

A void element ends at its opening tag. Any closing tag for it, such as `</br>` or `</img>`, is unpaired. A self-closing slash on a non-void HTML element causes rejection.

Within a block, Prettier’s HTML parser decides which tags implicitly close earlier elements, as in the [list example](#normalization). If parsing fails, explicit matches determine what remains open. A closing tag can end both its own element and nested ones.

For acceptance, each element still open at the block’s end needs a matching closing tag in a later HTML block of the same container.

Inline tags pair by name within their region. Elements generated from Markdown never participate.

The blank line after `Editor setup` ends the first HTML block with `li` still open. Without a later `</li>`, the entire `ul` region keeps plain Prettier’s layout. The final paragraph formats independently.

**Input**

<!-- prettier-ignore -->
```md
<ul>
<li>Editor setup

Enable **format on save** for this project.

</ul>

On macOS, press <KBD>⌘</KBD>+<KBD>S</KBD> to save the file.
```

**Output**

<!-- prettier-ignore -->
```md
<ul>
<li>Editor setup

Enable **format on save** for this project.

</ul>

On macOS, press <kbd>⌘</kbd>+<kbd>S</kbd> to save the file.
```

### Comments, Scripts, Preformatted Text

A tag, comment, preformatted element, or raw text element must end in the fragment where it starts.

The blank line ends the HTML block while `pre` is still open. The command becomes a Markdown paragraph inside `pre`, so the plugin rejects the `table` region. The instruction after the table still formats.

**Input**

<!-- prettier-ignore -->
```md
<table>
<tr>
<td>
<pre>

npm install --save-dev --save-exact prettier

</pre>
</td>
</tr>
</table>

Press <KBD>Enter</KBD> to run it.
```

**Output**

<!-- prettier-ignore -->
```md
<table>
<tr>
<td>
<pre>

npm install --save-dev --save-exact prettier

</pre>
</td>
</tr>
</table>

Press <kbd>Enter</kbd> to run it.
```

**Rendered HTML**

```html
<table>
    <tr>
        <td>
            <pre>
<p>npm install --save-dev --save-exact prettier</p>
</pre>
        </td>
    </tr>
</table>
<p>Press <kbd>Enter</kbd> to run it.</p>
```

Prettier prints the contents of the **preformatted elements** `listing`, `plaintext`, `pre`, and `xmp` as written.

Prettier reads only `script`, `style`, `textarea`, and `title` as **raw text elements**. The plugin follows Prettier even where a browser would read other elements as text.

Comments and raw text contents are **opaque**. Tag-like text inside them is literal. A raw text element’s own tags still open and close it.

If a preformatted or raw text element spans sibling HTML blocks, rejection covers the smallest region containing both tags. Inline tags occupy separate fragments, so the plugin rejects an inline region containing either kind of element even when its tags match. Rejection includes an enclosing region if its closing tag falls within the [rejected span](#rejected-regions).

### Notices

By default the plugin returns the formatted document and reports first-pass rejections on standard error. A rejected region inside another rejection gets no separate notice.

A **directive fragment** consists entirely of a `prettier-ignore`, `prettier-ignore-start`, or `prettier-ignore-end` comment. Unless rejection [extends to the end of a container](#rejected-regions), any of these conditions silences the region’s notice.

- [Ignore directives](#ignore-directives) protect the entire region.
- The region has no HTML beyond directive fragments.
- Its own HTML contains an embedded `prettier-ignore` comment.

A rejection that extends to the end of a container counts once. The plugin reports it if at least one outermost region it covers meets none of these conditions.

The first five notices per document appear individually. If more remain, a final line gives their count. Wording and source positions are unspecified.

[Stability](#stability) covers the Markdown. Later passes may issue different notices or none at all.

When the `PRETTIER_DEBUG` environment variable is non-empty, the plugin throws an error in place of the first notice, following Prettier’s convention for embedded code. A [plain Prettier error](#errors) takes precedence.

## Formatting Controls

### Effective HTML Options

Unset fragment options inherit their Prettier settings. Explicit values override them, including `false` and `off`.

| Prettier Option              | Fragment Option                          |
| ---------------------------- | ---------------------------------------- |
| `bracketSameLine`            | `htmlFragmentBracketSameLine`            |
| `embeddedLanguageFormatting` | `htmlFragmentEmbeddedLanguageFormatting` |
| `htmlWhitespaceSensitivity`  | `htmlFragmentWhitespaceSensitivity`      |
| `printWidth`                 | `htmlFragmentPrintWidth`                 |
| `singleAttributePerLine`     | `htmlFragmentSingleAttributePerLine`     |

Fragment options affect only raw HTML. Markdown and fenced code keep their own settings. Other options, including `tabWidth` and `useTabs`, apply wherever block and inline layout permit. A tab must never turn HTML into indented code.

Nesting and container prefixes reduce the width available for block HTML. Preserving content, containers, and boundaries takes precedence over width.

### Embedded Languages

Prettier formats the languages it recognizes inside raw HTML, including supported `script` and `style` content, under the effective embedded language setting. The plugin infers no others.

With `off`, Prettier skips embedded formatting but still lays out the HTML. If it cannot identify or format a language, the plugin keeps Prettier’s result. If the HTML formatter itself throws, as it can in debug mode, the [container fallback](#errors) applies. Embedded content follows the same rules for acceptance, [content preservation](#content-preservation), and stability.

### Ignore Directives

A [Markdown ignore directive](https://prettier.io/docs/ignore) protects its target from formatting and silences [notices](#notices) for regions it fully covers.

The range directives protect this generated table. The CLI link outside it still formats.

**Input**

<!-- prettier-ignore -->
```md
<!-- prettier-ignore-start -->
<table><tr><th>Install</th><th>Try online</th></tr><tr><td><a href="https://prettier.io/docs/install">Local setup</a></td><td><a href="https://prettier.io/playground">Playground</a></td></tr></table>

<!-- prettier-ignore-end -->

See the <a href='https://prettier.io/docs/cli'>CLI reference</a> for options.
```

**Output**

<!-- prettier-ignore -->
```md
<!-- prettier-ignore-start -->
<table><tr><th>Install</th><th>Try online</th></tr><tr><td><a href="https://prettier.io/docs/install">Local setup</a></td><td><a href="https://prettier.io/playground">Playground</a></td></tr></table>

<!-- prettier-ignore-end -->

See the <a href="https://prettier.io/docs/cli">CLI reference</a> for options.
```

Prettier’s Markdown rules determine what a [directive fragment](#notices) protects. The directive and its target print as plain Prettier prints them.

- Inline, `prettier-ignore` protects the next node under the same parent. If a space separates the comment from a tag, the intervening text node is the target.
- `prettier-ignore-start` and `prettier-ignore-end` can protect a range.

Protected blocks in accepted regions still participate in their container’s HTML layout, so an HTML formatter error on one of those blocks triggers the [container fallback](#errors). If a raw element crosses a target boundary, the plugin rejects the smallest region containing the crossing.

If formatting a block would extend it to include a standalone [directive fragment](#notices), the plugin rejects the block’s region even when the directive has no target.

A `prettier-ignore` comment embedded in raw HTML leaves its entire [region](#document-regions) to plain Prettier without a rejection notice. The [depth notice](#limits) still depends on individual fragments. Here only the link outside the download block receives HTML formatting.

**Input**

<!-- prettier-ignore -->
```md
<div class='download'><!-- prettier-ignore --><a href='app.zip'>Download</a></div>

Read the <a href='guide.md'>setup guide</a>.
```

**Output**

<!-- prettier-ignore -->
```md
<div class='download'><!-- prettier-ignore --><a href='app.zip'>Download</a></div>

Read the <a href="guide.md">setup guide</a>.
```

The same region-wide rule applies to `prettier-ignore` in an inline region, even when it also protects the next node. It also applies to an otherwise standalone `prettier-ignore` comment with extra indentation or trailing whitespace in its block. Comment-like text in quoted attributes or [opaque content](#comments-scripts-preformatted-text) stays literal.

An embedded range comment is ordinary if an enclosing element opened earlier in the same HTML block and the block continues to a blank line or the container’s end. In other mixed positions, the plugin rejects the smallest region containing the comment. Formatting could otherwise move it onto a line where Markdown reads it as a range boundary.

Within an HTML block, Prettier’s HTML rules govern `prettier-ignore-attribute`.

Prettier handles file exclusions and pragmas. Skipped files receive no inspection. Document controls, range offsets, cursor positions, and pragma settings apply once to the outer Markdown operation.

### Range Formatting

A partial range gets plain Prettier’s output without HTML inspection, HTML formatting, or notices. After Prettier normalizes text and offsets, the range is partial if `rangeStart` exceeds `0` or `rangeEnd` falls short of the text’s length. Otherwise Prettier formats the whole document. A range that omits only the final line ending is partial.

## Reference

### Baseline

**Plain Prettier** is the baseline for comparison. It formats the same input with the same Prettier version and options, without this plugin. Its output isolates Prettier’s own rendering changes and supplies each rejected region’s exact text.

### Supported Syntax

Prettier’s HTML parser governs accepted HTML, including custom elements. A raw `svg` or `math` tag, opening or closing, rejects its region. So do declarations, processing instructions, and CDATA sections. An escaped pipe in a table cell’s raw HTML rejects that cell.

Prettier’s Markdown and HTML parsers interpret MDX, JSX, and template syntax as usual. The plugin adds no dialect or execution semantics, infers no other language, and preserves literal text.

The entire contract requires Prettier’s own Markdown and HTML parsers and printers in a [supported configuration](#settings). Replacing any of them leaves behavior unspecified. Other plugins can format unrelated languages.

<a id="region-html"></a>To check acceptance, Prettier’s HTML parser reads `<name>` for each enclosing raw element, outermost first, using names as written. The region’s fragments follow in source order, unchanged and without intervening Markdown.

- An inline region’s fragments join directly.
- A block region joins its HTML blocks and those of accepted child block regions in the same container with one line break between blocks. It omits inline HTML in intervening Markdown.

#### Reading Tags

Tag matching and rejection spans use tags in source order. Tag-like text in [opaque content](#comments-scripts-preformatted-text) is literal. Names end at whitespace, NUL, `/`, `<`, `=`, `>`, `'`, or `"` and match when their lowercase forms agree. Whitespace here means Prettier’s HTML whitespace, `U+0009` through `U+0020` and `U+00A0`.

- An opening tag starts with `<` followed by an ASCII letter. It runs to the first `>` outside a quoted value, or is unfinished if the fragment ends first. Either `'` or `"` opens a value that runs to the next identical quote.
- A closing tag has `</`, a possibly empty name with optional whitespace on either side, and `>`. With no `>` anywhere after `</` in the fragment, the tag is unfinished. Any other `</` is text, so a later `<` can start a tag.
- Comments (`<!--` to `-->`), CDATA sections (`<![CDATA[` to `]]>`), declarations (any other `<!` to `>`), and processing instructions (`<?` to `>`) end at the first closing delimiter. Without it in the fragment, they are unfinished.

Recognizing tags does not validate HTML. Text beginning with `</` that forms no tag stays as written. If Prettier’s HTML parser cannot parse [the region’s HTML](#region-html), the plugin rejects the region.

### Limits

The plugin uses Prettier’s Markdown tree and each region’s source to decide what to format. It checks printed lines for [Markdown block starts](#line-breaks), indented code, and HTML block endings.

**Parsers and printers.** The [restrictions on replacements](#supported-syntax) apply throughout, including to the [formatting guarantees and layout rules](#conformance).

**Markdown depth.** Beyond 100 levels, the whole document takes plain Prettier’s output without HTML formatting. Each node from root through deepest leaf counts as one level. A nested list adds two levels. A block quote or inline element such as emphasis adds one.

For the depth notice, the plugin skips HTML in [footnote definitions and setext headings](#formatting-scope), fragments protected by a [Markdown ignore directive](#ignore-directives), and [directive fragments](#notices). If any HTML fragment remains, it reports the limit once, even if that fragment’s region contains an embedded `prettier-ignore`. When the document exceeds the limits on both Markdown depth and open elements, only the depth notice is possible.

**Open elements.** After each HTML block, the plugin counts raw elements still open in its Markdown container, including those inherited from enclosing containers. If the count exceeds 100, every region in that container and its nested containers takes plain Prettier’s text.

The count can differ from a browser’s. It cannot exceed the number of non-void [opening tags](#reading-tags) in HTML blocks read so far in the container and its enclosing containers. With at most 100 such tags, the container cannot trigger this fallback.

When the tags satisfy [Tag Matching](#tag-matching) and Prettier accepts the blocks as written in context, the count is exactly the number of elements those rules leave open. For other HTML, the count is unspecified within that bound. This includes unpaired or crossing tags, a self-closing slash on a non-void element, and blocks Prettier cannot parse as written. With more than 100 non-void opening tags in such input, the fallback may or may not apply.

For [ignore directives](#ignore-directives) and [notices](#notices), all affected HTML counts as one region. Separate directives jointly protect it when they cover every HTML fragment except directive fragments.

<a id="parser-agreement"></a>**Parser agreement.** The rendering comparison requires Prettier and the reference renderer to read the same input text in the region as raw HTML, in the same inline or block role and Markdown container. If they place earlier raw HTML in different Markdown constructs, as when only Prettier recognizes a footnote definition, the comparison excludes regions starting while an element opened by that HTML remains open.

When the parsers disagree about the surrounding Markdown structure in the input, the comparison excludes only rendering changes caused by that disagreement. For example, a reference link can depend on whether a line near its definition starts a list or continues a paragraph. [Stability](#stability) requires no parser agreement.

<a id="list-paragraphs"></a>**Paragraphs in lists.** When plain Prettier would move an HTML block to another [Markdown container](#document-regions), keeping it in its original container can change whether a list is loose or tight. Paragraphs in that list may gain or lose `<p>` wrappers as a result.

When Prettier removes a blank line between lists or list items and the plugin keeps an HTML block inside its task, paragraphs in the enclosing list can also lose their `<p>` wrappers.

<a id="hidden-task-definitions"></a>A task can start with a link definition that the [reference renderer](#gfm-profile) hides, as in `- [ ] [guide]: /guide`. This includes footnote syntax only when the renderer hides it as a link definition. If the definition affects spacing in the task’s list or an enclosing list, paragraphs in the affected list may gain or lose `<p>` wrappers and accepted HTML there may change layout on later passes.

**Printed layout.** Prettier measures HTML as printed when wrapping prose and padding columns. Formatted blocks must keep their [boundaries and container](#block-html). [Inline tags](#line-breaks) in formatted paragraphs must stay inline after wrapping.

<a id="rejected-regions-on-later-passes"></a>**Later passes.** The plugin may accept a previously rejected region when it reads the text plain Prettier supplied. Plain Prettier can move a rejected tag into another Markdown container or turn a rejected inline tag into a block. It can also expose a tag in a new HTML block, for example when it removes indentation from a setext heading or a link title. If no region enclosing the moved or exposed tag remains accepted, a change in which tags pair on the next pass may alter the layout of previously accepted HTML.

When plain Prettier moves a rejected tag and no region enclosing it remains accepted, previously accepted HTML may change layout on a later pass even if the same tags still pair. This exception covers only HTML that the new block absorbs or HTML in a list that the move splits, makes loose, or makes tight.

When plain Prettier moves or exposes HTML or an [ignore directive](#ignore-directives), the plugin may have to reject previously accepted HTML on a later pass. Only the HTML rejected because of that change may take on plain Prettier’s layout under this exception. For example, a link after an image can move to its own line and render as literal text. On each pass, the [rendering guarantee](#conformance) compares the result with plain Prettier’s output for the same input.

In list items, Prettier’s Markdown printer can add indentation to the continuation lines of a multi-line inline HTML comment on each pass. The stability guarantee excludes this added indentation.

<a id="html-interpretation"></a>**HTML interpretation.** Prettier and browsers can interpret tags differently. Defects in successful HTML formatting pass through. An [HTML formatter failure during layout](#errors) affects the whole Markdown container.

**Supported shapes and layout checks.** [Rejection rules](#rejected-regions) apply to every shape. Even in a [supported shape](#supported-shapes), the plugin may reject a region if it cannot verify the printed layout. Outside the supported shapes, rendering and stability are unspecified.

**Marker characters.** If the source or a trial print leaves no distinct pair of marker characters to distinguish fragments from paragraph starts, the plugin rejects every accepted region containing an unprotected HTML fragment. It chooses markers from `U+0000`–`U+001F` (except tab, line feed, and carriage return), `U+0080`–`U+009F`, and `U+0300`–`U+036F` because Prettier counts each as zero columns wide.

### Formatting Decisions

1. Prettier identifies raw HTML and protected source.
2. The plugin checks each region for acceptance.
3. Accepted HTML takes Prettier’s layout under the effective options, subject to [block](#block-html) and [inline](#inline-html) boundaries.
4. Rejected regions take plain Prettier’s text and follow the [notice rules](#notices).

### Conformance

For every input, HTML problems must leave the file formattable outside [debug mode](#notices), provided Prettier’s HTML and embedded language formatters return or throw. A rejected region’s own text must match plain Prettier’s output exactly, excluding indentation and prefixes added by Markdown containers.

The plugin may reject any number of [regions](#document-regions) even when no listed rule calls for rejection. Each such rejection covers exactly the chosen region and all regions nested within it. A required rejection must cover the specified span. Only [three cases extending to the container’s end](#rejected-regions), the [enclosing-region rule](#comments-scripts-preformatted-text), [layout errors](#errors), and [marker or nesting limits](#limits) can extend rejection beyond a region.

The examples must format exactly as shown. When several layouts satisfy the [block](#block-html) or [inline](#inline-html) rules, the choice is unspecified. If none works, the plugin rejects the region.

For each [supported region](#supported-shapes), accepted or rejected, the plugin must preserve [GFM rendering](#gfm-profile) whenever [the parsers agree on the input](#parser-agreement) and plain Prettier preserves that rendering. This covers elements, nesting, attributes, significant text, and surrounding Markdown structure, allowing for Prettier’s HTML normalization and the [limits on paragraph wrappers in lists](#list-paragraphs). Changes elsewhere, even in unsupported regions, do not by themselves limit this guarantee.

### Stability

Accepted HTML in a supported shape reaches its final layout on the first pass. With the same Prettier version, options, and plugin configuration, later passes must reproduce that HTML exactly, even if they reject it. This guarantee is subject to the limits on [hidden link definitions in tasks](#hidden-task-definitions), [later passes](#rejected-regions-on-later-passes), and [HTML interpretation](#html-interpretation).

### Output

Prettier supplies line endings and the final newline for Markdown and HTML. The plugin’s own formatting introduces no mixed line endings or extra trailing blank lines. In protected source and rejected regions, all line additions and deletions must match plain Prettier’s, even for trailing blank lines. Internal markers and formatter state never appear in the output.

### Errors

A plain Prettier error takes precedence and reaches the caller unchanged. This includes Markdown parse errors and errors formatting a JavaScript fence under `PRETTIER_DEBUG`, even when the plugin would report a rejection.

If an acceptance or layout check identifies both a violation and its region, the rule determines the rejection span. The following fallbacks use plain Prettier’s text and the usual [notice rules](#notices).

- If the HTML formatter throws during layout or the plugin cannot identify which region violated a layout rule, the fallback covers the [Markdown container](#document-regions) being laid out. Every accepted region in that container or any nested container takes plain Prettier’s text. At the root this covers the whole document.
- If a later layout check identifies only regions already rejected, every remaining region in the document falls back.

In a [supported configuration](#supported-syntax), the plugin raises its own error only when debug mode turns a notice into an error. The error names the plugin and retains any underlying error as its cause.

### Settings

The contract covers only Prettier’s Node.js API and CLI on the Node.js and Prettier versions [declared by the package](package.json). It excludes Prettier’s standalone build in every runtime.

#### GFM Profile

The reference renderer for [GitHub Flavored Markdown](https://github.github.com/gfm) is [`cmark-gfm@0.29.0.gfm.14`](https://github.com/github/cmark-gfm/tree/0.29.0.gfm.14). It renders spec examples and real documents for the [conformance comparison](#conformance), including where it differs from the written GFM specification. Prettier’s Markdown parser still [identifies fragments](#formatting-scope).

Parsing uses `CMARK_OPT_DEFAULT` with only the autolink, strikethrough, table, and task list extensions. Rendering adds only `CMARK_OPT_UNSAFE` for raw HTML. Soft breaks render as newlines. Footnotes and smart punctuation are disabled.

Comparisons use HTML before [GFM filtering](https://github.github.com/gfm#disallowed-raw-html-extension-) (`tagfilter`) or GitHub sanitization. Affected tags remain eligible for formatting. The plugin neither renders nor sanitizes documents and makes no predictions about GitHub-added attributes, stylesheets, or browser behavior. Examples show unfiltered HTML formatted by Prettier for readability.

#### Example Options

Examples use the repository’s installed Prettier with its defaults and the two settings below. An example can specify additional options for formatting the Markdown, including its raw HTML. Prettier formats the rendered HTML separately using the baseline settings without fragment overrides.

```json
{
    "printWidth": 80,
    "tabWidth": 4
}
```
