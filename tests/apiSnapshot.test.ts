import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/data/settings';
import type { Perspective, Project } from '../src/data/types';
import { buildSnapshot, copyCounts, perspectiveRevision, taskJson } from '../src/state/apiSnapshot';
import { buildContent } from '../src/state/content';
import { config, task, TODAY } from './fakes';

const settings = { ...DEFAULT_SETTINGS };
const project = (name: string, extra: Partial<Project> = {}): Project => ({
	path: `4. Projects/${name}.md`, name, status: 'active', area: 'Home', parentPath: null,
	sequential: false, ongoing: false, start: null, due: null, ...extra,
});
const noQuery = () => ({ tasks: [], error: null });

describe('copyCounts', () => {
	it('counts identical open lines per note and per vault', () => {
		const a = task({ path: 'a.md', line: 1, raw: '- [ ] x' });
		const b = task({ path: 'a.md', line: 5, raw: '- [ ] x' });
		const c = task({ path: 'b.md', line: 2, raw: '- [ ] x' });
		const d = task({ path: 'b.md', line: 3, raw: '- [ ] y' });
		const n = copyCounts([a, b, c, d]);
		expect(n(a)).toEqual({ fileCopies: 2, vaultCopies: 3 });
		expect(n(c)).toEqual({ fileCopies: 1, vaultCopies: 3 });
		expect(n(d)).toEqual({ fileCopies: 1, vaultCopies: 1 });
	});
});

describe('perspectiveRevision', () => {
	const p: Perspective = { id: 'p', name: 'Calls', icon: 'phone', query: 'not done', groupBy: 'none', onlyAvailable: true };
	it('is stable and changes with any content', () => {
		expect(perspectiveRevision(p)).toBe(perspectiveRevision({ ...p }));
		for (const change of [{ name: 'x' }, { icon: 'x' }, { query: 'x' }, { groupBy: 'tag' as const }, { onlyAvailable: false }]) {
			expect(perspectiveRevision({ ...p, ...change })).not.toBe(perspectiveRevision(p));
		}
	});
	it('ignores the id, which is not part of the contents', () => {
		expect(perspectiveRevision({ ...p, id: 'other' })).toBe(perspectiveRevision(p));
	});
});

describe('buildSnapshot', () => {
	const inbox = task({ path: '6. Lists/Inbox.md', line: 3, raw: '- [ ] #task Call the dentist 📅 2026-12-18', text: 'Call the dentist', due: '2026-12-18' });
	const inProject = task({ path: '4. Projects/Album.md', line: 8, raw: '- [ ] #task Record', text: 'Record', tags: ['#context/phone'] });
	const phone = task({ path: '4. Projects/Album.md', line: 9, raw: '- [ ] #task Ring', text: 'Ring', tags: ['#context/phone'], priority: 1 });
	const tasks = [inProject, inbox, phone];
	const projects = new Map([[project('Album').path, project('Album')]]);
	const perspective: Perspective = { id: 'calls', name: 'Calls', icon: 'phone', query: 'q', groupBy: 'none', onlyAvailable: false };
	const bad: Perspective = { ...perspective, id: 'bad', name: 'Bad', query: 'nonsense' };
	const make = (extra = {}) =>
		buildSnapshot({
			tasks, projects, config, today: TODAY,
			settings: { ...settings, perspectives: [perspective, bad], ...extra },
			runQuery: (q) => (q === 'nonsense' ? { tasks: [], error: 'bad query' } : { tasks: [phone], error: null }),
		});

	it('has the documented top-level shape', () => {
		const s = make() as Record<string, any>;
		expect(Object.keys(s).sort()).toEqual(
			['counts', 'favorites', 'knownTags', 'perspectives', 'projectGroups', 'projectOptions', 'projects', 'schema', 'settings', 'tags', 'tasks', 'today', 'views', 'waiting'],
		);
		expect(s.schema).toBe(1);
		expect(Object.keys(s.views).sort()).toEqual(['inbox', 'otherProjects', 'perspectives', 'projects', 'tags', 'upcoming']);
	});
	it('describes a task with its ref and snapshot-form fields', () => {
		const t = (make() as any).tasks['6. Lists/Inbox.md:3'];
		expect(t).toMatchObject({
			ref: { path: '6. Lists/Inbox.md', line: 3, raw: inbox.raw, fileCopies: 1, vaultCopies: 1 },
			text: 'Call the dentist', status: 'TODO', due: '2026-12-18', start: null, priority: 'none',
			recurrence: null, tags: [], blocked: false, children: [],
		});
		expect((make() as any).tasks['4. Projects/Album.md:9'].priority).toBe('high');
	});
	it('picks out links and tags for display, and leaves plain text alone', () => {
		const linked = { ...inbox, text: 'Ask [[Sam]] #context/phone' };
		const json = taskJson(linked, () => ({ fileCopies: 1, vaultCopies: 1 }));
		expect(json.parts).toEqual([
			{ kind: 'text', value: 'Ask ' }, { kind: 'link', value: 'Sam', target: 'Sam' }, { kind: 'text', value: ' ' }, { kind: 'tag', value: '#context/phone' },
		]);
		expect(taskJson(inbox, () => ({ fileCopies: 1, vaultCopies: 1 }))).not.toHaveProperty('parts');
	});
	it('lists the subtasks directly under a task, and its own notes only', () => {
		const grandchild = { ...inbox, key: 'n:3', parentKey: 'n:2' };
		const child = { ...inbox, key: 'n:2', parentKey: 'n:1' };
		const parent = {
			...inbox, key: 'n:1',
			children: [
				{ kind: 'task' as const, line: 2, depth: 0, task: child }, { kind: 'note' as const, line: 3, depth: 1, text: 'under the child' },
				{ kind: 'task' as const, line: 4, depth: 1, task: grandchild }, { kind: 'note' as const, line: 5, depth: 0, text: 'mine' },
			],
		};
		const json = taskJson(parent, () => ({ fileCopies: 1, vaultCopies: 1 }));
		expect(json.kids).toEqual(['n:2']);
		expect(json.notes).toEqual([{ line: 5, depth: 0, text: 'mine' }]);
	});
	it('every row in every view points at a task in the map', () => {
		const s = make() as any;
		const views = [s.views.inbox, s.views.upcoming, ...Object.values(s.views.perspectives), ...Object.values(s.views.projects), ...Object.values(s.views.tags)] as any[];
		for (const v of views) for (const sec of v.sections) for (const r of sec.rows) expect(s.tasks[r.task]).toBeDefined();
	});
	it('views match buildContent exactly', () => {
		const s = make() as any;
		const direct = buildContent({ route: { type: 'inbox' }, tasks, projects, config, settings, today: TODAY, runQuery: noQuery });
		expect(s.views.inbox.sections.map((x: any) => x.rows.map((r: any) => r.task))).toEqual(
			direct.sections.map((x) => x.rows.map((r) => r.task.key)),
		);
		expect(s.views.inbox.title).toBe('Inbox');
	});
	it('a broken perspective sets only its own error', () => {
		const s = make() as any;
		expect(s.views.perspectives.bad.error).toBe('bad query');
		expect(s.views.perspectives.bad.sections).toEqual([]);
		expect(s.views.perspectives.calls.error).toBeNull();
		expect(s.views.inbox.error).toBeNull();
	});
	it('perspectives carry a revision, and tags and projects get views', () => {
		const s = make() as any;
		expect(s.perspectives[0].revision).toBe(perspectiveRevision(perspective));
		expect(Object.keys(s.views.tags)).toEqual(['#context/phone']);
		expect(Object.keys(s.views.projects)).toEqual(['4. Projects/Album.md']);
		expect(s.counts.inbox).toBe(1);
		expect(s.projectOptions.canCreate).toBe(true);
		expect(s.projectOptions.areas).toEqual(['Home']);
	});
	it('output is stable: the same input gives the same bytes, whatever the input order', () => {
		const a = JSON.stringify(make());
		const b = JSON.stringify(
			buildSnapshot({
				tasks: [phone, inbox, inProject], projects, config, today: TODAY,
				settings: { ...settings, perspectives: [perspective, bad] },
				runQuery: (q) => (q === 'nonsense' ? { tasks: [], error: 'bad query' } : { tasks: [phone], error: null }),
			}),
		);
		expect(a).toBe(b);
	});
	it('keeps time and read-time out of the body', () => {
		expect(JSON.stringify(make())).not.toMatch(/readAt|generatedAt/);
	});
});
