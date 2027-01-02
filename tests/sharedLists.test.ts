import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, type PuristSettings } from '../src/data/settings';
import { mergeLists, parseLists, renderLists, SharedLists, sharedNotePath, type Lists } from '../src/data/sharedLists';
import type { Favorite, Perspective } from '../src/data/types';

const p = (id: string, name = id): Perspective => ({ id, name, icon: 'layers', query: 'not done', groupBy: 'none', onlyAvailable: false });
const fav = (id: string): Favorite => ({ type: 'perspective', id });
const lists = (perspectives: Perspective[], favorites: Favorite[] = []): Lists => ({ perspectives, favorites });
const names = (l: Lists | null) => l?.perspectives.map((x) => x.name);
const PATH = DEFAULT_SETTINGS.perspectivesFile;

function device(files: Map<string, string>, initial: Lists, over: Partial<PuristSettings> = {}) {
	let settings: PuristSettings = { ...DEFAULT_SETTINGS, ...structuredClone(initial), ...over };
	const warnings: string[] = [];
	let writes = 0;
	let fail = false;
	const hooks: { afterChange?: () => void } = {};
	const shared = new SharedLists(
		{
			read: async (path) => files.get(path) ?? null,
			update: async (path, change) => {
				if (fail) throw new Error('disk full');
				change(files.get(path) ?? ''); // the transaction's dry run
				const text = change(files.get(path) ?? '');
				await Promise.resolve();
				hooks.afterChange?.();
				if (text === null) return;
				writes++;
				files.set(path, text);
			},
		},
		() => settings,
		(m) => warnings.push(m),
	);
	shared.settingsLoaded();
	return {
		shared, warnings, hooks,
		get settings() { return settings; },
		get names() { return settings.perspectives.map((x) => x.name); },
		writes: () => writes,
		setFail: (v: boolean) => (fail = v),
		/** data.json arriving from elsewhere, as main.ts handles it. */
		external: async (l: Lists) => {
			const before = settings;
			settings = { ...DEFAULT_SETTINGS, ...structuredClone(l) };
			shared.settingsLoaded(before);
			await shared.load();
		},
	};
}

describe('the note’s text', () => {
	it('round-trips, including fences, dollar signs and emoji in a query', () => {
		const odd = { ...p('a', '$& 😀 $1'), query: 'not done\n```\n$$ "quoted" \\d+' };
		const l = lists([odd], [fav('a'), { type: 'tag', tag: '#x' }, { type: 'project', path: '4. Projects/A.md' }]);
		const text = renderLists(null, l);
		expect(parseLists(text)).toEqual(l);
		expect(parseLists(renderLists(text, l))).toEqual(l);
		expect(parseLists(text.replace(/\n/g, '\r\n'))).toEqual(l);
	});
	it('keeps what is written around the block', () => {
		const text = `---\ntags: x\n---\nMine\n\n${renderLists(null, lists([p('a')]))}\nAfter`;
		const next = renderLists(text, lists([p('b')]));
		expect(next.startsWith('---\ntags: x\n---\nMine')).toBe(true);
		expect(next.endsWith('\nAfter')).toBe(true);
		expect(names(parseLists(next))).toEqual(['b']);
	});
	it('refuses other notes, damaged ones and newer versions', () => {
		const good = renderLists(null, lists([p('a')]));
		for (const bad of ['', '# Inbox\n- [ ] x', '```json\n{"a":1}\n```', '```json\nnull\n```', good.replace('"purist": 1', '"purist": 2'), good.replace('"perspectives": [', '"perspectives": [,'), `<<<<<<< HEAD\n${good.replace('{', '{\n=======')}`]) {
			expect(parseLists(bad)).toBeNull();
		}
	});
	it('drops a repeated id', () => {
		expect(names(parseLists(renderLists(null, lists([p('a'), p('a', 'again'), p('b')]))))).toEqual(['a', 'b']);
	});
});

describe('mergeLists', () => {
	const base = lists([p('a'), p('b'), p('c')], [fav('a')]);
	it('combines an add, an edit and a removal from each side', () => {
		const mine = lists([p('a', 'A2'), p('c'), p('m')], [fav('a'), fav('m')]);
		const theirs = lists([p('b'), p('a'), p('c', 'C2'), p('t')], []);
		const out = mergeLists(base, mine, theirs);
		expect(names(out)).toEqual(['A2', 'C2', 't', 'm']);
		expect(out.favorites).toEqual([fav('m')]);
	});
	it('keeps my edit of something they removed, and my order when they changed nothing', () => {
		expect(names(mergeLists(base, lists([p('a', 'A2'), p('b'), p('c')]), lists([p('b'), p('c')])))).toEqual(['b', 'c', 'A2']);
		expect(names(mergeLists(base, lists([p('c'), p('a'), p('b')]), base))).toEqual(['c', 'a', 'b']);
	});
});

describe('SharedLists', () => {
	it('creates nothing until a perspective or favorite changes', async () => {
		const files = new Map<string, string>();
		const d = device(files, lists([p('a')]));
		await d.shared.load();
		d.settings.showOnStartDay = true;
		await d.shared.save();
		expect(files.size).toBe(0);
		d.settings.favorites = [fav('a')];
		await d.shared.save();
		expect(parseLists(files.get(PATH)!)).toEqual(lists([p('a')], [fav('a')]));
	});
	it('notices a list changed in place', async () => {
		const files = new Map<string, string>();
		const d = device(files, lists([p('a'), p('b')]));
		d.settings.perspectives.reverse();
		await d.shared.save();
		d.settings.perspectives.reverse();
		await d.shared.save();
		expect(names(parseLists(files.get(PATH)!))).toEqual(['a', 'b']);
	});
	it('takes the note over older settings, and does not write it back', async () => {
		const files = new Map([[PATH, renderLists(null, lists([p('a', 'New'), p('b')]))]]);
		const d = device(files, lists([p('a', 'Old'), p('gone')]));
		expect(await d.shared.load()).toBe(true);
		expect(d.names).toEqual(['New', 'b']);
		expect(await d.shared.load()).toBe(false);
		await d.shared.save();
		expect(d.writes()).toBe(0);
	});
	it('keeps both changes when another device’s arrives unseen, before a save', async () => {
		const files = new Map([[PATH, renderLists(null, lists([p('a')]))]]);
		const [x, y] = [device(files, lists([p('a')])), device(files, lists([p('a')]))];
		await Promise.all([x.shared.load(), y.shared.load()]);
		x.settings.perspectives = [p('a'), p('x')];
		await x.shared.save();
		y.settings.perspectives = [p('a', 'A2')];
		await y.shared.save();
		expect(names(parseLists(files.get(PATH)!))).toEqual(['A2', 'x']);
		expect(y.names).toEqual(['A2', 'x']);
		await x.shared.load();
		expect(x.names).toEqual(['A2', 'x']);
	});
	it('keeps an unsaved change when the note changes first', async () => {
		const files = new Map([[PATH, renderLists(null, lists([p('a')]))]]);
		const d = device(files, lists([p('a')]));
		await d.shared.load();
		d.settings.perspectives = [p('a'), p('mine')];
		files.set(PATH, renderLists(null, lists([p('a'), p('theirs')])));
		await d.shared.load();
		await d.shared.save();
		expect(names(parseLists(files.get(PATH)!))).toEqual(['a', 'theirs', 'mine']);
	});
	it('keeps a change made while the note was being written', async () => {
		const files = new Map<string, string>();
		const d = device(files, lists([p('a')]));
		d.settings.perspectives = [p('a'), p('b')];
		d.hooks.afterChange = () => { d.settings.perspectives = [...d.settings.perspectives, p('c')]; d.hooks.afterChange = undefined; };
		await d.shared.save();
		expect(d.names).toEqual(['a', 'b', 'c']);
		await d.shared.save();
		expect(names(parseLists(files.get(PATH)!))).toEqual(['a', 'b', 'c']);
	});
	it('never writes over a note it can’t read, and says so once', async () => {
		const files = new Map([[PATH, '# My own note']]);
		const d = device(files, lists([p('a')]));
		await d.shared.load();
		d.settings.perspectives = [p('b')];
		await d.shared.save();
		expect(files.get(PATH)).toBe('# My own note');
		expect(d.names).toEqual(['b']);
		expect(d.warnings).toHaveLength(1);
		files.delete(PATH);
		await d.shared.save();
		expect(names(parseLists(files.get(PATH)!))).toEqual(['b']);
	});
	it('reports a failed write and tries again on the next save', async () => {
		const files = new Map<string, string>();
		const d = device(files, lists([p('a')]));
		d.settings.perspectives = [p('b')];
		d.setFail(true);
		await expect(d.shared.save()).rejects.toThrow('disk full');
		d.setFail(false);
		await d.shared.save();
		expect(names(parseLists(files.get(PATH)!))).toEqual(['b']);
	});
	it('ignores older lists in settings from another device once the note is in use', async () => {
		const files = new Map([[PATH, renderLists(null, lists([p('note')]))]]);
		const d = device(files, lists([p('a')]));
		await d.shared.load();
		await d.external(lists([p('stale')]));
		expect(d.names).toEqual(['note']);
		const without = device(new Map(), lists([p('a')]));
		await without.external(lists([p('newer')]));
		await without.shared.save();
		expect(without.names).toEqual(['newer']);
		expect(without.writes()).toBe(0);
	});
	it('fills in a blank note', async () => {
		const files = new Map([[PATH, '\n']]);
		const d = device(files, lists([p('a')]));
		await d.shared.load();
		d.settings.perspectives = [p('b')];
		await d.shared.save();
		expect(d.warnings).toEqual([]);
		expect(names(parseLists(files.get(PATH)!))).toEqual(['b']);
	});
	it('can be turned off, and takes up a note when its path is set', async () => {
		const files = new Map([['Other.md', renderLists(null, lists([p('other')]))]]);
		const d = device(files, lists([p('a')]), { perspectivesFile: '' });
		d.settings.perspectives = [p('b')];
		await d.shared.save();
		expect(d.writes()).toBe(0);
		d.settings.perspectivesFile = 'Other';
		await d.shared.save();
		expect(d.names).toEqual(['other']);
		expect(d.writes()).toBe(0);
	});
});

it('settings get the default note, and an empty path stays empty', () => {
	expect(loadSettings({}).perspectivesFile).toBe(PATH);
	expect(sharedNotePath(loadSettings({ perspectivesFile: '' }))).toBeNull();
	expect(sharedNotePath(loadSettings({ perspectivesFile: '/A/B' }))).toBe('A/B.md');
});
