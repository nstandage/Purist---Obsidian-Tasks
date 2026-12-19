import { describe, expect, it } from 'vitest';
import { availableTasks, dueCounts, groupTasks, startsLater, upcomingSections } from '../src/data/selectors';
import { loadSettings } from '../src/data/settings';
import { ancestorsOf, buildTree, descendantsOf, linkTasks, topLevel } from '../src/data/tree';
import type { Project, TaskItem } from '../src/data/types';
import { buildContent, type Content, type Route } from '../src/state/content';
import { config, layout, task } from './fakes';

const TODAY = '2026-12-10';
const PATH = '4. Projects/P.md';
const settings = loadSettings({});

function project(extra: Partial<Project> = {}): Project {
	return { path: PATH, name: 'P', status: 'active', area: null, parentPath: null, sequential: false, ongoing: false, start: null, due: null, ...extra };
}

/**
 * A note's open tasks from indented lines (a tab per level), with their children read as the
 * store does and then linked. `extra` adds fields to the task on a given line.
 */
function note(lines: string[], extra: Record<number, Partial<TaskItem>> = {}, path = PATH, projects = new Map<string, Project>()): TaskItem[] {
	const tasks = lines.map((raw, line) => (raw.includes('[ ]') ? task({ path, line, raw, text: raw.replace(/^\s*- \[ \] /, ''), ...extra[line] }) : null));
	const width = (raw: string) => raw.length - raw.trimStart().length;
	tasks.forEach((parent, at) => {
		if (!parent) return;
		for (let i = at + 1; i < lines.length && width(lines[i] as string) > width(parent.raw); i++) {
			const child = tasks[i];
			parent.children.push(
				child
					? { kind: 'task', line: i, depth: width(lines[i] as string) - width(parent.raw) - 1, task: child }
					: { kind: 'note', line: i, depth: width(lines[i] as string) - width(parent.raw) - 1, text: (lines[i] as string).trim() },
			);
		}
	});
	const open = tasks.filter((t): t is TaskItem => t !== null);
	linkTasks(open, projects);
	return open;
}

const content = (route: Route, tasks: TaskItem[], projects = new Map<string, Project>(), over: Partial<Parameters<typeof buildContent>[0]> = {}): Content =>
	buildContent({ route, tasks, projects, config, settings, today: TODAY, runQuery: () => ({ tasks: [], error: null }), ...over });

const lines = (c: Content) => c.sections.flatMap((s) => s.rows.map((r) => `${'>'.repeat(r.depth)}${r.task.text}`));
const allOpen = () => true;

describe('the tree', () => {
	const tasks = note(['- [ ] top', '\t- [ ] mid', '\t\t- [ ] leaf', '\t- [ ] other', '- [ ] next']);

	it('gives each task the nearest open task above it as its parent', () => {
		expect(tasks.map((t) => t.parentKey)).toEqual([null, `${PATH}:0`, `${PATH}:1`, `${PATH}:0`, null]);
	});

	it('lists ancestors nearest first and descendants in note order', () => {
		const tree = buildTree(tasks);
		expect(ancestorsOf(tasks[2] as TaskItem, tree).map((t) => t.text)).toEqual(['mid', 'top']);
		expect(descendantsOf(tasks[0] as TaskItem, tree).map((t) => t.text)).toEqual(['mid', 'leaf', 'other']);
	});

	it('hides a matched task whose ancestor is matched too', () => {
		const tree = buildTree(tasks);
		expect(topLevel([tasks[0], tasks[2], tasks[4]] as TaskItem[], tree).map((t) => t.text)).toEqual(['top', 'next']);
		expect(topLevel([tasks[2], tasks[4]] as TaskItem[], tree).map((t) => t.text)).toEqual(['leaf', 'next']);
	});

	it('nests by indentation while a note has not been read yet, so a list does not flatten after an edit', () => {
		const flat = tasks.map((t) => ({ ...t, children: [], parentKey: null }));
		linkTasks(flat, new Map(), new Set([PATH]));
		expect(flat.map((t) => t.parentKey)).toEqual([null, `${PATH}:0`, `${PATH}:1`, `${PATH}:0`, null]);
	});

	it('does not treat a task under a finished one as a child of anything', () => {
		// The store leaves finished tasks (and what is under them) out of `children`.
		const orphan = task({ path: PATH, line: 3, raw: '\t\t- [ ] under done' });
		const parent = task({ path: PATH, line: 0, raw: '- [ ] p' });
		linkTasks([parent, orphan], new Map());
		expect(orphan.parentKey).toBeNull();
	});
});

describe('inherited dates', () => {
	it('takes the earlier due date and the later start date down the tree', () => {
		const tasks = note(
			['- [ ] a', '\t- [ ] b', '\t\t- [ ] c', '\t- [ ] d'],
			{
				0: { due: '2026-12-20', start: '2026-12-05' },
				1: { due: '2026-12-25', start: '2026-12-08' },
				2: { start: '2026-12-01' },
				3: { due: '2026-12-15' },
			},
		);
		expect(tasks.map((t) => [t.effectiveDue, t.effectiveStart])).toEqual([
			['2026-12-20', '2026-12-05'],
			['2026-12-20', '2026-12-08'],
			['2026-12-20', '2026-12-08'],
			['2026-12-15', '2026-12-05'],
		]);
	});

	it('never changes the written dates', () => {
		const tasks = note(['- [ ] a', '\t- [ ] b'], { 0: { due: '2026-12-20' }, 1: { due: '2026-12-25' } });
		expect(tasks[1]?.due).toBe('2026-12-25');
		expect(tasks[1]?.raw).toBe('\t- [ ] b');
	});

	it('flags a task due after its parent', () => {
		const tasks = note(['- [ ] a', '\t- [ ] b', '\t- [ ] c', '\t- [ ] d'], {
			0: { due: '2026-12-20' },
			1: { due: '2026-12-25' },
			2: { due: '2026-12-20' },
			3: { due: '2026-12-19' },
		});
		expect(tasks.map((t) => t.dueConflict)).toEqual([false, true, false, false]);
	});

	it('uses the project note as the parent of the tasks at the top of it', () => {
		const p = project({ due: '2026-12-30', start: '2026-12-12' });
		const tasks = note(['- [ ] a', '\t- [ ] b', '- [ ] c'], { 2: { due: '2027-01-05' } }, PATH, new Map([[PATH, p]]));
		expect(tasks.map((t) => [t.effectiveDue, t.effectiveStart, t.dueConflict])).toEqual([
			['2026-12-30', '2026-12-12', false],
			['2026-12-30', '2026-12-12', false],
			['2026-12-30', '2026-12-12', true],
		]);
	});

	it('uses the inherited start for dimming and availability', () => {
		const tasks = note(['- [ ] a', '\t- [ ] b'], { 0: { start: '2026-12-20' } });
		const child = tasks[1] as TaskItem;
		expect(startsLater(child, TODAY)).toBe(true);
		expect(availableTasks([child], tasks, new Map(), TODAY, layout)).toEqual([]);
		expect(availableTasks([child], tasks, new Map(), '2026-12-21', layout)).toEqual([child]);
	});

	it('does not let an inherited due date past the other availability checks', () => {
		// Every task of an overdue sequential project inherits its due date, but only the first is available.
		const p = project({ due: '2026-12-01', sequential: true });
		const tasks = note(['- [ ] a', '\t- [ ] a1', '- [ ] b', '\t- [ ] b1'], {}, PATH, new Map([[PATH, p]]));
		const open = availableTasks(tasks, tasks, new Map([[PATH, p]]), TODAY, layout).map((t) => t.text);
		expect(open).toEqual(['a', 'a1']);
		const hold = project({ due: '2026-12-01', status: 'on-hold' });
		expect(availableTasks(tasks, tasks, new Map([[PATH, hold]]), TODAY, layout)).toEqual([]);
	});

	it('still lets a task whose own due date is today through', () => {
		const p = project({ sequential: true });
		const tasks = note(['- [ ] a', '- [ ] b'], { 1: { due: TODAY } }, PATH, new Map([[PATH, p]]));
		expect(availableTasks(tasks, tasks, new Map([[PATH, p]]), TODAY, layout).map((t) => t.text)).toEqual(['a', 'b']);
	});

	it('groups by the effective due date', () => {
		const tasks = note(['- [ ] a', '\t- [ ] b'], { 0: { due: '2026-12-20' } });
		const groups = groupTasks(tasks, 'dueStatus', new Map(), TODAY, '');
		expect(groups.map((g) => [g.title, g.tasks.length])).toEqual([['Later', 2]]);
	});
});

describe('rows in a view', () => {
	const tasks = note(['- [ ] top', '\t- note under top', '\t- [ ] mid', '\t\t- [ ] leaf', '\t- [ ] other', '- [ ] next'], {}, '6. Lists/Inbox.md');
	const inbox = (over = {}) => content({ type: 'inbox' }, tasks, new Map(), over);

	it('lists only the tasks that are not under another matched task, collapsed by default', () => {
		expect(lines(inbox())).toEqual(['top', 'next']);
		const [top, next] = inbox().sections[0]?.rows ?? [];
		expect([top?.subtasks, top?.notes.length, top?.nestedOpen]).toEqual([2, 1, false]);
		expect([next?.subtasks, next?.notes.length]).toEqual([0, 0]);
	});

	it('lists every open descendant, at every depth, under an open task', () => {
		const open = (t: TaskItem) => t.text !== 'mid';
		expect(lines(inbox({ isNestedOpen: open }))).toEqual(['top', '>mid', '>other', 'next']);
		expect(lines(inbox({ isNestedOpen: allOpen }))).toEqual(['top', '>mid', '>>leaf', '>other', 'next']);
	});

	it('offers a disclosure for a task that has only notes, and shows no row for them', () => {
		const t = note(['- [ ] only notes', '\t- a note'], {}, '6. Lists/Inbox.md');
		const row = content({ type: 'inbox' }, t).sections[0]?.rows[0];
		expect([row?.subtasks, row?.notes.length]).toEqual([0, 1]);
	});

	it('gives every row a different key even when a task is listed twice', () => {
		const rows = inbox({ isNestedOpen: allOpen }).sections.flatMap((s) => s.rows);
		expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
	});

	it('gives a matched task whose parent is not in the results its own row with a breadcrumb', () => {
		const route: Route = { type: 'perspective', id: 'q' };
		const found = [tasks[2]] as TaskItem[];
		const s = loadSettings({ perspectives: [{ id: 'q', name: 'Q', icon: 'x', query: 'x', groupBy: 'none', onlyAvailable: false }] });
		const c = buildContent({ route, tasks, projects: new Map(), config, settings: s, today: TODAY, runQuery: () => ({ tasks: found, error: null }) });
		const row = c.sections[0]?.rows[0];
		expect([row?.task.text, row?.depth, row?.crumb]).toEqual(['leaf', 0, 'top › mid']);
	});

	it('hides a matched child under its matched parent in a perspective, and shows a parent that was not matched as a breadcrumb', () => {
		const s = loadSettings({ perspectives: [{ id: 'q', name: 'Q', icon: 'x', query: 'x', groupBy: 'none', onlyAvailable: false }] });
		const run = (found: TaskItem[]) =>
			buildContent({ route: { type: 'perspective', id: 'q' }, tasks, projects: new Map(), config, settings: s, today: TODAY, runQuery: () => ({ tasks: found, error: null }), isNestedOpen: allOpen });
		expect(lines(run([tasks[0], tasks[2], tasks[3]] as TaskItem[]))).toEqual(['top', '>mid', '>>leaf', '>other']);
		expect(lines(run([tasks[1], tasks[3]] as TaskItem[]))).toEqual(['mid', '>leaf', 'other']);
	});

	it('shows a project note with its top-level tasks and the rest under them', () => {
		const p = project();
		const inProject = note(['- [ ] a', '\t- [ ] b', '- [ ] c']);
		const c = content({ type: 'project', path: PATH }, inProject, new Map([[PATH, p]]), { isNestedOpen: allOpen });
		expect(lines(c)).toEqual(['a', '>b', 'c']);
		expect(lines(content({ type: 'project', path: PATH }, inProject, new Map([[PATH, p]])))).toEqual(['a', 'c']);
	});

	it('dims all but the first task of a sequential project, and the subtasks of a dimmed one', () => {
		const p = project({ sequential: true });
		const inProject = note(['- [ ] a', '\t- [ ] b', '- [ ] c', '\t- [ ] d']);
		const c = content({ type: 'project', path: PATH }, inProject, new Map([[PATH, p]]), { isNestedOpen: allOpen });
		expect(c.sections[0]?.rows.map((r) => [r.task.text, r.dimmed])).toEqual([
			['a', false],
			['b', false],
			['c', true],
			['d', true],
		]);
	});
});

describe('Upcoming', () => {
	const section = (c: Content, key: string) => c.sections.find((s) => s.key === key);

	it('keeps a child on its parent when they are due the same day, and breaks an earlier one out on its own day', () => {
		const tasks = note(['- [ ] parent', '\t- [ ] same', '\t- [ ] later', '\t- [ ] earlier', '\t- [ ] none'], {
			0: { due: '2026-12-20' },
			1: { due: '2026-12-20' },
			2: { due: '2026-12-30' },
			3: { due: '2026-12-15' },
		}, '6. Lists/Inbox.md');
		const days = upcomingSections(tasks, TODAY, layout, false, []);
		expect(days.filter((s) => s.tasks.length).map((s) => [s.key, s.tasks.map((t) => t.text)])).toEqual([
			['2026-12-15', ['earlier']],
			['2026-12-20', ['parent']],
		]);
		const c = content({ type: 'upcoming' }, tasks, new Map(), { isNestedOpen: allOpen });
		// The parent lists all four children, including the one that also has a day of its own.
		expect(lines({ ...c, sections: c.sections.filter((s) => s.rows.length) })).toEqual(['earlier', 'parent', '>same', '>later', '>earlier', '>none']);
		const row = section(c, '2026-12-15')?.rows[0];
		expect([row?.crumb]).toEqual(['parent']);
		const rows = c.sections.flatMap((s) => s.rows);
		expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
	});

	it('places a child whose own due date is later than its parent’s at the parent’s day', () => {
		const tasks = note(['- [ ] parent', '\t- [ ] late'], { 0: { due: '2026-12-20' }, 1: { due: '2026-12-30' } }, '6. Lists/Inbox.md');
		const days = upcomingSections(tasks, TODAY, layout, false, []);
		expect(days.filter((s) => s.tasks.length).map((s) => [s.key, s.tasks.map((t) => t.text)])).toEqual([['2026-12-20', ['parent']]]);
	});

	it('does not list the same overdue task twice when parent and child are overdue on different days', () => {
		const tasks = note(['- [ ] parent', '\t- [ ] child'], { 0: { due: '2026-12-05' }, 1: { due: '2026-12-01' } }, '6. Lists/Inbox.md');
		const c = content({ type: 'upcoming' }, tasks, new Map(), { isNestedOpen: allOpen });
		const rows = section(c, 'overdue')?.rows ?? [];
		expect(rows.map((r) => `${r.depth}${r.task.text}`)).toEqual(['0child', '0parent', '1child']);
		expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
	});

	it('counts what is placed, not what is nested', () => {
		const tasks = note(['- [ ] parent', '\t- [ ] a', '\t- [ ] b'], { 0: { due: TODAY } }, '6. Lists/Inbox.md');
		expect(dueCounts(tasks, TODAY, layout, [])).toEqual({ overdue: 0, today: 1 });
	});

	it('lists a due project with its open tasks, and leaves those that inherit its date off the day', () => {
		const p = project({ due: '2026-12-20' });
		const tasks = note(['- [ ] a', '\t- [ ] sub', '- [ ] b', '- [ ] early'], { 3: { due: '2026-12-12' } }, PATH, new Map([[PATH, p]]));
		const days = upcomingSections(tasks, TODAY, layout, false, [p]);
		expect(days.filter((s) => s.tasks.length || s.projects?.length).map((s) => [s.key, s.tasks.map((t) => t.text), s.projects?.map((x) => x.name)])).toEqual([
			['2026-12-12', ['early'], []],
			['2026-12-20', [], ['P']],
		]);
		expect(dueCounts(tasks, TODAY, layout, [p])).toEqual({ overdue: 0, today: 0 });
	});

	it('opens a project’s tasks as rows, collapsed until opened, and dims all but the first when it is sequential', () => {
		const p = project({ due: '2026-12-20', sequential: true });
		const tasks = note(['- [ ] a', '\t- [ ] sub', '- [ ] b'], {}, PATH, new Map([[PATH, p]]));
		const projects = new Map([[PATH, p]]);
		const closed = content({ type: 'upcoming' }, tasks, projects);
		const entry = section(closed, '2026-12-20')?.projects?.[0];
		expect([entry?.open, entry?.count, entry?.rows.length]).toEqual([false, 3, 0]);
		const opened = content({ type: 'upcoming' }, tasks, projects, { isKeyOpen: () => true });
		const rows = section(opened, '2026-12-20')?.projects?.[0]?.rows ?? [];
		expect(rows.map((r) => [r.task.text, r.dimmed])).toEqual([
			['a', false],
			['b', true],
		]);
	});

	it('leaves out the tasks of a project that is not listed when they only inherit its date', () => {
		const p = project({ due: '2026-12-20', status: 'on-hold' });
		const tasks = note(['- [ ] inherits', '- [ ] own'], { 1: { due: '2026-12-20' } }, PATH, new Map([[PATH, p]]));
		const days = upcomingSections(tasks, TODAY, layout, false, [p]);
		expect(days.filter((s) => s.tasks.length).map((s) => s.tasks.map((t) => t.text))).toEqual([['own']]);
	});
});
