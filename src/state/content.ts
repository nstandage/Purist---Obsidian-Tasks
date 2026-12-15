// Turns a snapshot into what the current view lists. No UI or Obsidian here.

import { noteName } from '../data/display';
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
import type { Day, Perspective, Project, TaskItem, TasksConfig } from '../data/types';

export type Route =
	| { type: 'inbox' }
	| { type: 'upcoming' }
	| { type: 'perspective'; id: string }
	| { type: 'tag'; tag: string }
	| { type: 'project'; path: string };

export interface Row {
	/** Unique per listed row; a task grouped by tag can appear twice. */
	key: string;
	path: string;
	line: number;
	raw: string;
	task: TaskItem;
	depth: number;
	dimmed: boolean;
	source: string | null;
	/** Which of the task's nested items to list under it: all, or only notes (subtasks are rows of their own). */
	nested: 'all' | 'notes';
	/** Whether nested items start out shown. A person's own choice for a task overrides this. */
	nestedOpen: boolean;
}

export interface Content {
	title: string;
	sections: { key: string; title: string; rows: Row[]; projects?: Project[] }[];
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
	/** Whether a task's nested items are shown, given what the view does by default. Closing a project task hides its subtask rows. */
	isNestedOpen?: (task: TaskItem, byDefault: boolean) => boolean;
}

function makeRow(task: TaskItem, section: string, source: string | null, extra: Partial<Row> = {}): Row {
	return {
		key: `${section}|${task.key}`,
		path: task.path,
		line: task.line,
		raw: task.raw,
		task,
		depth: 0,
		dimmed: false,
		source,
		nested: 'all',
		nestedOpen: false,
		...extra,
	};
}

export function buildContent(input: ContentInput): Content {
	const { route, tasks, projects, config, settings, today } = input;
	const isNestedOpen = input.isNestedOpen ?? ((_task: TaskItem, byDefault: boolean) => byDefault);
	/** Every list greys out tasks that cannot be started yet; a view may dim more. */
	const row = (task: TaskItem, section: string, source: string | null, extra: Partial<Row> = {}) =>
		makeRow(task, section, source, { dimmed: startsLater(task, today), ...extra });
	const base: Content = {
		title: '',
		sections: [],
		empty: 'No open tasks.',
		error: null,
		project: null,
		perspective: null,
	};
	const listed = (sections: Section[], source: (task: TaskItem) => string | null, extra: Partial<Row> = {}) =>
		sections.map((s) => ({
			key: s.key,
			title: s.title,
			// A source that only repeats the section heading is noise.
			rows: s.tasks.map((t) => row(t, s.key, source(t) === s.title ? null : source(t), extra)),
			projects: s.projects ?? [],
		}));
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
			return {
				...base,
				title: 'Upcoming',
				empty: 'Nothing due.',
				// Upcoming is what you act on today, so what is nested under a task starts out shown.
				sections: any ? listed(sections, home, { nestedOpen: true }) : [],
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
				sections: listed(
					groupTasks(matches, perspective.groupBy, projects, today, config.globalFilter),
					home,
				),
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
			// A closed task hides the subtask rows under it, as well as its notes.
			let hideBelow: number | null = null;
			const shown = view.own.filter((r) => {
				if (hideBelow !== null && r.depth > hideBelow) return false;
				hideBelow = null;
				if (r.task.children.some((c) => c.kind === 'task') && !isNestedOpen(r.task, true)) hideBelow = r.depth;
				return true;
			});
			if (shown.length) {
				sections.push({
					key: 'own',
					title: '',
					rows: shown.map((r) => row(r.task, 'own', null, { depth: r.depth, dimmed: r.dimmed, nested: 'notes', nestedOpen: true })),
				});
			}
			if (view.linked.length) {
				sections.push({
					key: 'linked',
					title: 'Linked from elsewhere',
					rows: view.linked.map((r) =>
						row(r.task, 'linked', noteName(r.task.path), { dimmed: r.dimmed }),
					),
				});
			}
			return { ...base, title: project.name, project, sections };
		}
	}
}
