import { describe, expect, it } from 'vitest';
import { locate, titleOf, type ApiRef, type LocateInput } from '../src/data/locate';

const RAW = '- [ ] #task Call the dentist 📅 2026-12-18';
const ref = (over: Partial<ApiRef> = {}): ApiRef => ({ path: 'Inbox.md', line: 2, raw: RAW, fileCopies: 1, vaultCopies: 1, ...over });
const run = (lines: string[] | null, over: Partial<LocateInput> = {}, r = ref()) =>
	locate({ ref: r, lines, elsewhere: [], inNote: [], globalFilter: '#task', ...over });

describe('locate', () => {
	it('uses the same place', () => {
		expect(run(['a', 'b', RAW])).toMatchObject({ ok: true, line: 2, path: 'Inbox.md' });
	});
	it('follows shifted lines', () => {
		expect(run(['x', 'y', 'a', 'b', RAW])).toMatchObject({ ok: true, line: 4 });
		expect(run([RAW, 'a'])).toMatchObject({ ok: true, line: 0 });
	});
	it('conflicts when the number of copies in the note differs', () => {
		const result = run(['a', 'b', RAW, RAW]);
		expect(result).toMatchObject({ ok: false, reason: 'copies_changed' });
		// The reverse: the snapshot had two, one has been handled elsewhere.
		expect(run(['a', 'b', RAW], {}, ref({ fileCopies: 2 }))).toMatchObject({ ok: false, reason: 'copies_changed' });
	});
	it('with duplicates, picks the one at its line, or the closest', () => {
		const two = ref({ fileCopies: 2, line: 3 });
		expect(run(['a', RAW, 'b', RAW], {}, two)).toMatchObject({ ok: true, line: 3 });
		expect(run([RAW, 'a', 'b', 'c', 'd', RAW], {}, ref({ fileCopies: 2, line: 4 }))).toMatchObject({ ok: true, line: 5 });
	});
	it('conflicts when two copies are equally close', () => {
		expect(run([RAW, 'a', RAW], {}, ref({ fileCopies: 2, line: 1 }))).toMatchObject({ ok: false, reason: 'ambiguous' });
	});
	it('finds a task that moved to another note, only if it was unique and there is one copy', () => {
		const elsewhere = [{ path: '4. Projects/Car.md', line: 9 }];
		expect(run(['nothing here'], { elsewhere })).toMatchObject({ ok: true, path: '4. Projects/Car.md', line: 9 });
		expect(run(null, { elsewhere })).toMatchObject({ ok: true, path: '4. Projects/Car.md' });
		// It was not unique in the vault: a twin elsewhere may be a different task.
		expect(run(['x'], { elsewhere }, ref({ vaultCopies: 2 }))).toMatchObject({ ok: false, reason: 'not_found' });
		// Two copies elsewhere now.
		expect(run(['x'], { elsewhere: [...elsewhere, { path: 'z.md', line: 1 }] })).toMatchObject({ ok: false, reason: 'copies_changed' });
	});
	it('a completed twin in another note is not found, so the wrong task is never completed', () => {
		// Completed elsewhere: Tasks no longer lists it, so `elsewhere` is empty.
		expect(run(['x'], { elsewhere: [] })).toMatchObject({ ok: false, reason: 'not_found' });
	});
	it('edited text is not found, and offers the same title on another line as a candidate', () => {
		const edited = '- [ ] #task Call the dentist 📅 2026-12-25';
		const result = run(['a', 'b', 'c', 'd', 'e', edited], { inNote: [{ line: 5, raw: edited }, { line: 7, raw: '- [ ] #task Other' }] });
		expect(result).toMatchObject({ ok: false, reason: 'not_found' });
		expect(result.ok === false && result.candidates).toEqual([{ line: 5, raw: edited }]);
	});
	it('offers at most five candidates, never the task itself', () => {
		const inNote = Array.from({ length: 9 }, (_, i) => ({ line: 10 + i, raw: `- [ ] #task Call the dentist 📅 2027-01-0${i + 1}` }));
		const result = run(['x'], { inNote: [{ line: 2, raw: RAW }, ...inNote] });
		expect(result.ok === false && result.candidates).toHaveLength(5);
		expect(result.ok === false && result.candidates.some((c) => c.raw === RAW)).toBe(false);
	});
	it('does not locate by the same text in a different note when it still exists in its own', () => {
		expect(run(['x', 'y', RAW], { elsewhere: [{ path: 'other.md', line: 0 }] })).toMatchObject({ ok: true, path: 'Inbox.md' });
	});
});

describe('titleOf', () => {
	it('ignores the global filter and everything from the first date or priority', () => {
		expect(titleOf('- [ ] #task Call the dentist ⏫ 📅 2026-12-18', '#task')).toBe('call the dentist');
		expect(titleOf('  - [ ] Buy milk', '')).toBe('buy milk');
	});
});
