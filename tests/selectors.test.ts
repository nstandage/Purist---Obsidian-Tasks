import { describe, expect, it } from 'vitest';
import { bindingFor, DEFAULT_BINDINGS, keyConflicts, LIST_ACTIONS, matchAction, PROCESS_ACTIONS } from '../src/data/keys';
import { click, only, reselect, step } from '../src/data/selection';
import {
	availableTasks,
	dueUrgency,
	groupTasks,
	dueCounts,
	dueDayState,
	inboxTasks,
	isLive,
	nestedTags,
	projectList,
	projectView,
	statusOptions,
	tagName,
	tasksWithTag,
	upcomingSections,
} from '../src/data/selectors';
import { loadSettings, parseDay } from '../src/data/settings';
import type { Project } from '../src/data/types';
import { layout, task, TODAY } from './fakes';

function project(name: string, extra: Partial<Project> = {}): Project {
	return {
		path: `4. Projects/${name}.md`,
		name,
		status: 'active',
		area: 'Home',
		parentPath: null,
		sequential: false,
		ongoing: false,
		start: null,
		due: null,
		...extra,
	};
}
const projects = (...list: Project[]) => new Map(list.map((p) => [p.path, p]));

describe('inbox', () => {
	it('is every task outside project notes and excluded folders, inbox file first', () => {
		const list = inboxTasks(
			[
				task({ path: '1. Journals/a.md', linkedProjects: ['4. Projects/Car.md'] }),
				task({ path: '4. Projects/Car.md' }),
				task({ path: 'Templates/Weekly.md' }),
				task({ path: 'Weekly Plans/w.md' }),
				task({ path: '6. Lists/Inbox.md', due: '2027-01-01' }),
			],
			layout,
		);
		expect(list.map((t) => t.path)).toEqual(['6. Lists/Inbox.md', '1. Journals/a.md']);
	});
});

describe('upcoming', () => {
	const tasks = [
		task({ line: 1, due: '2026-12-01' }),
		task({ line: 2, due: TODAY }),
		task({ line: 3, due: '2026-12-11' }),
		task({ line: 4, due: '2027-01-02' }),
		task({ line: 5, start: TODAY }),
		task({ line: 6, scheduled: '2026-12-15' }),
		task({ line: 7, start: '2026-12-01' }),
		task({ line: 8, path: 'Templates/t.md', due: TODAY }),
	];

	it('places by due and scheduled date', () => {
		const sections = upcomingSections(tasks, TODAY, layout, false);
		expect(sections.map((s) => s.title).slice(0, 3)).toEqual(['Overdue', 'Today', 'Tomorrow']);
		expect(sections.map((s) => s.tasks.map((t) => t.line))).toEqual([[1], [2], [3], [6], [4]]);
	});

	it('lists a task due later on its scheduled day too, but once when they are the same', () => {
		const list = [
			task({ line: 1, scheduled: '2026-12-15', due: '2026-12-20' }),
			task({ line: 2, scheduled: '2026-12-15', due: '2026-12-15' }),
		];
		const days = upcomingSections(list, TODAY, layout, false).map((s) => [s.key, s.tasks.map((t) => t.line)]);
		expect(days.filter(([, l]) => l?.length)).toEqual([['2026-12-15', [1, 2]], ['2026-12-20', [1]]]);
	});

	it('moves a task to today once its scheduled day has passed, unless it is overdue', () => {
		const list = [
			task({ line: 1, scheduled: '2026-12-01' }),
			task({ line: 2, scheduled: '2026-12-01', due: '2026-12-20' }),
			task({ line: 3, scheduled: '2026-12-01', due: '2026-12-02' }),
			task({ line: 4, scheduled: '2026-12-01', due: TODAY }),
		];
		const days = upcomingSections(list, TODAY, layout, false).map((s) => [s.key, s.tasks.map((t) => t.line)]);
		expect(days.filter(([, l]) => l?.length)).toEqual([['overdue', [3]], [TODAY, [1, 2, 4]], ['2026-12-20', [2]]]);
	});

	it('lists a subtask under what it is part of when both are scheduled that day', () => {
		const top = task({ line: 1, scheduled: '2026-12-15' });
		const middle = task({ line: 2, parentKey: top.key });
		const list = [top, middle, task({ line: 3, parentKey: middle.key, scheduled: '2026-12-15' }), task({ line: 4, parentKey: top.key, scheduled: '2026-12-16' })];
		const days = upcomingSections(list, TODAY, layout, false).map((s) => [s.key, s.tasks.map((t) => t.line)]);
		expect(days.filter(([, l]) => l?.length)).toEqual([['2026-12-15', [1]], ['2026-12-16', [4]]]);
	});

	it('can show start-only tasks on that one day', () => {
		const sections = upcomingSections(tasks, TODAY, layout, true);
		expect(sections.map((s) => [s.key, s.tasks.map((t) => t.line)])).toEqual([
			['overdue', [1]],
			[TODAY, [2, 5]],
			['2026-12-11', [3]],
			['2026-12-15', [6]],
			['2027-01-02', [4]],
		]);
	});
});

describe('only available', () => {
	const sequential = project('Seq', { sequential: true });
	const held = project('Held', { status: 'on-hold' });
	const all = [
		task({ path: sequential.path, line: 1 }),
		task({ path: sequential.path, line: 2 }),
		task({ path: sequential.path, line: 3, due: TODAY }),
		task({ path: held.path, line: 1 }),
		task({ line: 1, start: '2026-12-11' }),
		task({ line: 2, blocked: true }),
		task({ line: 3, start: '2027-01-01', due: '2026-12-01', blocked: true }),
		task({ line: 4 }),
	];

	it('applies each rule, and due or overdue always shows', () => {
		const out = availableTasks(all, all, projects(sequential, held), TODAY, layout);
		expect(out.map((t) => t.key)).toEqual([
			`${sequential.path}:1`,
			`${sequential.path}:3`,
			'6. Lists/Inbox.md:3',
			'6. Lists/Inbox.md:4',
		]);
	});

	it('judges "first open task" against all open tasks, not just the matches', () => {
		expect(availableTasks([all[1]!], all, projects(sequential), TODAY, layout)).toEqual([]);
	});
});

describe('ongoing status', () => {
	const walk = project('Walk', { status: 'ongoing' });
	const held = project('Held', { status: 'on-hold' });
	const done = project('Done', { status: 'completed' });
	const open = [task({ path: held.path, line: 1 })];

	it('lists ongoing projects, never flags them as stalled, and offers them as a destination', () => {
		const rows = projectList(projects(walk, held, done), open, layout, TODAY).flatMap((g) => g.rows);
		expect(rows.map((r) => [r.project.name, r.stalled])).toEqual([
			['Held', false],
			['Walk', false],
		]);
		expect(isLive(walk, layout)).toBe(true);
		expect(isLive(done, layout)).toBe(false);
	});

	it('still flags an active project with no tasks, and honours the ongoing property', () => {
		const idle = project('Idle');
		const flagged = project('Flagged', { ongoing: true });
		const rows = projectList(projects(idle, flagged), [], layout, TODAY).flatMap((g) => g.rows);
		expect(rows.map((r) => [r.project.name, r.stalled])).toEqual([
			['Flagged', false],
			['Idle', true],
		]);
	});

	it('counts as active for "Only available"', () => {
		const mine = [task({ path: walk.path, line: 1 }), task({ path: held.path, line: 1 })];
		const out = availableTasks(mine, mine, projects(walk, held), TODAY, layout);
		expect(out.map((t) => t.path)).toEqual([walk.path]);
	});

	it('is off when the setting is blank, so a note with no status is not mistaken for ongoing', () => {
		const blank = { ...layout, ongoingStatus: '' };
		const bare = project('Bare', { status: '' });
		expect(isLive(bare, blank)).toBe(false);
		expect(isLive(walk, blank)).toBe(false);
	});
});

describe('grouping', () => {
	const car = project('Car');
	const list = [
		task({ line: 1, due: '2026-12-20', tags: ['#task', '#a', '#b'], priority: 1 }),
		task({ line: 2, path: car.path }),
		task({ line: 3, due: '2026-12-01', linkedProjects: [car.path] }),
	];
	const titles = (by: Parameters<typeof groupTasks>[1]) =>
		groupTasks(list, by, projects(car), TODAY, '#task').map((s) => s.title);

	it('names and orders groups', () => {
		expect(titles('none')).toEqual(['']);
		expect(titles('dueStatus')).toEqual(['Overdue', 'Later', 'No due date']);
		expect(titles('project')).toEqual(['Car', 'No project']);
		expect(titles('area')).toEqual(['Home', 'No area']);
		expect(titles('priority')).toEqual(['High', 'No priority']);
		expect(titles('tag')).toEqual(['#a', '#b', 'No tags']);
		expect(titles('folder')).toEqual(['4. Projects', '6. Lists']);
		expect(titles('dueDate')).toHaveLength(3);
	});
});

describe('project list and view', () => {
	const parent = project('Parent', { area: 'Work' });
	const child = project('Child', { area: 'Work', parentPath: parent.path, ongoing: true });
	const held = project('Held', { status: 'on-hold' });
	const done = project('Done', { status: 'completed' });
	const all = projects(child, held, parent, done);

	it('groups by area, indents by parent and marks stalled', () => {
		const groups = projectList(all, [], layout, TODAY);
		expect(groups.map((g) => g.area)).toEqual(['Home', 'Work']);
		expect(groups[1]!.rows.map((r) => [r.project.name, r.depth, r.stalled])).toEqual([
			['Parent', 0, true],
			['Child', 1, false],
		]);
		expect(groups[0]!.rows[0]).toMatchObject({ onHold: true, stalled: false });
	});

	it('lists the tasks that are not under another open task, in note order, dimming all but the first of a sequential project', () => {
		const p = project('P', { sequential: true });
		const open = [
			task({ path: p.path, line: 5, raw: '\t\t- [ ] c', parentKey: `${p.path}:4` }),
			task({ path: p.path, line: 3, raw: '- [ ] a' }),
			task({ path: p.path, line: 4, raw: '\t- [ ] b', parentKey: `${p.path}:3` }),
			task({ path: p.path, line: 6, raw: '- [ ] d' }),
			task({ path: '1. Journals/j.md', linkedProjects: [p.path] }),
			task({ path: 'Templates/t.md', linkedProjects: [p.path] }),
		];
		const view = projectView(open, p, layout, '2026-12-15');
		expect(view.own.map((r) => [r.task.line, r.dimmed])).toEqual([
			[3, false],
			[6, true],
		]);
		expect(view.linked.map((r) => r.task.path)).toEqual(['1. Journals/j.md']);
	});

	it('dims tasks that start in the future, in sequential and parallel projects', () => {
		const today = '2026-12-15';
		const parallel = project('Parallel');
		const open = [
			task({ path: parallel.path, line: 1, raw: '- [ ] later', start: '2026-12-16' }),
			task({ path: parallel.path, line: 2, raw: '- [ ] today', start: today }),
			task({ path: parallel.path, line: 3, raw: '- [ ] past', start: '2026-12-01' }),
			task({ path: parallel.path, line: 4, raw: '- [ ] none' }),
			task({ path: '1. Journals/j.md', linkedProjects: [parallel.path], start: '2027-01-01' }),
			task({ path: '1. Journals/k.md', linkedProjects: [parallel.path] }),
		];
		const view = projectView(open, parallel, layout, today);
		expect(view.own.map((r) => r.dimmed)).toEqual([true, false, false, false]);
		expect(view.linked.map((r) => r.dimmed)).toEqual([true, false]);

		// The first task of a sequential project is dimmed too if it starts later.
		const sequential = project('Sequential', { sequential: true });
		const first = projectView(
			[task({ path: sequential.path, line: 1, raw: '- [ ] a', start: '2026-12-20' })],
			sequential,
			layout,
			today,
		);
		expect(first.own[0]!.dimmed).toBe(true);
	});
});

describe('selection', () => {
	const order = ['a', 'b', 'c', 'd'];

	it('moves, extends and toggles', () => {
		let s = step(only(null), order, 1, false);
		expect(s.keys).toEqual(['a']);
		s = step(step(s, order, 1, true), order, 1, true);
		expect(s.keys).toEqual(['a', 'b', 'c']);
		expect(step(s, order, -1, true).keys).toEqual(['a', 'b']);
		expect(click(only('a'), order, 'c', true, false).keys).toEqual(['a', 'c']);
		expect(click(only('b'), order, 'd', false, true).keys).toEqual(['b', 'c', 'd']);
	});

	it('follows tasks whose lines shifted, or takes the next row', () => {
		const t = (line: number, raw: string) => ({ key: `f:${line}`, path: 'f', line, raw });
		const before = [t(1, 'x'), t(2, 'y'), t(3, 'z')];
		expect(reselect(only('f:3'), before, [t(1, 'y'), t(2, 'z')]).keys).toEqual(['f:2']);
		expect(reselect(only('f:2'), before, [t(1, 'x'), t(2, 'z')]).keys).toEqual(['f:2']);
	});
});

describe('keys', () => {
	const press = (key: string, extra = {}) => ({
		key,
		metaKey: false,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		...extra,
	});

	it('maps Mod to ⌘ on Apple and Ctrl elsewhere', () => {
		expect(matchAction(press('z', { metaKey: true }), DEFAULT_BINDINGS, LIST_ACTIONS, true)).toBe('undo');
		expect(matchAction(press('z', { ctrlKey: true }), DEFAULT_BINDINGS, LIST_ACTIONS, false)).toBe('undo');
		expect(matchAction(press(' '), DEFAULT_BINDINGS, LIST_ACTIONS, true)).toBe('complete');
		expect(
			matchAction(press('P', { metaKey: true, shiftKey: true }), DEFAULT_BINDINGS, PROCESS_ACTIONS, true),
		).toBe('processNewProject');
		expect(bindingFor(press('Shift', { shiftKey: true }), true)).toBeNull();
	});

	it('has no default conflicts and finds new ones per context', () => {
		expect(keyConflicts(DEFAULT_BINDINGS)).toEqual([]);
		expect(keyConflicts({ ...DEFAULT_BINDINGS, move: 'space' })).toEqual([]);
		expect(keyConflicts({ ...DEFAULT_BINDINGS, move: 'Space' })).toEqual([['complete', 'move']]);
	});
});

describe('settings', () => {
	it('fills defaults and repairs perspectives', () => {
		const s = loadSettings({ inboxFile: 'In.md', perspectives: [{ name: 'Now', groupBy: 'bogus' }] });
		expect(s.inboxFile).toBe('In.md');
		expect(s.projectsFolder).toBe('4. Projects');
		expect(s.perspectives[0]).toMatchObject({ name: 'Now', groupBy: 'none', onlyAvailable: false });
		expect(s.perspectives[0]!.id).not.toBe('');
	});

	it('tidies typed paths', () => {
		const s = loadSettings({ projectsFolder: '/Projects/', excludedFolders: ['Templates/', ' '] });
		expect(s.projectsFolder).toBe('Projects');
		expect(s.excludedFolders).toEqual(['Templates']);
	});
});

describe('tags', () => {
	const tasks = [
		task({ line: 1, tags: ['#task', '#context/waiting'] }),
		task({ line: 2, tags: ['#context/Waiting', '#context/home'] }),
		task({ line: 3, tags: ['#context'] }),
		task({ line: 4, tags: ['#contexts/other', '#home'] }),
		task({ line: 5, tags: ['#context/work/office'] }),
		task({ path: 'Templates/t.md', tags: ['#context/template'] }),
	];

	it('lists only tags nested under the parent, without the parent, sorted', () => {
		expect(nestedTags(tasks, 'context', layout).map((e) => [e.name, e.count])).toEqual([
			['home', 1],
			['waiting', 2],
			['work/office', 1],
		]);
	});

	it('lists nothing without a parent', () => {
		expect(nestedTags(tasks, '', layout)).toEqual([]);
	});

	it('uses another parent tag', () => {
		expect(nestedTags([task({ tags: ['#area/health'] })], 'area', layout).map((e) => e.name)).toEqual(['health']);
	});

	it('finds tasks by tag ignoring case and including nested tags', () => {
		expect(tasksWithTag(tasks, '#context/waiting', layout).map((t) => t.line)).toEqual([1, 2]);
		expect(tasksWithTag(tasks, '#context/work', layout).map((t) => t.line)).toEqual([5]);
		expect(tasksWithTag(tasks, '#context/template', layout)).toEqual([]);
	});

	it('names a tag without its parent', () => {
		expect(tagName('#context/waiting', 'context')).toBe('waiting');
		expect(tagName('#other/x', 'context')).toBe('#other/x');
	});

	it('cleans the parent setting', () => {
		expect(loadSettings({ tagsParent: ' #context/ ' }).tagsParent).toBe('context');
		expect(loadSettings({}).tagsParent).toBe('context');
		expect(loadSettings({ tagsParent: '' }).tagsParent).toBe('');
	});
});

describe('project dates', () => {
	const due = (name: string, day: string | null, extra: Partial<Project> = {}) => project(name, { due: day, ...extra });

	it('lists projects due in Upcoming among the tasks, overdue first, skipping paused and finished ones', () => {
		const list = projects(
			due('Late', '2026-12-01'),
			due('Now', TODAY),
			due('Later', '2027-01-05'),
			due('Held', TODAY, { status: 'on-hold' }),
			due('Done', TODAY, { status: 'completed' }),
			due('Undated', null),
		);
		const sections = upcomingSections([task({ line: 1, due: TODAY })], TODAY, layout, false, list.values());
		const named = (key: string) => sections.find((s) => s.key === key)?.projects?.map((p) => p.name);
		expect(sections.map((s) => s.key)).toEqual(['overdue', TODAY, '2026-12-11', '2027-01-05']);
		expect(named('overdue')).toEqual(['Late']);
		expect(named(TODAY)).toEqual(['Now']);
		expect(named('2027-01-05')).toEqual(['Later']);
		expect(sections.find((s) => s.key === TODAY)?.tasks).toHaveLength(1);
	});

	it('flags a due date that is past (red) or from today to three days out (orange), but not one far off or on a paused project', () => {
		expect(dueUrgency('2026-12-01', TODAY)).toBe('late');
		expect(dueUrgency(TODAY, TODAY)).toBe('soon');
		expect(dueUrgency('2026-12-13', TODAY)).toBe('soon');
		expect(dueUrgency('2026-12-14', TODAY)).toBeNull();
		expect(dueUrgency(null, TODAY)).toBeNull();
		const rows = projectList(
			projects(due('Late', '2026-12-01'), due('Held', '2026-12-01', { status: 'on-hold' })),
			[],
			layout,
			TODAY,
		).flatMap((g) => g.rows);
		expect(rows.map((r) => [r.project.name, r.urgency])).toEqual([
			['Held', null],
			['Late', 'late'],
		]);
	});

	it('holds back a project’s tasks until its start date, unless one is due', () => {
		const p = project('Later', { start: '2027-01-01' });
		const open = [task({ path: p.path, line: 1 }), task({ path: p.path, line: 2, due: TODAY })];
		expect(availableTasks(open, open, projects(p), TODAY, layout).map((t) => t.line)).toEqual([2]);
		expect(projectView(open, p, layout, TODAY).own.map((r) => r.dimmed)).toEqual([true, true]);
		const started = project('Now', { start: TODAY });
		expect(availableTasks(open, open, projects(started), TODAY, layout)).toHaveLength(2);
		expect(projectList(projects(p), [], layout, TODAY)[0]!.rows[0]!.notStarted).toBe(true);
	});

	it('offers the configured statuses first, then others in use, then the current one', () => {
		const all = [project('A', { status: 'someday' }), project('B', { status: 'active' }), project('C', { status: '' })];
		expect(statusOptions(all, layout, 'archived')).toEqual(['active', 'on-hold', 'ongoing', 'archived', 'someday']);
	});

	it('reads dates written in common ways and nothing else', () => {
		expect(parseDay('2026-12-20')).toBe('2026-12-20');
		expect(parseDay('2026.12.20')).toBe('2026-12-20');
		expect(parseDay('2026-1-5T09:30')).toBe('2026-01-05');
		expect(parseDay('2026-13-40')).toBeNull();
		expect(parseDay('soon')).toBeNull();
		expect(parseDay(null)).toBeNull();
		expect(parseDay(20261220)).toBeNull();
	});
});

describe('grouping regressions', () => {
	const car = project('Car');
	const second = project('2nd job', { area: '2 Work' });
	const group = (list: Parameters<typeof groupTasks>[0], by: Parameters<typeof groupTasks>[1], ...p: Project[]) =>
		groupTasks(list, by, projects(...p), TODAY, '#task');

	it('puts "No due date" after the dated groups, in date order', () => {
		const sections = group(
			[
				task({ line: 1 }),
				task({ line: 2, due: '2026-12-20' }),
				task({ line: 3, due: '2026-12-01' }),
			],
			'dueDate',
		);
		expect(sections.map((s) => s.tasks.map((t) => t.line))).toEqual([[3], [2], [1]]);
		expect(sections.at(-1)?.title).toBe('No due date');
	});

	it('puts "No project" and "No area" last even when a name starts with a digit', () => {
		const list = [task({ line: 1 }), task({ line: 2, path: second.path }), task({ line: 3, path: car.path })];
		expect(group(list, 'project', car, second).map((s) => s.title)).toEqual(['2nd job', 'Car', 'No project']);
		expect(group(list, 'area', car, second).map((s) => s.title)).toEqual(['2 Work', 'Home', 'No area']);
	});

	it('still reads numbers in a name as numbers', () => {
		const ten = project('Trip 10');
		const nine = project('Trip 9');
		const list = [task({ line: 1, path: ten.path }), task({ line: 2, path: nine.path })];
		expect(group(list, 'project', ten, nine).map((s) => s.title)).toEqual(['Trip 9', 'Trip 10']);
	});

	it('lists a task once in a tag group when it has the tag twice', () => {
		const sections = group([task({ line: 1, tags: ['#task', '#a', '#a'] })], 'tag');
		expect(sections.map((s) => [s.title, s.tasks.length])).toEqual([['#a', 1]]);
	});
});

describe('upcoming regressions', () => {
	it('shows a task today, not on its start day, when its scheduled day has passed', () => {
		const sections = upcomingSections(
			[task({ line: 1, scheduled: '2026-12-01', start: '2026-12-15' })],
			TODAY,
			layout,
			true,
		);
		expect(sections.map((s) => [s.key, s.tasks.length]).filter(([, n]) => n)).toEqual([[TODAY, 1]]);
	});

	it('prefers the scheduled day when both are ahead', () => {
		const sections = upcomingSections(
			[task({ line: 1, scheduled: '2026-12-15', start: '2026-12-12' })],
			TODAY,
			layout,
			true,
		);
		expect(sections.map((s) => [s.key, s.tasks.length]).filter(([, n]) => n)).toEqual([['2026-12-15', 1]]);
	});
});

describe('a blank on-hold status', () => {
	const blank = { ...layout, onHoldStatus: '' };
	const bare = project('Bare', { status: '', due: '2026-12-20' });
	const active = project('Active', { due: '2026-12-20' });

	it('does not list notes without a status, or flag them as on hold', () => {
		expect(isLive(bare, blank)).toBe(false);
		const rows = projectList(projects(bare, active), [], blank, TODAY).flatMap((g) => g.rows);
		expect(rows.map((r) => [r.project.name, r.onHold])).toEqual([['Active', false]]);
	});

	it('still counts an active project as due', () => {
		const sections = upcomingSections([], TODAY, blank, false, [bare, active]);
		const due = sections.flatMap((s) => s.projects ?? []);
		expect(due.map((p) => p.name)).toEqual(['Active']);
	});
});

describe('dueCounts', () => {
	const yesterday = '2026-12-09';
	it('counts overdue and due today apart, tasks and projects together', () => {
		const counts = dueCounts(
			[
				task({ due: yesterday }),
				task({ due: '2026-11-01' }),
				task({ due: TODAY }),
				task({ due: '2026-12-11' }),
				task({ due: null }),
			],
			TODAY,
			layout,
			[project('Late', { due: yesterday }), project('Now', { due: TODAY }), project('Later', { due: '2027-03-01' })],
		);
		expect(counts).toEqual({ overdue: 3, today: 2 });
	});
	it('ignores start and scheduled dates', () => {
		expect(dueCounts([task({ due: null, scheduled: TODAY, start: TODAY })], TODAY, layout)).toEqual({ overdue: 0, today: 0 });
	});
	it('is zero when nothing is due', () => {
		expect(dueCounts([], TODAY, layout)).toEqual({ overdue: 0, today: 0 });
	});
});

describe('dueDayState', () => {
	it('is overdue before today, today on the day, and nothing otherwise', () => {
		expect(dueDayState('2026-12-09', TODAY)).toBe('overdue');
		expect(dueDayState(TODAY, TODAY)).toBe('today');
		expect(dueDayState('2026-12-11', TODAY)).toBeNull();
		expect(dueDayState(null, TODAY)).toBeNull();
	});
});
