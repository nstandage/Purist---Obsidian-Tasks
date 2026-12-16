import { describe, expect, it } from 'vitest';
import { buildLine, editLine, FieldError, normalizeTag, readFields, validDay, type Fields } from '../src/data/taskFields';
import { DEFAULT_TASKS_CONFIG, type TasksConfig } from '../src/data/types';

const emoji: TasksConfig = { ...DEFAULT_TASKS_CONFIG, globalFilter: '#task', format: 'emoji' };
const dv: TasksConfig = { ...DEFAULT_TASKS_CONFIG, globalFilter: '#task', format: 'dataview' };
const TODAY = '2026-12-15';

const edit = (raw: string, changes: Fields, config = emoji, text = 'Call the dentist') => editLine(raw, text, changes, config);
const code = (fn: () => unknown): string | null => {
	try { fn(); } catch (e) { return e instanceof FieldError ? e.field : 'other'; }
	return null;
};

describe('buildLine (emoji)', () => {
	it('builds a plain task with the global filter', () => {
		expect(buildLine({ text: 'Buy strings' }, emoji, TODAY)).toBe('- [ ] #task Buy strings');
	});
	it('does not double the filter if the text already has it', () => {
		expect(buildLine({ text: '#task Buy strings' }, emoji, TODAY)).toBe('- [ ] #task Buy strings');
	});
	it('works with no global filter', () => {
		expect(buildLine({ text: 'Buy strings' }, { ...emoji, globalFilter: '' }, TODAY)).toBe('- [ ] Buy strings');
	});
	it('writes every field in the order Tasks writes them', () => {
		const line = buildLine({ text: 'Call the dentist #context/phone', due: '2026-12-18', start: '2026-12-16', scheduled: '2026-12-17', priority: 'high', recurrence: 'every 6 months when done' }, emoji, TODAY);
		expect(line).toBe('- [ ] #task Call the dentist #context/phone ⏫ 🔁 every 6 months when done 🛫 2026-12-16 ⏳ 2026-12-17 📅 2026-12-18');
		expect(readFields(line, emoji)).toEqual({ priority: 'high', recurrence: 'every 6 months when done', start: '2026-12-16', scheduled: '2026-12-17', due: '2026-12-18' });
	});
	it('adds today as the created date only when Tasks is set to', () => {
		expect(buildLine({ text: 'x', due: '2026-12-18' }, { ...emoji, setCreatedDate: true }, TODAY)).toBe('- [ ] #task x ➕ 2026-12-15 📅 2026-12-18');
		expect(buildLine({ text: 'x' }, emoji, TODAY)).not.toContain('➕');
	});
	it('priority none and null write no priority', () => {
		expect(buildLine({ text: 'x', priority: 'none' }, emoji, TODAY)).toBe('- [ ] #task x');
		expect(buildLine({ text: 'x', priority: null }, emoji, TODAY)).toBe('- [ ] #task x');
	});
	it('every priority has its own symbol', () => {
		const symbols = (['highest', 'high', 'medium', 'low', 'lowest'] as const).map((p) => Array.from(buildLine({ text: 'x', priority: p }, emoji, TODAY)).pop());
		expect(symbols.join('')).toBe('🔺⏫🔼🔽⏬');
	});
	it('needs text', () => {
		expect(code(() => buildLine({ due: '2026-12-18' }, emoji, TODAY))).toBe('text');
		expect(code(() => buildLine({ text: '   ' }, emoji, TODAY))).toBe('text');
	});
	it('adds tags into the text', () => {
		expect(buildLine({ text: 'x #a', addTags: ['b', '#a'] }, emoji, TODAY)).toBe('- [ ] #task x #a #b');
	});
});

describe('buildLine (dataview)', () => {
	it('writes fields in brackets', () => {
		const line = buildLine({ text: 'Call', due: '2026-12-18', priority: 'high', recurrence: 'every week' }, dv, TODAY);
		expect(line).toBe('- [ ] #task Call [priority:: high] [repeat:: every week] [due:: 2026-12-18]');
		expect(readFields(line, dv)).toEqual({ priority: 'high', recurrence: 'every week', due: '2026-12-18' });
	});
});

describe('editLine: each field added, changed and cleared', () => {
	const cases: { name: string; field: keyof Fields; value: string; text: Record<'emoji' | 'dataview', string> }[] = [
		{ name: 'due', field: 'due', value: '2026-12-25', text: { emoji: '📅 2026-12-25', dataview: '[due:: 2026-12-25]' } },
		{ name: 'start', field: 'start', value: '2026-12-25', text: { emoji: '🛫 2026-12-25', dataview: '[start:: 2026-12-25]' } },
		{ name: 'scheduled', field: 'scheduled', value: '2026-12-25', text: { emoji: '⏳ 2026-12-25', dataview: '[scheduled:: 2026-12-25]' } },
		{ name: 'recurrence', field: 'recurrence', value: 'every 2 weeks', text: { emoji: '🔁 every 2 weeks', dataview: '[repeat:: every 2 weeks]' } },
	];
	for (const [label, config, key] of [['emoji', emoji, 'emoji'], ['dataview', dv, 'dataview']] as const) {
		for (const c of cases) {
			it(`${label}: ${c.name}`, () => {
				const bare = '- [ ] #task Call the dentist';
				const added = edit(bare, { [c.field]: c.value }, config);
				expect(added).toBe(`${bare} ${c.text[key]}`);
				const other = c.field === 'due' ? '2027-01-01' : c.field === 'recurrence' ? 'every day' : '2027-01-01';
				const changed = edit(added, { [c.field]: other }, config);
				expect(readFields(changed, config)![c.field === 'recurrence' ? 'recurrence' : (c.field as 'due')]).toBe(other);
				expect(edit(added, { [c.field]: null }, config)).toBe(bare);
			});
		}
		it(`${label}: priority added, changed, cleared`, () => {
			const bare = '- [ ] #task Call the dentist';
			const high = edit(bare, { priority: 'high' }, config);
			expect(readFields(high, config)).toEqual({ priority: 'high' });
			const low = edit(high, { priority: 'low' }, config);
			expect(readFields(low, config)).toEqual({ priority: 'low' });
			expect(edit(low, { priority: 'none' }, config)).toBe(bare);
			expect(edit(high, { priority: null }, config)).toBe(bare);
		});
	}
});

describe('editLine leaves everything else byte for byte', () => {
	const busy = '\t\t- [/] #task Call the dentist #context/phone ⏫ 🔁 every week 🏁 delete ➕ 2026-12-01 🛫 2026-12-16 ⏳ 2026-12-17 📅 2026-12-18 🆔 abc123 ⛔ def456,ghi789 ^block-1';
	it('keeps indentation, marker, status, ids, dependencies, on-completion, created, block link', () => {
		const out = edit(busy, { due: '2027-02-02' });
		expect(out).toBe(busy.replace('📅 2026-12-18', '📅 2027-02-02'));
	});
	it('a no-op edit returns the same line', () => {
		expect(edit(busy, {})).toBe(busy);
		expect(edit(busy, { due: '2026-12-18', priority: 'high' })).toBe(busy);
	});
	it('changes one field without touching the text before or after', () => {
		const out = edit(busy, { scheduled: null });
		expect(out).toBe(busy.replace(' ⏳ 2026-12-17', ''));
		expect(readFields(out, emoji)).toEqual({ ...readFields(busy, emoji), scheduled: undefined });
	});
	it('a block link stays last, also when a field is added', () => {
		const out = edit('- [ ] #task Call the dentist ^abc', { due: '2026-12-25' });
		expect(out).toBe('- [ ] #task Call the dentist 📅 2026-12-25 ^abc');
	});
	it('a new field goes after the fields Tasks writes before it', () => {
		const out = edit('- [ ] #task x ⏫ 🛫 2026-12-16 🆔 abc', { due: '2026-12-25' });
		expect(out).toBe('- [ ] #task x ⏫ 🛫 2026-12-16 📅 2026-12-25 🆔 abc');
	});
	it('keeps odd emoji forms (variation selector, alternative symbols) when changing a date', () => {
		expect(edit('- [ ] #task x 📅️ 2026-12-18', { due: '2027-01-01' })).toBe('- [ ] #task x 📅️ 2027-01-01');
		expect(edit('- [ ] #task x 📆 2026-12-18', { due: '2027-01-01' })).toBe('- [ ] #task x 📆 2027-01-01');
		expect(edit('- [ ] #task x ⌛ 2026-12-18', { scheduled: '2027-01-01' })).toBe('- [ ] #task x ⌛ 2027-01-01');
		expect(edit('- [ ] #task x 📅2026-12-18', { due: '2027-01-01' })).toBe('- [ ] #task x 📅2027-01-01');
	});
	it('does not treat a date inside the title as a field', () => {
		const raw = '- [ ] #task Plan 📅 something else 🛫 2026-12-16';
		expect(readFields(raw, emoji)).toEqual({ start: '2026-12-16' });
		expect(edit(raw, { due: '2027-01-01' }, emoji, 'Plan 📅 something else')).toBe('- [ ] #task Plan 📅 something else 📅 2027-01-01 🛫 2026-12-16'.replace('📅 2027-01-01 🛫 2026-12-16', '🛫 2026-12-16 📅 2027-01-01'));
	});
	it('tags after dates are part of the line and survive a date change', () => {
		const raw = '- [ ] #task Call 📅 2026-12-18 #later';
		// Tasks reads from the end, so a trailing tag stops field parsing: the date is in the description.
		expect(readFields(raw, emoji)).toEqual({});
		expect(edit(raw, { priority: 'high' }, emoji, 'Call 📅 2026-12-18 #later')).toBe('- [ ] #task Call 📅 2026-12-18 #later ⏫');
	});
	it('handles a nested subtask line with a plain checkbox', () => {
		expect(edit('    - [ ] sub', { due: '2026-12-25' }, emoji, 'sub')).toBe('    - [ ] sub 📅 2026-12-25');
	});
	it('works on dataview lines with brackets and parentheses', () => {
		const raw = '- [ ] #task Call (due:: 2026-12-18) [priority:: high] ^b';
		expect(readFields(raw, dv)).toEqual({ due: '2026-12-18', priority: 'high' });
		expect(edit(raw, { due: '2027-01-01' }, dv)).toBe('- [ ] #task Call (due:: 2027-01-01) [priority:: high] ^b');
		expect(edit(raw, { priority: null }, dv)).toBe('- [ ] #task Call (due:: 2026-12-18) ^b');
	});
});

describe('editLine: text and tags', () => {
	const raw = '- [ ] #task Call the dentist #context/phone ⏫ 📅 2026-12-18 ^id1';
	it('changes the text with retitleLine and leaves the fields', () => {
		expect(edit(raw, { text: 'Phone the dentist #context/phone' }, emoji, 'Call the dentist #context/phone')).toBe(
			'- [ ] #task Phone the dentist #context/phone ⏫ 📅 2026-12-18 ^id1',
		);
	});
	it('changes text and a field together', () => {
		const out = edit(raw, { text: 'Phone the dentist', due: null }, emoji, 'Call the dentist #context/phone');
		expect(out).toBe('- [ ] #task Phone the dentist ⏫ ^id1');
	});
	it('adds and removes tags in the text', () => {
		const added = edit(raw, { addTags: ['urgent'] }, emoji, 'Call the dentist #context/phone');
		expect(added).toBe('- [ ] #task Call the dentist #context/phone #urgent ⏫ 📅 2026-12-18 ^id1');
		const removed = edit(raw, { removeTags: ['#context/phone'] }, emoji, 'Call the dentist #context/phone');
		expect(removed).toBe('- [ ] #task Call the dentist ⏫ 📅 2026-12-18 ^id1');
	});
	it('adding a tag the task already has changes nothing', () => {
		expect(edit(raw, { addTags: ['#context/phone'] }, emoji, 'Call the dentist #context/phone')).toBe(raw);
	});
	it('refuses to remove all the text', () => {
		expect(code(() => edit('- [ ] #task #only', { removeTags: ['only'] }, emoji, '#only'))).toBe('text');
	});
	it('reports a title it cannot find instead of guessing', () => {
		expect(code(() => edit(raw, { text: 'New' }, emoji, 'Text that is not in the line'))).toBe('text');
	});
});

describe('validation', () => {
	const line = '- [ ] #task x';
	it('rejects line breaks in text and recurrence', () => {
		expect(code(() => edit(line, { text: 'a\nb' }))).toBe('text');
		expect(code(() => edit(line, { text: 'a\r\nb' }))).toBe('text');
		expect(code(() => edit(line, { recurrence: 'every day\n' }))).toBe('recurrence');
		expect(code(() => buildLine({ text: 'a b' }, emoji, TODAY))).toBe('text');
	});
	it('rejects blank or null text, blank recurrence, bad dates and priorities', () => {
		expect(code(() => edit(line, { text: '' }))).toBe('text');
		expect(code(() => edit(line, { text: null as unknown as string }))).toBe('text');
		expect(code(() => edit(line, { recurrence: '  ' }))).toBe('recurrence');
		expect(code(() => edit(line, { recurrence: 'every week ✨' }))).toBe('recurrence');
		for (const d of ['2026-13-01', '2026-02-30', '12/25/2026', '2026-1-5', 'tomorrow', '']) expect(code(() => edit(line, { due: d }))).toBe('due');
		expect(code(() => edit(line, { priority: 'urgent' as never }))).toBe('priority');
		expect(code(() => edit(line, { colour: 'red' } as never))).toBe('colour');
	});
	it('null clears a field, undefined leaves it', () => {
		const raw = '- [ ] #task x 📅 2026-12-18';
		expect(edit(raw, { due: undefined }, emoji, 'x')).toBe(raw);
		expect(edit(raw, { due: null }, emoji, 'x')).toBe('- [ ] #task x');
	});
	it('validDay and normalizeTag', () => {
		expect(validDay('2028-02-29')).toBe(true);
		expect(validDay('2027-02-29')).toBe(false);
		expect(normalizeTag('a')).toBe('#a');
		expect(normalizeTag('#a/b')).toBe('#a/b');
		expect(() => normalizeTag('a b')).toThrow();
		expect(() => normalizeTag('')).toThrow();
	});
});

describe('text that looks like a field (the check against Tasks catches what this can build)', () => {
	it('a title that ends in a date is read as that date', () => {
		const line = buildLine({ text: 'Pay rent 📅 2026-12-01' }, emoji, TODAY);
		expect(readFields(line, emoji)).toEqual({ due: '2026-12-01' });
	});
});

describe('CRLF', () => {
	it('a line ending read with its \\r removed edits cleanly (lines are split before they get here)', () => {
		expect(edit('- [ ] #task x 📅 2026-12-18', { due: '2026-12-19' }, emoji, 'x')).toBe('- [ ] #task x 📅 2026-12-19');
	});
});
