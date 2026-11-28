<p align="center">
    <a href="https://github.com/porada/prettier-plugin-markdown-html">
        <picture>
            <source
                srcset="https://github.com/porada/prettier-plugin-markdown-html/blob/main/.github/assets/prettier-plugin-markdown-html-dark-scheme@3x.png?raw=true"
                media="(prefers-color-scheme: dark)"
            />
            <source
                srcset="https://github.com/porada/prettier-plugin-markdown-html/blob/main/.github/assets/prettier-plugin-markdown-html-light-scheme@3x.png?raw=true"
                media="(prefers-color-scheme: light)"
            />
            <img
                src="https://github.com/porada/prettier-plugin-markdown-html/blob/main/.github/assets/prettier-plugin-markdown-html-light-scheme@3x.png?raw=true"
                width="520"
                alt=""
            />
        </picture>
    </a>
</p>

<h1 align="center">prettier-plugin-markdown&#8209;html</h1>

<p align="center">Format raw HTML in&nbsp;Markdown with&nbsp;Prettier.</p>

<p align="center">
    <a href="https://npmx.dev/package/prettier-plugin-markdown-html"
        ><img
            src="https://img.shields.io/npm/v/prettier-plugin-markdown-html?style=flat-square"
            alt=""
    /></a>
    <a href="https://github.com/porada/prettier-plugin-markdown-html/actions/workflows/test.yaml"
        ><img
            src="https://img.shields.io/github/actions/workflow/status/porada/prettier-plugin-markdown-html/test.yaml?style=flat-square"
            alt=""
    /></a>
    <a href="https://codecov.io/github/porada/prettier-plugin-markdown-html"
        ><img
            src="https://img.shields.io/codecov/c/github/porada/prettier-plugin-markdown-html?style=flat-square"
            alt=""
    /></a>
</p>

<div>&nbsp;</div>

## Overview

This plugin adds an extra level of consistency to Markdown files by formatting raw HTML fragments.

- Works with `README.md` and any other GitHub-Flavored Markdown document.
- Respects Prettier’s built-in HTML options.
- Comes without any additional dependencies.

## Install

```sh
npm install --save-dev prettier-plugin-markdown-html
```

```sh
pnpm add --save-dev prettier-plugin-markdown-html
```

## Usage

Reference `prettier-plugin-markdown-html` in your [Prettier config](https://prettier.io/docs/configuration):

```json
{
    "plugins": [
        "prettier-plugin-markdown-html"
    ]
}
```

If another plugin supplies a compatible `markdown` or `remark` parser, list it before `prettier-plugin-markdown-html` so raw HTML still gets formatted.

If your plugin copies a parser exported by `prettier-plugin-markdown-html`, register the copy as `markdown` or `remark` to format raw HTML. In your plugin’s `printers` object, map `parser.astFormat` to the exported `printers[parser.astFormat]`. To use Prettier’s ordinary Markdown printer, set the copy’s `astFormat` to `mdast`.

When your wrapper calls the exported parser, forward the `astFormat`, `locStart`, and `locEnd` values that Prettier set for your wrapper. Keep the wrapper’s plugin in `options.plugins` during the call so the exported parser can follow the registration order even when two parsers share those values.

## Options

In addition to Prettier’s [built-in options](https://prettier.io/docs/options) that affect HTML formatting, `prettier-plugin-markdown-html` offers additional configuration options.

```ts
interface PluginOptions {
    /**
     * Keep the closing bracket on the last attribute line in raw HTML. Inherits
     * `bracketSameLine` when unset.
     *
     * @default undefined
     */
    htmlFragmentBracketSameLine?: boolean | undefined;
    /**
     * Format embedded code in raw HTML. `auto` formats languages Prettier
     * recognizes. `off` leaves embedded code as written. Inherits
     * `embeddedLanguageFormatting` when unset.
     *
     * @default undefined
     */
    htmlFragmentEmbeddedLanguageFormatting?: 'auto' | 'off' | undefined;
    /**
     * Set the preferred line length for raw HTML fragments. Inherits
     * `printWidth` when unset.
     *
     * @default undefined
     */
    htmlFragmentPrintWidth?: number | undefined;
    /**
     * Use one attribute per line in raw HTML. Inherits `singleAttributePerLine`
     * when unset.
     *
     * @default undefined
     */
    htmlFragmentSingleAttributePerLine?: boolean | undefined;
    /**
     * Set whitespace sensitivity for raw HTML. `css` follows each element’s
     * default CSS display value. `strict` treats whitespace around tags as
     * significant. `ignore` treats it as insignificant. Inherits
     * `htmlWhitespaceSensitivity` when unset.
     *
     * @default undefined
     */
    htmlFragmentWhitespaceSensitivity?: 'css' | 'strict' | 'ignore' | undefined;
}
```

## Related

- [**@standard-config/prettier**](https://github.com/standard-config/prettier)
- [**prettier-plugin-expand-json**](https://github.com/porada/prettier-plugin-expand-json)
- [**prettier-plugin-yaml**](https://github.com/porada/prettier-plugin-yaml)

## License

MIT © [Dom Porada](https://dom.engineering)
