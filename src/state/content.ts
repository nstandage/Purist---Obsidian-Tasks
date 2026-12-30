// Turns a snapshot into what the current view lists. No UI or Obsidian here.

import { notesOnly } from '../data/children';
import { noteName } from '../data/display';
import { ancestorsOf, buildTree, topLevel } from '../data/tree';
import {
	availableTasks,
	groupTasks,
	inboxTasks,
	projectView,
	startsLater,
	tagName,
	tasksWithTag,
	upcomingSections,
	type Section,
} from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import type { ChildItem, Day, Perspective, Project, TaskItem, TasksConfig } from '../data/types';

export type Route =
	| { type: 'inbox' }
	| { type: 'upcoming' }
	| { type: 'perspective'; id: string }
	| { type: 'tag'; tag: string }
	| { type: 'project'; path: string };

export interface Row {
	/** Unique per listed row. A task can be listed twice (in two groups, or on its own day and under its parent), so a nested row's key includes the rows above it. */
	key: string;
	path: string;
	line: number;
	raw: string;
	task: TaskItem;
	/** 0 for a row of its own; one more for each open task above it that it is listed under. */
	depth: number;
	dimmed: boolean;
	source: string | null;
	/** The open tasks it sits under, outermost first, when it is a row of its own although its parent is not shown. */
	crumb: string | null;
	/** How many open subtasks sit directly under it. */
	subtasks: number;
	/** Its own notes (not those of its subtasks), listed under it while it is open. */
	notes: ChildItem[];
	/** Whether its subtasks and notes are shown. Closed unless a person opened them. */
	nestedOpen: boolean;
}

/** A project due on a day, and its open tasks. */
export interface ProjectEntry {
	project: Project;
	/** The project's open tasks as rows; empty while it is closed. */
	rows: Row[];
	/** How many open tasks the project's note has. */
	count: number;
	open: boolean;
}

export interface Content {
	title: string;
	sections: { key: string; title: string; rows: Row[]; projects?: ProjectEntry[] }[];
	empty: string;
	error: string | null;
	project: Project | null;
	perspective: Perspective | null;
}

export interface ContentInput {
	route: Route;
	tasks: TaskItem[];
	projects: Map<string, Project>;
	config: TasksConfig;
	settings: PuristSettings;
	today: Day;
	runQuery: (query: string) => { tasks: TaskItem[]; error: string | null };
	/** Whether a task's subtasks and notes are shown, given what the view does by default. */
	isNestedOpen?: (task: TaskItem, byDefault: boolean) => boolean;
	/** The same for anything else that opens, such as a project's list of tasks in Upcoming. */
	isKeyOpen?: (key: string, byDefault: boolean) => boolean;
}

/** The key under which the open state of a project's list in Upcoming is remembered. */
export const projectOpenKey = (path: string): string => `project|${path}`;

export function buildContent(input: ContentInput): Content {
	const { route, tasks, projects, config, settings, today } = input;
	const isNestedOpen = input.isNestedOpen ?? ((_task: TaskItem, byDefault: boolean) => byDefault);
	const isKeyOpen = input.isKeyOpen ?? ((_key: string, byDefault: boolean) => byDefault);
	const tree = buildTree(tasks);
	const base: Content = {
		title: '',
		sections: [],
		empty: 'No open tasks.',
		error: null,
		project: null,
		perspective: null,
	};

	/**
	 * A row for each task, then (for a task that is open) rows for everything under it,
	 * at every depth. A shown parent lists all its open descendants, whether or not they
	 * matched the view.
	 */
	const rowsFor = (
		list: { task: TaskItem; dimmed?: boolean }[],
		keyPrefix: string,
		source: (task: TaskItem) => string | null,
		sectionTitle = '',
	): Row[] => {
		const out: Row[] = [];
		const visit = (task: TaskItem, depth: number, key: string, dimmedAbove: boolean, top: boolean) => {
			const kids = tree.kids.get(task.key) ?? [];
			const notes = notesOnly(task.children);
			const open = (kids.length > 0 || notes.length > 0) && isNestedOpen(task, false);
			const dimmed = dimmedAbove || startsLater(task, today);
			const where = top ? source(task) : null;
			out.push({
				key,
				path: task.path,
				line: task.line,
				raw: task.raw,
				task,
				depth,
				dimmed,
				// A source that only repeats the section heading is noise.
				source: where === sectionTitle ? null : where,
				crumb: top ? crumbOf(task) : null,
				subtasks: kids.length,
				notes,
				nestedOpen: open,
			});
			if (open) for (const kid of kids) visit(kid, depth + 1, `${key}>${kid.key}`, dimmed, false);
		};
		for (const item of list) visit(item.task, 0, `${keyPrefix}|${item.task.key}`, item.dimmed ?? false, true);
		return out;
	};
	const crumbOf = (task: TaskItem): string | null => {
		const above = ancestorsOf(task, tree);
		return above.length ? above.reverse().map((a) => a.text).join(' › ') : null;
	};

	/** Sections of tasks that are rows of their own: a task under another task of the same result is listed under it. */
	const listed = (sections: Section[], source: (task: TaskItem) => string | null) => {
		const top = new Set(topLevel(sections.flatMap((s) => s.tasks), tree).map((t) => t.key));
		return sections.map((s) => ({
			key: s.key,
			title: s.title,
			rows: rowsFor(
				s.tasks.filter((t) => top.has(t.key)).map((task) => ({ task })),
				s.key,
				source,
				s.title,
			),
		}));
	};
	/** The project, or the note a task lives in. */
	const home = (task: TaskItem) => projects.get(task.path)?.name ?? noteName(task.path);

	switch (route.type) {
		case 'inbox': {
			const list = inboxTasks(tasks, settings);
			return {
				...base,
				title: 'Inbox',
				empty: 'Inbox is empty.',
				sections: listed(list.length ? [{ key: 'inbox', title: '', tasks: list }] : [], (t) =>
					t.path === settings.inboxFile ? null : noteName(t.path),
				),
			};
		}
		case 'upcoming': {
			const sections = upcomingSections(tasks, today, settings, settings.showOnStartDay, projects.values());
			const any = sections.some((s) => s.tasks.length || s.projects?.length);
			const openByPath = new Map<string, TaskItem[]>();
			for (const t of tasks) openByPath.set(t.path, [...(openByPath.get(t.path) ?? []), t]);
			return {
				...base,
				title: 'Upcoming',
				empty: 'Nothing due or scheduled.',
				// Placement has already decided which tasks stand on their own: one under a parent due the same day is not placed.
				sections: any
					? sections.map((s) => ({
							key: s.key,
							title: s.title,
							rows: rowsFor(
								s.tasks.map((task) => ({ task })),
								s.key,
								home,
								s.title,
							),
							projects: (s.projects ?? []).map((project): ProjectEntry => {
								const open = isKeyOpen(projectOpenKey(project.path), false);
								const own = projectView(openByPath.get(project.path) ?? [], project, settings, today).own;
								return {
									project,
									open,
									count: openByPath.get(project.path)?.length ?? 0,
									rows: open ? rowsFor(own, `${s.key}|${projectOpenKey(project.path)}`, () => null) : [],
								};
							}),
						}))
					: [],
			};
		}
		case 'perspective': {
			const perspective = settings.perspectives.find((p) => p.id === route.id) ?? null;
			if (!perspective) return { ...base, title: 'Perspective', empty: 'This perspective no longer exists.' };
			const result = input.runQuery(perspective.query);
			const matches = perspective.onlyAvailable
				? availableTasks(result.tasks, tasks, projects, today, settings)
				: result.tasks;
			return {
				...base,
				title: perspective.name,
				perspective,
				error: result.error,
				sections: listed(groupTasks(matches, perspective.groupBy, projects, today, config.globalFilter), home),
			};
		}
		case 'tag': {
			const list = tasksWithTag(tasks, route.tag, settings);
			return {
				...base,
				title: tagName(route.tag, settings.tagsParent),
				empty: 'No open tasks with this tag.',
				sections: listed(list.length ? [{ key: 'tag', title: '', tasks: list }] : [], home),
			};
		}
		case 'project': {
			const project = projects.get(route.path) ?? null;
			if (!project) return { ...base, title: noteName(route.path), empty: 'This project note no longer exists.' };
			const view = projectView(tasks, project, settings, today);
			const sections: Content['sections'] = [];
			if (view.own.length) {
				sections.push({ key: 'own', title: '', rows: rowsFor(view.own, 'own', () => null) });
			}
			const linkedTop = new Set(topLevel(view.linked.map((r) => r.task), tree).map((t) => t.key));
			const linked = view.linked.filter((r) => linkedTop.has(r.task.key));
			if (linked.length) {
				sections.push({
					key: 'linked',
					title: 'Linked from elsewhere',
					rows: rowsFor(linked, 'linked', (t) => noteName(t.path)),
				});
			}
			return { ...base, title: project.name, project, sections };
		}
	}
}
