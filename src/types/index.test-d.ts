import type { Options as PrettierOptions } from 'prettier';
import type { AST, ParserName, PrettierWithDebug, Regions } from './index.d.ts';
import { expectTypeOf, test } from 'vite-plus/test';

test('exposes valid types', () => {
	expectTypeOf<AST.BlockScope>().toBeObject();
	expectTypeOf<AST.Fragment>().toBeObject();
	expectTypeOf<AST.HTMLNode>().toBeObject();
	expectTypeOf<AST.InlineLayout>().toBeObject();
	expectTypeOf<AST.Node>().toBeObject();
	expectTypeOf<AST.ParentNode>().toBeObject();
	expectTypeOf<AST.Point>().toBeObject();
	expectTypeOf<AST.Position>().toBeObject();
	expectTypeOf<AST.RootNode>().toBeObject();

	expectTypeOf<ParserName>().toEqualTypeOf<'markdown' | 'remark'>();
	expectTypeOf<PrettierWithDebug>().toBeObject();

	expectTypeOf<Regions.BlockRegion>().toBeObject();
	expectTypeOf<Regions.ClosingTag>().toBeObject();
	expectTypeOf<Regions.ClosingTagToken>().toBeObject();
	expectTypeOf<Regions.Container>().toBeObject();
	expectTypeOf<Regions.Corrections>().toBeObject();
	expectTypeOf<Regions.Document>().toBeObject();
	expectTypeOf<Regions.DocumentRegions>().toBeObject();
	expectTypeOf<Regions.Element>().toBeObject();
	expectTypeOf<Regions.Fragment>().toBeObject();
	expectTypeOf<Regions.InlineBlock>().toBeObject();
	expectTypeOf<Regions.InlineRegion>().toBeObject();
	expectTypeOf<Regions.JoinedRegion>().toBeObject();
	expectTypeOf<Regions.Location>().toBeObject();
	expectTypeOf<Regions.OpaqueConstruct>().toBeString();
	expectTypeOf<Regions.OpaqueSource>().toBeObject();
	expectTypeOf<Regions.OpaqueToken>().toBeObject();
	expectTypeOf<Regions.OpeningTag>().toBeObject();
	expectTypeOf<Regions.OpeningTagToken>().toBeObject();
	expectTypeOf<Regions.Problem>().toBeObject();
	expectTypeOf<Regions.Protection>().toBeObject();
	expectTypeOf<Regions.Region>().toBeObject();
	expectTypeOf<Regions.Suppression>().toBeObject();
	expectTypeOf<Regions.Token>().toBeObject();
	expectTypeOf<Regions.Verdict>().toBeObject();
});

test('extends Prettier’s `Options`', () => {
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('htmlFragmentBracketSameLine')
		.toEqualTypeOf<PrettierOptions['bracketSameLine']>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('htmlFragmentEmbeddedLanguageFormatting')
		.toEqualTypeOf<PrettierOptions['embeddedLanguageFormatting']>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('htmlFragmentPrintWidth')
		.toEqualTypeOf<PrettierOptions['printWidth']>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('htmlFragmentSingleAttributePerLine')
		.toEqualTypeOf<PrettierOptions['singleAttributePerLine']>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('htmlFragmentWhitespaceSensitivity')
		.toEqualTypeOf<PrettierOptions['htmlWhitespaceSensitivity']>();
});
