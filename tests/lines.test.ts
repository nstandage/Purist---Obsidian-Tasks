import { describe, expect, it } from 'vitest';
import { joinDoc, splitDoc } from '../src/data/lines';

describe('line endings', () => {
	it('round-trips LF and CRLF files', () => {
		for (const text of ['a\nb\nc\n', 'a\r\nb\r\nc\r\n']) {
			expect(joinDoc(splitDoc(text))).toBe(text);
		}
	});

	it('keeps the majority ending, so one stray CRLF does not rewrite an LF file', () => {
		expect(splitDoc('a\nb\r\nc\nd\n').eol).toBe('\n');
		expect(splitDoc('a\r\nb\nc\r\nd\r\n').eol).toBe('\r\n');
	});

	it('defaults to LF', () => {
		expect(splitDoc('one line').eol).toBe('\n');
	});
});
