import { describe, expect, it } from 'vitest';
import { linkName, scalar } from '../src/data/properties';

describe('scalar', () => {
	it('reads text, and the first item of a list', () => {
		expect(scalar(' active ')).toBe('active');
		expect(scalar(['a', 'b'])).toBe('a');
		expect(scalar(undefined)).toBe('');
		expect(scalar(3)).toBe('');
	});

	it('reads an unquoted link, which YAML makes a list in a list, the same as the quoted one', () => {
		const quoted = scalar('[[Areas/Health]]');
		expect(scalar([['Areas/Health']])).toBe(quoted);
		expect(linkName(scalar([['Areas/Health']]))).toBe('Health');
		expect(linkName(scalar([['Areas/Health|Fit']]))).toBe('Fit');
		expect(linkName(scalar([['Health']]))).toBe('Health');
	});

	it('is blank for an empty list', () => {
		expect(scalar([])).toBe('');
		expect(scalar([[]])).toBe('');
	});
});
