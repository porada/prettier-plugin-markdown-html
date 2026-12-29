import type { Options as PrettierOptions } from 'prettier';

export type ParserName = 'markdown' | 'remark';

/* oxlint-disable-next-line typescript/consistent-type-definitions */
export interface PluginOptions {
	/**
	 * Keep the closing bracket on the last attribute line when formatting raw
	 * HTML fragments in Markdown. Inherits `bracketSameLine` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentBracketSameLine?: PrettierOptions['bracketSameLine'];
	/**
	 * Format embedded code in Markdown’s raw HTML fragments. Inherits
	 * `embeddedLanguageFormatting` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentEmbeddedLanguageFormatting?: PrettierOptions['embeddedLanguageFormatting'];
	/**
	 * Set the preferred line length for raw HTML fragments in Markdown.
	 * Inherits `printWidth` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentPrintWidth?: PrettierOptions['printWidth'];
	/**
	 * Use one attribute per line when formatting raw HTML fragments in
	 * Markdown. Inherits `singleAttributePerLine` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentSingleAttributePerLine?: PrettierOptions['singleAttributePerLine'];
	/**
	 * Set whitespace sensitivity for raw HTML fragments in Markdown. Inherits
	 * `htmlWhitespaceSensitivity` when unset.
	 *
	 * @default undefined
	 */
	htmlFragmentWhitespaceSensitivity?: PrettierOptions['htmlWhitespaceSensitivity'];
}

declare module 'prettier' {
	/* oxlint-disable-next-line typescript/consistent-type-definitions, typescript/no-empty-object-type */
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

export declare namespace AST {
	export type BlockScope = {
		ambiguousList?: boolean | undefined;
		ancestors: string[];
		// Only HTML blocks in accepted regions participate in layout.
		blockFragments: Pick<ReadonlySet<Node>, 'has'>;
		children: Node[];
		continuesList?: boolean | undefined;
		// When this flag is set, the container boundary ends any HTML block
		// left open by the last child.
		endsOpenBlocks: boolean;
		formattedNodes: WeakSet<Node>;
		ignoredNodes: ReadonlySet<Node>;
		prefixWidth: number;
	};

	export type InlineLayout = {
		container: ParentNode;
		paragraph: Node;
		snapshots: Map<Node, Node>;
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

export declare namespace Regions {
	export type BlockRegion = RegionBase & {
		// When an unclosed element or construct extends a run to the end of its
		// container, this list identifies the outermost regions its own blocks
		// would otherwise form, in source order.
		joinedRegions?: JoinedRegion[];
		kind: 'block';
		lastIndex: number;
		// An extended run lists its nested regions outside the joined regions
		// in source order.
		laterRegions?: Region[];
		// When present, this is the first open element beyond the limit, and
		// the region spans the container and its descendants.
		overflow?: Element;
	};

	export type ClosingTag = ClosingTagToken & Location;

	export type ClosingTagToken = {
		end: number;
		kind: 'closing-tag';
		// Tag matching uses the lowercase name.
		name: string;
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

	export type Document = {
		// Raw HTML fragments eligible for formatting appear in source order.
		fragments: Fragment[];
		// Layout skips directive targets, including descendants. The range
		// markers themselves belong to the protection but are not its targets.
		ignoredNodes: ReadonlySet<AST.Node>;
		// Each protected node maps to its outermost protection, including nodes
		// protected through an ancestor.
		protections: ReadonlyMap<AST.Node, Protection>;
		root: Container;
		source: string;
	};

	export type DocumentRegions = {
		// The enclosing HTML elements determine each container’s layout.
		containerAncestors: Map<AST.Node, string[]>;
		document: Document;
		// The outermost regions appear in source order.
		regions: Region[];
	};

	export type Element = {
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
		// Only a successful block parse can rule out an implicit closing tag.
		checkedImplicitClosures?: boolean;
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
		// Grouping assigns the region before acceptance and layout.
		region?: Region;
		// The source holds the fragment’s HTML before layout.
		readonly source: string;
		tokens: Token[];
	};

	// An inline block holds the HTML fragments of a paragraph, heading, table
	// cell, or another Markdown block with HTML children.
	export type InlineBlock = {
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
		ancestors: ReadonlyArray<Element>;
		container: Container;
		// These elements open in the region’s own fragments.
		elements: Element[];
		// These fragments belong to the region itself. Nested regions hold
		// their own fragments.
		fragments: Fragment[];
		// A region is protected when ignore directives cover it in full.
		isProtected: boolean;
		// A parent’s rejection applies to all its descendants during layout.
		isRejected: boolean;
		parent: Region | undefined;
		position: AST.Point;
		// Only the region’s own rejection can supply a notice.
		problem?: Problem | Suppression | undefined;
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
		| { cause?: unknown; kind: 'unsafe-layout'; position: AST.Point }
		| { kind: 'input'; position: AST.Point; unmatchedTag?: string }
		| { kind: 'open-elements'; position: AST.Point };

	export type Suppression = { kind: 'embedded-ignore' };

	// The opening marker identifies an ignore range. For `prettier-ignore`, the
	// ignored node identifies the protected subtree.
	export type Protection = AST.Node;

	export type Token = ClosingTag | OpaqueSource | OpeningTag;
}
