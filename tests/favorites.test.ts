import { describe, expect, it } from 'vitest';
import { cleanFavorites, isFavorite, renameFavoriteProject, replaceFavorites, resolveFavorites, toggleFavorite } from '../src/data/favorites';
import { buildContent, type Route } from '../src/state/content';
import { upcomingSections } from '../src/data/selectors';
import { loadSettings } from '../src/data/settings';
import { DEFAULT_TASKS_CONFIG, type Favorite } from '../src/data/types';
import { layout, task, TODAY } from './fakes';

describe('favorites', () => {
	const car: Favorite = { type: 'project', path: '4. Projects/Car.md' };
	const waiting: Favorite = { type: 'tag', tag: '#context/waiting' };
	const now: Favorite = { type: 'perspective', id: 'now' };

	it('adds at the end, and removes on a second toggle', () => {
		let list = toggleFavorite([], car);
		list = toggleFavorite(list, now);
		expect(list).toEqual([car, now]);
		expect(toggleFavorite(list, car)).toEqual([now]);
	});

	it('treats tags as case-insensitive and different kinds as different', () => {
		expect(isFavorite([waiting], { type: 'tag', tag: '#Context/Waiting' })).toBe(true);
		expect(isFavorite([{ type: 'perspective', id: 'x' }], { type: 'project', path: 'x' })).toBe(false);
	});

	it('keeps saved ones an app was not shown when it sends a new list', () => {
		const gone: Favorite = { type: 'project', path: '4. Projects/Gone.md' };
		expect(replaceFavorites([car, gone, now], [car, now], [now, waiting, car])).toEqual([now, waiting, car, gone]);
		// One it was shown and left out is removed.
		expect(replaceFavorites([car, gone, now], [car, now], [now])).toEqual([now, gone]);
	});

	it('follows a renamed project note', () => {
		const list = renameFavoriteProject([car, waiting], car.path, '4. Projects/Truck.md');
		expect(list).toEqual([{ type: 'project', path: '4. Projects/Truck.md' }, waiting]);
		// A renamed folder moves every project inside it, and nothing that only shares a prefix.
		const moved = renameFavoriteProject([car, { type: 'project', path: '4. Projects 2/Car.md' }], '4. Projects', 'Work');
		expect(moved).toEqual([{ type: 'project', path: 'Work/Car.md' }, { type: 'project', path: '4. Projects 2/Car.md' }]);
	});

	it('drops malformed and repeated entries when loading', () => {
		const saved = [car, car, { type: 'project' }, { type: 'tag', tag: 5 }, null, 'x', { type: 'nope', id: 'a' }, now];
		expect(cleanFavorites(saved)).toEqual([car, now]);
		expect(cleanFavorites('nope')).toEqual([]);
		expect(loadSettings({}).favorites).toEqual([]);
		expect(loadSettings({ favorites: [waiting, { type: 'tag' }] }).favorites).toEqual([waiting]);
	});
});

describe('resolving favorites', () => {
	it('names them, counts tags, and skips missing projects and perspectives', () => {
		const projects = new Map([
			['4. Projects/Car.md', { path: '4. Projects/Car.md', name: 'Car', status: 'active', area: null, parentPath: null, sequential: false, ongoing: false, start: null, due: null }],
		]);
		const perspectives = [{ id: 'now', name: 'Now', icon: 'zap', query: '', groupBy: 'none' as const, onlyAvailable: false }];
		const entries = resolveFavorites(
			[
				{ type: 'project', path: '4. Projects/Gone.md' },
				{ type: 'tag', tag: '#context/waiting' },
				{ type: 'perspective', id: 'now' },
				{ type: 'perspective', id: 'gone' },
				{ type: 'project', path: '4. Projects/Car.md' },
			],
			{ projects, perspectives, tasks: [task({ tags: ['#context/Waiting'] })], tagsParent: 'context', layout },
		);
		expect(entries.map((e) => [e.name, e.icon, e.count])).toEqual([
			['waiting', 'tag', 1],
			['Now', 'zap', 0],
			['Car', 'folder', 0],
		]);
	});
});

describe('upcoming and dimmed tasks', () => {
	it('lists tasks with a due date even when they are not available yet', () => {
		const sections = upcomingSections(
			[
				task({ line: 1, due: '2026-12-20', start: '2026-12-18' }),
				task({ line: 2, due: '2026-12-20', blocked: true }),
			],
			TODAY,
			layout,
			false,
		);
		expect(sections.flatMap((s) => s.tasks.map((t) => t.line))).toEqual([1, 2]);
	});
});

describe('dimming in every view', () => {
	const later = task({ line: 1, start: '2026-12-20', due: '2026-12-21', tags: ['#context/home'] });
	const ready = task({ line: 2, due: '2026-12-21', tags: ['#context/home'] });
	const input = (route: Route) => ({
		route,
		tasks: [later, ready],
		projects: new Map(),
		config: DEFAULT_TASKS_CONFIG,
		settings: loadSettings({
			inboxFile: later.path,
			perspectives: [{ id: 'p', name: 'P', query: 'x' }],
		}),
		today: TODAY,
		runQuery: () => ({ tasks: [later, ready], error: null }),
	});
	const dimmed = (route: Route) =>
		buildContent(input(route)).sections.flatMap((s) => s.rows.map((r) => [r.task.line, r.dimmed]));

	it.each<[string, Route]>([
		['inbox', { type: 'inbox' }],
		['upcoming', { type: 'upcoming' }],
		['a perspective', { type: 'perspective', id: 'p' }],
		['a tag', { type: 'tag', tag: '#context/home' }],
	])('greys out a task that starts later in %s', (_, route) => {
		expect(dimmed(route)).toEqual([
			[1, true],
			[2, false],
		]);
	});
});
