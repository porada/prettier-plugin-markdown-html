import type { Options as PrettierOptions } from 'prettier';

export type ParserName = 'markdown' | 'remark';

export interface PluginOptions {
	/**
	 * Keep the closing bracket on the last attribute line in raw HTML. Inherits
	 * `bracketSameLine` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentBracketSameLine?: PrettierOptions['bracketSameLine'];
	/**
	 * Format embedded code in raw HTML. `auto` formats languages Prettier
	 * recognizes. `off` leaves embedded code as written. Inherits
	 * `embeddedLanguageFormatting` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentEmbeddedLanguageFormatting?: PrettierOptions['embeddedLanguageFormatting'];
	/**
	 * Set the preferred line length for raw HTML fragments. Inherits
	 * `printWidth` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentPrintWidth?: PrettierOptions['printWidth'];
	/**
	 * Use one attribute per line in raw HTML. Inherits `singleAttributePerLine`
	 * when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentSingleAttributePerLine?: PrettierOptions['singleAttributePerLine'];
	/**
	 * Set whitespace sensitivity for raw HTML. `css` follows each element’s
	 * default CSS display value. `strict` treats whitespace around tags as
	 * significant. `ignore` treats it as insignificant. Inherits
	 * `htmlWhitespaceSensitivity` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentWhitespaceSensitivity?: PrettierOptions['htmlWhitespaceSensitivity'];
}

declare module 'prettier' {
	interface Options extends PluginOptions {}
}

// Prettier exposes these debugging functions without declaring them.
export type PrettierWithDebug = {
	__debug: {
		formatAST: (
			ast: unknown,
			options: PrettierOptions
		) => Promise<{ formatted: string }>;
		parse: (text: string, options: PrettierOptions) => Promise<unknown>;
	};
};

export namespace AST {
	export type BlockScope = {
		ancestors: string[];
		// Only HTML blocks in accepted regions belong to this set.
		blockFragments: ReadonlySet<Node>;
		children: Node[];
		// When this flag is set, the container boundary ends any HTML block
		// left open by the last child.
		endsOpenBlocks: boolean;
		formattedNodes: WeakSet<Node>;
		ignoredNodes: ReadonlySet<Node>;
		isListItem: boolean;
		// In a tight list item, Prettier prints each child on the line after
		// the previous one, with no blank lines between or after the children.
		isPrintedTight: boolean;
		prefixWidth: number;
	};

	export type InlineLayout = {
		container?: Node;
		paragraph: Node;
	};

	export type Fragment = {
		blockType: Node['type'];
		node: HTMLNode;
		parent: Node;
	};

	export type Point = {
		column: number;
		line: number;
		offset?: number;
	};

	export type Position = {
		end: Point;
		start: Point;
	};

	export type Node = {
		children?: Node[];
		position?: Position | undefined;
		type?: string;
		value?: string;
	};

	export type HTMLNode = Node & {
		type: 'html';
		value: string;
	};

	export type ParentNode = Node & {
		children: Node[];
	};

	export type RootNode = Node & {
		children: Node[];
		type: 'root';
	};
}

export namespace Regions {
	export type BlockRegion = {
		// Within the container’s children, the first and last indices mark the
		// inclusive bounds of this run of sibling blocks.
		firstIndex: number;
		// When an unclosed element or construct extends a run to the end of its
		// container, this list identifies the outermost regions its own blocks
		// would otherwise form, in source order.
		joinedRegions?: JoinedRegion[];
		kind: 'block';
		lastIndex: number;
		// An extended run lists its nested regions outside the joined regions
		// in source order.
		laterRegions?: Region[];
		nodes: AST.Node[];
		// When present, this is the first open element beyond the limit, and
		// the region spans the container and its descendants.
		overflow?: Element;
	} & RegionBase;

	export type ClosingTag = ClosingTagToken & Location;

	export type ClosingTagToken = {
		end: number;
		kind: 'closing-tag';
		// Tag matching uses the lowercase name.
		name: string;
		// The source name keeps its original spelling.
		sourceName: string;
		start: number;
	};

	// Raw tags pair within the document root, a block quote, or a list item.
	// Each has its own container.
	export type Container = {
		// The container’s direct HTML block children appear in source order.
		blocks: Fragment[];
		containers: Container[];
		// The index selects the containing block among the parent’s children.
		// It points to the block quote itself or to the list holding the item.
		index: number | undefined;
		inlines: InlineBlock[];
		kind: 'blockquote' | 'listItem' | 'root';
		node: AST.ParentNode;
		parent: Container | undefined;
	};

	// Corrections apply to closing tags.
	export type Corrections = {
		// Map each corrected closing tag to its replacement text or an empty
		// string to remove it. Tag matching skips these tags.
		closingTags?: ReadonlyMap<ClosingTag, string>;
	};

	export type Document = {
		// Raw HTML fragments eligible for formatting appear in source order.
		fragments: Fragment[];
		// Each protected node maps to its outermost protection, including nodes
		// protected through an ancestor.
		protections: ReadonlyMap<AST.Node, Protection>;
		root: Container;
		source: string;
	};

	export type DocumentRegions = {
		corrections: Corrections;
		document: Document;
		// The outermost regions appear in source order.
		regions: Region[];
	};

	export type Element = {
		closing: ClosingTag | undefined;
		// An element can end at its own closing tag, an enclosing element’s
		// closing tag, or a later tag that Prettier reads as closing it within
		// the same HTML block. Only void elements end at their opening tag.
		// Unclosed elements extend to the end of their container.
		end:
			| 'closing-tag'
			| 'enclosing'
			| 'implicit'
			| 'opening-tag'
			| 'unclosed';
		// An ancestor’s closing tag can also end this element.
		endTag: ClosingTag | undefined;
		name: string;
		opening: OpeningTag;
		parent: Element | undefined;
	};

	// Prettier’s Markdown parser reads this stretch of source as HTML.
	export type Fragment = {
		// For inline HTML, this is the enclosing Markdown block.
		block: AST.Node | undefined;
		container: Container;
		// This index locates the fragment’s block within its container.
		index: number;
		isBlock: boolean;
		// This flag marks HTML in shortcut and collapsed reference labels.
		isInReferenceLabel: boolean;
		node: AST.HTMLNode;
		// This field identifies the outermost protected group containing the
		// fragment, if any.
		protection: Protection | undefined;
		// The source holds the fragment’s HTML before corrections or layout.
		readonly source: string;
		tokens: Token[];
	};

	// An inline block holds the HTML fragments of a paragraph, heading, table
	// cell, or another Markdown block with HTML children.
	export type InlineBlock = {
		container: Container;
		fragments: Fragment[];
		index: number;
		// A source setext heading participates only in finding open text spans.
		isSetext: boolean;
		node: AST.Node;
	};

	export type InlineRegion = RegionBase & {
		index: number;
		kind: 'inline';
		// This node holds the inline HTML in Markdown.
		node: AST.Node;
	};

	// A joined region spans sibling blocks within an extended region. No closed
	// element crosses its boundaries.
	export type JoinedRegion = {
		// Within the container’s children, the first and last indices mark the
		// inclusive bounds of this run of sibling blocks.
		firstIndex: number;
		// The fragments exclude those of runs nested inside this one.
		fragments: Fragment[];
		isProtected: boolean;
		lastIndex: number;
	};

	// A location ties a token to its fragment and its Markdown source position.
	export type Location = {
		fragment: Fragment;
		position: AST.Point;
	};

	// Tag-like text is literal inside these constructs. A tag left incomplete
	// at the end of its fragment also counts.
	export type OpaqueConstruct =
		| 'cdata'
		| 'comment'
		| 'declaration'
		| 'incomplete-tag'
		| 'processing-instruction'
		| 'raw-text';

	export type OpaqueToken = {
		construct: OpaqueConstruct;
		// An unfinished construct has no end offset in the scanned HTML.
		end: number | undefined;
		kind: 'opaque';
		start: number;
	};

	export type OpaqueSource = Location & OpaqueToken;

	export type OpeningTag = Location & OpeningTagToken;

	export type OpeningTagToken = {
		end: number;
		isSelfClosing: boolean;
		kind: 'opening-tag';
		// Tag matching uses the lowercase name.
		name: string;
		// The source name keeps its original spelling.
		sourceName: string;
		start: number;
	};

	export type Region = BlockRegion | InlineRegion;

	type RegionBase = {
		// The region’s open ancestors appear outermost first, including
		// elements opened outside its Markdown container.
		ancestors: Element[];
		container: Container;
		// These elements open in the region’s own fragments.
		elements: Element[];
		// These fragments belong to the region itself. Nested regions hold
		// their own fragments.
		fragments: Fragment[];
		// A region is protected when ignore directives cover it in full.
		isProtected: boolean;
		parent: Region | undefined;
		position: AST.Point;
		// Nested regions appear in source order.
		regions: Region[];
		unpairedClosingTags: ClosingTag[];
	};

	// Each problem carries a Markdown source position for rejection notices.
	export type Problem =
		| {
				cause: unknown;
				kind: 'unformattable';
				position: AST.Point;
		  }
		| { kind: 'input'; position: AST.Point }
		| { kind: 'open-elements'; position: AST.Point };

	export type Suppression = { kind: 'embedded-ignore' };

	// An ignore directive protects sibling nodes. A `prettier-ignore` comment
	// covers the next node, and a range covers the nodes within it.
	export type Protection = {
		kind: 'next' | 'range';
		nodes: AST.Node[];
	};

	export type Token = ClosingTag | OpaqueSource | OpeningTag;

	export type Verdict =
		| { isAccepted: false; problem: Problem | Suppression }
		| { isAccepted: true };
}
