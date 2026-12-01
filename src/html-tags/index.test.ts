import { expect, test } from 'vite-plus/test';
import { isRawTextTag, isVoidTag } from './index.ts';

test('identifies raw text tag names', () => {
	expect(isRawTextTag('p')).toBe(false);
	expect(isRawTextTag('script')).toBe(true);
});

test('identifies void tag names', () => {
	expect(isVoidTag('img')).toBe(true);
	expect(isVoidTag('p')).toBe(false);
});
