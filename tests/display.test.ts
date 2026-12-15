import { describe, expect, it } from 'vitest';
import { segments } from '../src/data/display';

describe('segments', () => {
	it('does not throw on a stray percent sign in a link target', () => {
		expect(segments('see [50%](50%) off')).toEqual([
			{ kind: 'text', value: 'see ' },
			{ kind: 'link', value: '50%', target: '50%' },
			{ kind: 'text', value: ' off' },
		]);
	});

	it('still decodes an encoded note path', () => {
		expect(segments('[a](My%20Note.md)')).toEqual([{ kind: 'link', value: 'a', target: 'My Note.md' }]);
	});

	it('leaves trailing punctuation out of a bare url', () => {
		expect(segments('go to https://example.com/a, then https://example.com.')).toEqual([
			{ kind: 'text', value: 'go to ' },
			{ kind: 'url', value: 'https://example.com/a', target: 'https://example.com/a' },
			{ kind: 'text', value: ', then ' },
			{ kind: 'url', value: 'https://example.com', target: 'https://example.com' },
			{ kind: 'text', value: '.' },
		]);
	});

	it('keeps punctuation inside a url', () => {
		expect(segments('https://example.com/a.b?x=1')).toEqual([
			{ kind: 'url', value: 'https://example.com/a.b?x=1', target: 'https://example.com/a.b?x=1' },
		]);
	});
});
