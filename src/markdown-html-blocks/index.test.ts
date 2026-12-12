import { expect, test } from 'vite-plus/test';
import {
	canInterruptParagraph,
	formsHTMLBlocks,
	needsCompleteTagLine,
	readHTMLBlocks,
	readTakenInHTML,
	startsHTMLBlock,
} from './index.ts';

function isHTMLBlockSequence(text: string, source = ''): boolean {
	return formsHTMLBlocks(readHTMLBlocks(text), readHTMLBlocks(source));
}

test('accepts HTML blocks for every start condition', () => {
	expect(isHTMLBlockSequence('<pre>\nfoo\n\n    bar\n</pre>')).toBe(true);
	expect(
		isHTMLBlockSequence('<textarea id="foo">\n\n    bar\n</textarea>')
	).toBe(true);
	expect(isHTMLBlockSequence('<!-- foo\n\n    bar -->')).toBe(true);
	expect(isHTMLBlockSequence('<?foo\n\n    bar ?>')).toBe(true);
	expect(isHTMLBlockSequence('<![CDATA[foo\n\n    bar]]>')).toBe(true);
	expect(isHTMLBlockSequence('<!FOO\n\n    bar>')).toBe(true);
	expect(isHTMLBlockSequence('<div\n  id="foo"\n>\n    bar\n</div>')).toBe(
		true
	);
	expect(isHTMLBlockSequence('<a href="foo" title=\'bar\' baz>\nqux')).toBe(
		true
	);
	expect(isHTMLBlockSequence('</a>\n<img\n  src="foo.png"\n/>')).toBe(true);
});

test('accepts complete closing and self-closing tags of raw text elements', () => {
	expect(isHTMLBlockSequence('</pre>\n</div>')).toBe(true);
	expect(isHTMLBlockSequence('<pre/>')).toBe(true);
	expect(isHTMLBlockSequence('<script/>')).toBe(true);
	expect(isHTMLBlockSequence('<script />')).toBe(false);
});

test('accepts HTML blocks after blank lines and closed raw blocks', () => {
	expect(isHTMLBlockSequence('<div>\n\n   <p>foo</p>\n</div>')).toBe(true);
	expect(isHTMLBlockSequence('<!-- foo -->\n<img src="bar.png" />')).toBe(
		true
	);
	expect(isHTMLBlockSequence('<div>\n \t\n<p>foo</p>')).toBe(true);
});

test('rejects lines that start indented code blocks', () => {
	expect(isHTMLBlockSequence('    <div>')).toBe(false);
	expect(isHTMLBlockSequence('<div>\n\n    <p>foo</p>\n</div>')).toBe(false);
	expect(isHTMLBlockSequence('<div>\n\n\t<p>foo</p>\n</div>')).toBe(false);
	expect(isHTMLBlockSequence('<div>\n\n \t<p>foo</p>\n</div>')).toBe(false);
});

test('rejects lines that start paragraphs', () => {
	expect(isHTMLBlockSequence('foo')).toBe(false);
	expect(isHTMLBlockSequence('<img\n  src="foo.png"\n/>')).toBe(false);
	expect(isHTMLBlockSequence('<span>foo</span>')).toBe(false);
	expect(isHTMLBlockSequence('<div>\n\nfoo\n</div>')).toBe(false);
	expect(isHTMLBlockSequence('<!-- foo -->\nbar')).toBe(false);
	expect(isHTMLBlockSequence('</pre> foo')).toBe(false);
});

test('rejects blocks that continue past the end of the text', () => {
	expect(isHTMLBlockSequence('<script>\n  foo;</script\n>')).toBe(false);
	expect(isHTMLBlockSequence('<pre>\nfoo')).toBe(false);
	expect(isHTMLBlockSequence('<textarea>\nfoo')).toBe(false);
	expect(isHTMLBlockSequence('<!-- foo')).toBe(false);
	expect(isHTMLBlockSequence('<?foo')).toBe(false);
	expect(isHTMLBlockSequence('<![CDATA[foo')).toBe(false);
});

test('accepts blocks that the source HTML leaves open as well', () => {
	expect(
		isHTMLBlockSequence(
			'<pre class="foo">\nbar',
			'<pre   class="foo">\nbar'
		)
	).toBe(true);
	expect(isHTMLBlockSequence('<!FOO\nbar', '<!FOO\nqux')).toBe(true);
	expect(isHTMLBlockSequence('<pre>\nfoo', '<pre>\nfoo</pre>')).toBe(false);
	expect(isHTMLBlockSequence('<pre>\nfoo', '<!-- foo')).toBe(false);
	expect(isHTMLBlockSequence('<pre>\nfoo', 'foo\n<pre>\nbar')).toBe(false);
});

test('requires complete tags for block tags that parsers disagree on', () => {
	expect(isHTMLBlockSequence('<source src="foo.png" />')).toBe(true);
	expect(isHTMLBlockSequence('<search id="foo">')).toBe(true);
	expect(isHTMLBlockSequence('<source\n  src="foo.png"\n/>')).toBe(false);
	expect(isHTMLBlockSequence('<search\n  id="foo"\n>')).toBe(false);
});

test('distinguishes Prettier and GFM paragraph interruption', () => {
	expect(canInterruptParagraph('<div>foo', 'both')).toBe(true);
	expect(canInterruptParagraph('</title> foo', 'both')).toBe(true);
	expect(canInterruptParagraph('<!-- foo', 'both')).toBe(true);
	expect(canInterruptParagraph('<source>foo', 'gfm')).toBe(true);
	expect(canInterruptParagraph('<source>foo', 'prettier')).toBe(false);
	expect(canInterruptParagraph('</search> foo', 'gfm')).toBe(false);
	expect(canInterruptParagraph('</search> foo', 'prettier')).toBe(true);
	expect(canInterruptParagraph('<!DOCTYPE html>', 'both')).toBe(true);
	expect(canInterruptParagraph('<!doctype html>', 'gfm')).toBe(false);
	expect(canInterruptParagraph('<!doctype html>', 'prettier')).toBe(true);
	expect(canInterruptParagraph('<div\ffoo>', 'gfm')).toBe(true);
	expect(canInterruptParagraph('<div\ffoo>', 'prettier')).toBe(false);
	expect(canInterruptParagraph('<pre\vfoo>', 'gfm')).toBe(true);
	expect(canInterruptParagraph('<pre\vfoo>', 'prettier')).toBe(false);
});

test('recognizes mixed-case CDATA as a block start in GFM only', () => {
	const line = '<![cDaTa[foo';

	expect(canInterruptParagraph(line, 'gfm')).toBe(true);
	expect(canInterruptParagraph(line, 'prettier')).toBe(false);
	expect(startsHTMLBlock(line)).toBe(true);
	expect(isHTMLBlockSequence(`${line}]]>`)).toBe(false);
});

test('doesn’t interrupt a paragraph with a search tag delimited by `\\v` or `\\f`', () => {
	const lineWithVerticalTab = '<search\vhidden>';
	const lineWithFormFeed = '<search\fhidden>';

	expect(canInterruptParagraph(lineWithVerticalTab, 'either')).toBe(false);
	expect(startsHTMLBlock(lineWithVerticalTab, 'gfm')).toBe(true);
	expect(startsHTMLBlock(lineWithVerticalTab, 'prettier')).toBe(false);
	expect(canInterruptParagraph(lineWithFormFeed, 'either')).toBe(false);
	expect(startsHTMLBlock(lineWithFormFeed, 'gfm')).toBe(true);
	expect(startsHTMLBlock(lineWithFormFeed, 'prettier')).toBe(false);
});

test('recognizes complete Type 7 tags only outside paragraphs', () => {
	expect(startsHTMLBlock('<hgroup>')).toBe(true);
	expect(startsHTMLBlock('<meta>')).toBe(true);
	expect(startsHTMLBlock('<span>')).toBe(true);
	expect(startsHTMLBlock('<hgroup>foo')).toBe(false);
	expect(startsHTMLBlock('<meta>foo')).toBe(false);
	expect(startsHTMLBlock('<span>foo')).toBe(false);
	expect(canInterruptParagraph('<hgroup>', 'either')).toBe(false);
	expect(canInterruptParagraph('<meta>', 'either')).toBe(false);
	expect(canInterruptParagraph('<span>', 'either')).toBe(false);
});

test('recognizes tags that only GFM reads as complete as GFM block starts', () => {
	const lineWithSlash = '<a href=foo/bar>';
	const lineWithVerticalTab = '<span\vhidden>';
	const lineWithFormFeed = '<span>\f';
	const closingLineWithFormFeed = '</span> \f';

	expect(startsHTMLBlock(lineWithSlash, 'gfm')).toBe(true);
	expect(startsHTMLBlock(lineWithSlash, 'prettier')).toBe(false);
	expect(startsHTMLBlock(lineWithSlash)).toBe(true);
	expect(canInterruptParagraph(lineWithSlash, 'either')).toBe(false);
	expect(isHTMLBlockSequence(lineWithSlash)).toBe(false);
	expect(startsHTMLBlock(lineWithVerticalTab, 'gfm')).toBe(true);
	expect(startsHTMLBlock(lineWithVerticalTab, 'prettier')).toBe(false);
	expect(startsHTMLBlock(lineWithVerticalTab)).toBe(true);
	expect(canInterruptParagraph(lineWithVerticalTab, 'either')).toBe(false);
	expect(isHTMLBlockSequence(lineWithVerticalTab)).toBe(false);
	expect(startsHTMLBlock(lineWithFormFeed, 'gfm')).toBe(true);
	expect(startsHTMLBlock(lineWithFormFeed, 'prettier')).toBe(false);
	expect(startsHTMLBlock(lineWithFormFeed)).toBe(true);
	expect(canInterruptParagraph(lineWithFormFeed, 'either')).toBe(false);
	expect(isHTMLBlockSequence(lineWithFormFeed)).toBe(false);
	expect(startsHTMLBlock(closingLineWithFormFeed, 'gfm')).toBe(true);
	expect(startsHTMLBlock(closingLineWithFormFeed, 'prettier')).toBe(false);
	expect(startsHTMLBlock(closingLineWithFormFeed)).toBe(true);
	expect(canInterruptParagraph(closingLineWithFormFeed, 'either')).toBe(
		false
	);
	expect(isHTMLBlockSequence(closingLineWithFormFeed)).toBe(false);
});

test('distinguishes the self-closing delimiter from a slash in an unquoted value', () => {
	expect(isHTMLBlockSequence('<a href=foo/>')).toBe(true);
	expect(isHTMLBlockSequence('<a href="foo/bar">')).toBe(true);
	expect(isHTMLBlockSequence('<a href=foo/bar>')).toBe(false);
	expect(startsHTMLBlock('<span>\v')).toBe(false);
});

test('recognizes HTML blocks started by either grammar', () => {
	expect(startsHTMLBlock('<div>foo')).toBe(true);
	expect(startsHTMLBlock('<search>foo')).toBe(true);
	expect(startsHTMLBlock('<source>foo')).toBe(true);
	expect(startsHTMLBlock('<!doctype html>')).toBe(true);
});

test('detects HTML block starts indented fewer than four columns', () => {
	expect(startsHTMLBlock('   <div>foo')).toBe(true);
	expect(startsHTMLBlock('    <div>foo')).toBe(false);
	expect(startsHTMLBlock('\t<div>foo')).toBe(false);
	expect(startsHTMLBlock(' \t<search>foo')).toBe(false);
	expect(startsHTMLBlock('\u00A0<search>foo')).toBe(false);
	expect(canInterruptParagraph('   <div>foo', 'either')).toBe(true);
	expect(canInterruptParagraph('    <div>foo', 'either')).toBe(false);
	expect(canInterruptParagraph(' \t<search>foo', 'either')).toBe(false);
});

test('distinguishes raw text openings from complete tags on standalone lines', () => {
	expect(canInterruptParagraph('<pre>foo', 'both')).toBe(true);
	expect(canInterruptParagraph('<pre />', 'both')).toBe(true);
	expect(canInterruptParagraph('<pre/>', 'either')).toBe(false);
	expect(canInterruptParagraph('</pre>', 'either')).toBe(false);
	expect(startsHTMLBlock('<pre/>')).toBe(true);
	expect(startsHTMLBlock('   </pre>  ')).toBe(true);
	expect(startsHTMLBlock('    </pre>  ')).toBe(false);
	expect(startsHTMLBlock('</pre> foo')).toBe(false);
	expect(startsHTMLBlock('</script> foo')).toBe(false);
	expect(startsHTMLBlock('</style> foo')).toBe(false);
	expect(startsHTMLBlock('</TEXTAREA> foo')).toBe(false);
});

test('detects first tags that need a complete tag line', () => {
	expect(needsCompleteTagLine('<span title="foo">bar')).toBe(true);
	expect(needsCompleteTagLine('</pre>')).toBe(true);
	expect(needsCompleteTagLine('<hgroup>')).toBe(true);
	expect(needsCompleteTagLine('<div title="foo">bar')).toBe(false);
	expect(needsCompleteTagLine('<pre>foo')).toBe(false);
	expect(needsCompleteTagLine('<!-- foo -->')).toBe(false);
});

test('detects first tags that need a complete tag line after spaces and tabs only', () => {
	expect(needsCompleteTagLine(' \t<span title="foo">bar')).toBe(true);
	expect(needsCompleteTagLine('\u00A0<span title="foo">bar')).toBe(false);
});

test('finds the first line that doesn’t read as part of an HTML block', () => {
	expect(readHTMLBlocks('<!-- foo -->\n>').nonBlockLine).toBe(1);
	expect(readHTMLBlocks('<!-- foo\n>\nbar -->').nonBlockLine).toBeUndefined();
	expect(readHTMLBlocks('<div>\n\nfoo').nonBlockLine).toBe(2);
});

test('reads how a block that continues until a blank line takes in later HTML', () => {
	expect(readTakenInHTML('<p>foo</p>\n<p>bar</p>')).toBe('continues');
	expect(readTakenInHTML('<p>foo</p>\n\n<p>bar</p>')).toBe('ends');
	expect(readTakenInHTML('<pre>\nfoo\n\nbar\n</pre>')).toBe('splits');
});
