import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/data/apiTypes';
import { cleanInput, findForChange, removePerspective, revisionOf, savePerspective } from '../src/data/perspectives';
import { DEFAULT_SETTINGS, type PuristSettings } from '../src/data/settings';
import type { Perspective } from '../src/data/types';
import { WriteQueue } from '../src/data/writeQueue';
import { ApiPerspectives } from '../src/state/apiPerspectives';
import { task } from './fakes';

const calls: Perspective = { id: 'calls', name: 'Calls', icon: 'phone', query: 'not done\ntags include #context/phone', groupBy: 'none', onlyAvailable: true };
const errand: Perspective = { id: 'errand', name: 'Errands', icon: 'car', query: 'not done', groupBy: 'tag', onlyAvailable: false };

function setup(initial: Perspective[] = [calls, errand]) {
	let settings: PuristSettings = { ...DEFAULT_SETTINGS, perspectives: initial, favorites: [{ type: 'perspective', id: 'calls' }, { type: 'tag', tag: '#a' }] };
	let saves = 0;
	const api = new ApiPerspectives({
		settings: () => settings,
		save: async () => void saves++,
		queue: new WriteQueue(),
		ready: async () => {},
		runQuery: (q) => (q.includes('BROKEN') ? { tasks: [], error: 'do not understand' } : { tasks: [task(), task({ line: 1 })], error: null }),
	});
	return { api, get settings() { return settings; }, replaceSettings: (s: PuristSettings) => (settings = s), saves: () => saves };
}
const input = (over = {}) => ({ name: 'Waiting', icon: 'clock', query: 'not done', groupBy: 'project', onlyAvailable: false, ...over });
async function failure(p: Promise<unknown>): Promise<ApiError> {
	try { await p; } catch (e) { return e as ApiError; }
	throw new Error('expected failure');
}

describe('revision', () => {
	it('ignores the id and changes with every other field', () => {
		expect(revisionOf({ ...calls, id: 'other' })).toBe(revisionOf(calls));
		for (const change of [{ name: 'x' }, { icon: 'x' }, { query: 'x' }, { groupBy: 'tag' as const }, { onlyAvailable: false }]) {
			expect(revisionOf({ ...calls, ...change })).not.toBe(revisionOf(calls));
		}
	});
});

describe('cleanInput', () => {
	it('fills defaults and trims', () => {
		expect(cleanInput({ name: '  Hi ', query: 'q' })).toEqual({ name: 'Hi', icon: 'layers', query: 'q', groupBy: 'none', onlyAvailable: false });
	});
	it('treats a blank groupBy as the default', () => {
		expect(cleanInput({ name: 'a', query: 'q', groupBy: '' }).groupBy).toBe('none');
	});
	it('rejects bad shapes', () => {
		for (const bad of [null, {}, { name: ' ', query: 'q' }, { name: 'a' }, { name: 'a', query: 'q', groupBy: 'colour' }, { name: 'a', query: 'q', onlyAvailable: 'yes' }, { name: 'a', query: 'q', icon: 3 }]) {
			expect(() => cleanInput(bad)).toThrow(ApiError);
		}
	});
});

describe('shared list functions', () => {
	it('savePerspective keeps the place of an existing one, appends a new one', () => {
		expect(savePerspective([calls, errand], { ...calls, name: 'X' }).map((p) => p.name)).toEqual(['X', 'Errands']);
		expect(savePerspective([calls], errand).map((p) => p.id)).toEqual(['calls', 'errand']);
	});
	it('removePerspective also removes it from favorites, and only it', () => {
		const r = removePerspective([calls, errand], [{ type: 'perspective', id: 'calls' }, { type: 'perspective', id: 'errand' }, { type: 'tag', tag: '#a' }], 'calls');
		expect(r.perspectives.map((p) => p.id)).toEqual(['errand']);
		expect(r.favorites).toEqual([{ type: 'perspective', id: 'errand' }, { type: 'tag', tag: '#a' }]);
	});
	it('findForChange reports not_found and perspective_changed with the current version', () => {
		expect(() => findForChange([calls], 'nope', 'x')).toThrowError(expect.objectContaining({ code: 'not_found' }));
		try { findForChange([calls], 'calls', 'stale'); } catch (e) {
			expect(e).toMatchObject({ code: 'perspective_changed', details: { current: { id: 'calls', revision: revisionOf(calls) } } });
		}
	});
});

describe('create', () => {
	it('saves, gives an id and a revision, and refuses a query that returns an error', async () => {
		const s = setup();
		const r = (await s.api.create({ perspective: input() })) as { perspective: Perspective & { revision: string } };
		expect(r.perspective.id).toMatch(/^p-/);
		expect(r.perspective.revision).toBe(revisionOf(r.perspective));
		expect(s.settings.perspectives).toHaveLength(3);
		expect(s.saves()).toBe(1);
		const err = await failure(s.api.create({ perspective: input({ query: 'BROKEN' }) }));
		expect(err).toMatchObject({ code: 'invalid_query' });
		expect(s.settings.perspectives).toHaveLength(3);
		expect(s.saves()).toBe(1);
	});
	it('two creates in a row get different ids', async () => {
		const s = setup([]);
		await s.api.create({ perspective: input() });
		await s.api.create({ perspective: input() });
		expect(new Set(s.settings.perspectives.map((p) => p.id)).size).toBe(2);
	});
});

describe('update and delete never overwrite a change made elsewhere', () => {
	it('update with the current revision works and returns the new one', async () => {
		const s = setup();
		const r = (await s.api.update({ id: 'calls', ifMatch: revisionOf(calls), perspective: input({ name: 'Phone' }) })) as { perspective: { name: string; id: string } };
		expect(r.perspective).toMatchObject({ id: 'calls', name: 'Phone' });
		expect(s.settings.perspectives[0]!.name).toBe('Phone'); // keeps its place
	});
	it('a stale revision is perspective_changed, carries the current one, and changes nothing', async () => {
		const s = setup();
		const stale = revisionOf(calls);
		// Another device edits it and the setting arrives here.
		s.replaceSettings({ ...s.settings, perspectives: [{ ...calls, query: 'not done\nedited elsewhere' }, errand] });
		const before = JSON.stringify(s.settings.perspectives);
		const err = await failure(s.api.update({ id: 'calls', ifMatch: stale, perspective: input() }));
		expect(err).toMatchObject({ code: 'perspective_changed', details: { current: { query: 'not done\nedited elsewhere' } } });
		expect(JSON.stringify(s.settings.perspectives)).toBe(before);
		const del = await failure(s.api.delete({ id: 'calls', ifMatch: stale }));
		expect(del).toMatchObject({ code: 'perspective_changed' });
		expect(s.settings.perspectives).toHaveLength(2);
	});
	it('an update with a broken query leaves the perspective as it was', async () => {
		const s = setup();
		await failure(s.api.update({ id: 'calls', ifMatch: revisionOf(calls), perspective: input({ query: 'BROKEN' }) }));
		expect(s.settings.perspectives[0]).toEqual(calls);
	});
	it('unknown ids are not_found', async () => {
		const s = setup();
		expect(await failure(s.api.update({ id: 'zzz', ifMatch: 'x', perspective: input() }))).toMatchObject({ code: 'not_found' });
		expect(await failure(s.api.delete({ id: 'zzz', ifMatch: 'x' }))).toMatchObject({ code: 'not_found' });
	});
	it('delete removes it from favorites too, and says it can’t be undone', async () => {
		const s = setup();
		const r = (await s.api.delete({ id: 'calls', ifMatch: revisionOf(calls) })) as { message: string };
		expect(s.settings.perspectives.map((p) => p.id)).toEqual(['errand']);
		expect(s.settings.favorites).toEqual([{ type: 'tag', tag: '#a' }]);
		expect(r.message).toMatch(/can’t be undone/);
	});
	it('needs id and ifMatch', async () => {
		const s = setup();
		expect(() => s.api.delete({ id: 'calls' })).toThrow(ApiError);
		expect(() => s.api.update({ ifMatch: 'x', perspective: input() })).toThrow(ApiError);
	});
});

describe('preview', () => {
	it('counts matches, and reports an error with a count of 0', async () => {
		const s = setup();
		expect(await s.api.preview({ query: 'not done' })).toEqual({ count: 2, error: null });
		expect(await s.api.preview({ query: 'BROKEN' })).toEqual({ count: 0, error: 'do not understand' });
		expect(s.saves()).toBe(0);
	});
});
