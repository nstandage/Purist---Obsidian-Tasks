// Builds the API snapshot: everything the apps show, from one read. Pure, so
// it can be tested without Obsidian. The views come from `buildContent`, so
// they match what Purist shows on screen.

import { notesOnly } from '../data/children';
import { segments, type Segment } from '../data/display';
import { resolveFavorites } from '../data/favorites';
import type { PuristSettings } from '../data/settings';
import { dueCounts, inboxTasks, isLive, nestedTagNames, nestedTags, projectKind, projectList, startsLater, statusOptions } from '../data/selectors';
import type { Day, Perspective, Project, TaskItem, TasksConfig } from '../data/types';
import { buildContent, type Content, type Route } from './content';

export const SNAPSHOT_SCHEMA = 1;

export interface TaskRefJson {
	path: string;
	line: number;
	raw: string;
	fileCopies: number;
	vaultCopies: number;
}

export interface SnapshotInput {
	tasks: TaskItem[];
	projects: Map<string, Project>;
	config: TasksConfig;
	settings: PuristSettings;
	today: Day;
	runQuery: (query: string) => { tasks: TaskItem[]; error: string | null };
	/** Every tag Obsidian knows, on open tasks or not. */
	allTags?: string[];
	/** Why projects can't be created through the API, or null. */
	projectCreationProblem?: string | null;
}

const PRIORITIES = ['highest', 'high', 'medium', 'none', 'low', 'lowest'] as const;

/** How many open tasks have exactly this line, in the same note and in the whole vault. */
export function copyCounts(tasks: TaskItem[]): (task: TaskItem) => { fileCopies: number; vaultCopies: number } {
	const inFile = new Map<string, number>();
	const inVault = new Map<string, number>();
	for (const t of tasks) {
		inFile.set(`${t.path}\n${t.raw}`, (inFile.get(`${t.path}\n${t.raw}`) ?? 0) + 1);
		inVault.set(t.raw, (inVault.get(t.raw) ?? 0) + 1);
	}
	return (t) => ({ fileCopies: inFile.get(`${t.path}\n${t.raw}`) ?? 1, vaultCopies: inVault.get(t.raw) ?? 1 });
}

import { revisionOf, withRevision } from '../data/perspectives';
export const perspectiveRevision = revisionOf;

/** The settings an app needs, with defaults filled in. Never the whole of `data.json`. */
export function settingsJson(s: PuristSettings): Record<string, unknown> {
	return {
		projectsFolder: s.projectsFolder,
		inboxFile: s.inboxFile,
		excludedFolders: s.excludedFolders,
		actionsHeading: s.actionsHeading,
		notesHeading: s.notesHeading,
		properties: s.properties,
		activeStatus: s.activeStatus,
		onHoldStatus: s.onHoldStatus,
		ongoingStatus: s.ongoingStatus,
		somedayStatuses: s.somedayStatuses,
		tagsParent: s.tagsParent,
		confirmSubtasks: s.confirmSubtasks,
		showOnStartDay: s.showOnStartDay,
		newProjectChoice: s.newProjectChoice,
		projectTemplateAcceptsAnswers: s.projectTemplateAcceptsAnswers,
	};
}

export function projectJson(p: Project, settings: PuristSettings): Record<string, unknown> {
	return { ...p, order: p.order ?? null, live: isLive(p, settings), kind: projectKind(p, settings) };
}

export function taskJson(t: TaskItem, counts: ReturnType<typeof copyCounts>): Record<string, unknown> {
	return {
		ref: { path: t.path, line: t.line, raw: t.raw, ...counts(t) } satisfies TaskRefJson,
		text: t.text,
		status: t.statusType,
		due: t.due,
		start: t.start,
		scheduled: t.scheduled,
		priority: PRIORITIES[t.priority] ?? 'none',
		recurrence: t.recurrence || null,
		tags: t.tags,
		blocked: t.blocked,
		parent: t.parentKey,
		effectiveDue: t.effectiveDue,
		effectiveStart: t.effectiveStart,
		dueConflict: t.dueConflict,
		children: t.children.map((c) =>
			c.kind === 'task'
				? { kind: 'task', line: c.line, depth: c.depth, task: c.task.key }
				: { kind: 'note', line: c.line, depth: c.depth, text: c.text },
		),
		// What the task's own disclosure triangle opens: the subtasks directly under it, and its own notes.
		kids: t.children.flatMap((c) => (c.kind === 'task' && c.task.parentKey === t.key ? [c.task.key] : [])),
		notes: notesOnly(t.children).flatMap((c) => (c.kind === 'note' ? [{ line: c.line, depth: c.depth, text: c.text, ...partsJson(c.text) }] : [])),
		...partsJson(t.text),
	};
}

/** The links and tags in a text, already picked out for display. Left out when there are none. */
function partsJson(text: string): { parts?: Segment[] } {
	const parts = segments(text);
	return parts.some((p) => p.kind !== 'text') ? { parts } : {};
}

function viewJson(content: Content): Record<string, unknown> {
	return {
		title: content.title,
		empty: content.empty,
		error: content.error,
		sections: content.sections.map((s) => ({
			key: s.key,
			title: s.title,
			projects: (s.projects ?? []).map((p) => p.project.path),
			rows: s.rows.map((r) => ({
				task: r.task.key,
				depth: r.depth,
				dimmed: r.dimmed,
				source: r.source,
				crumb: r.crumb,
				subtasks: r.subtasks,
				nestedOpen: r.nestedOpen,
			})),
		})),
	};
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildSnapshot(input: SnapshotInput): Record<string, unknown> {
	const { tasks, projects, config, settings, today } = input;
	const dueNow = dueCounts(tasks, today, settings, projects.values());
	const dueTotal = dueNow.overdue + dueNow.today;
	const counts = copyCounts(tasks);
	const view = (route: Route): Record<string, unknown> =>
		viewJson(buildContent({ route, tasks, projects, config, settings, today, runQuery: input.runQuery }));

	const taskMap: Record<string, unknown> = {};
	for (const t of [...tasks].sort((a, b) => byText(a.path, b.path) || a.line - b.line)) taskMap[t.key] = taskJson(t, counts);

	const live = [...projects.values()].filter((p) => isLive(p, settings)).sort((a, b) => byText(a.path, b.path));
	const projectViews: Record<string, unknown> = {};
	for (const p of live) projectViews[p.path] = view({ type: 'project', path: p.path });
	// Kept apart, so `projects` still means the listed ones.
	const otherViews: Record<string, unknown> = {};
	for (const p of [...projects.values()].filter((p) => !isLive(p, settings)).sort((a, b) => byText(a.path, b.path))) {
		otherViews[p.path] = view({ type: 'project', path: p.path });
	}

	const tagViews: Record<string, unknown> = {};
	const tags = nestedTags(tasks, settings.tagsParent, settings);
	for (const t of tags) tagViews[t.tag] = view({ type: 'tag', tag: t.tag });

	const perspectiveViews: Record<string, unknown> = {};
	for (const p of settings.perspectives) perspectiveViews[p.id] = view({ type: 'perspective', id: p.id });

	const areas = [...new Set([...projects.values()].map((p) => p.area).filter((a): a is string => !!a))].sort((a, b) =>
		a.localeCompare(b, undefined, { numeric: true }),
	);

	return {
		schema: SNAPSHOT_SCHEMA,
		today,
		tasks: taskMap,
		projects: [...projects.values()]
			.sort((a, b) => byText(a.path, b.path))
			.map((p) => ({ ...projectJson(p, settings), openTasks: tasks.filter((t) => t.path === p.path).length })),
		projectGroups: projectList(projects, tasks, settings, today).map((g) => ({
			area: g.area,
			rows: g.rows.map((r) => ({
				path: r.project.path,
				depth: r.depth,
				onHold: r.onHold,
				stalled: r.stalled,
				urgency: r.urgency,
				notStarted: r.notStarted,
			})),
		})),
		views: {
			inbox: view({ type: 'inbox' }),
			upcoming: view({ type: 'upcoming' }),
			perspectives: perspectiveViews,
			projects: projectViews,
			otherProjects: otherViews,
			tags: tagViews,
		},
		perspectives: settings.perspectives.map(withRevision),
		favorites: resolveFavorites(settings.favorites, {
			projects,
			perspectives: settings.perspectives,
			tasks,
			tagsParent: settings.tagsParent,
			layout: settings,
		}),
		counts: {
			inbox: inboxTasks(tasks, settings).length,
			due: dueTotal,
			overdue: dueNow.overdue,
			today: dueNow.today,
		},
		tags: tags.map((t) => ({ tag: t.tag, name: t.name, count: t.count })),
		knownTags: nestedTagNames([...tags.map((t) => t.tag), ...(input.allTags ?? [])], settings.tagsParent),
		waiting: tasks.filter((t) => startsLater(t, today)).map((t) => t.key).sort(byText),
		settings: settingsJson(settings),
		projectOptions: {
			statuses: statusOptions(projects.values(), settings, ''),
			areas,
			canCreate: settings.newProjectChoice !== '',
			problem: input.projectCreationProblem ?? null,
		},
	};
}
