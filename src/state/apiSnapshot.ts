// Builds the API snapshot: everything the apps show, from one read. Pure, so
// it can be tested without Obsidian. The views come from `buildContent`, so
// they match what Purist shows on screen.

import { resolveFavorites } from '../data/favorites';
import type { PuristSettings } from '../data/settings';
import { inboxTasks, isLive, nestedTags, projectList, statusOptions, upcomingSections } from '../data/selectors';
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

/** A short hash of a perspective's contents, sent back as If-Match. (cyrb53) */
export function perspectiveRevision(p: Perspective): string {
	const text = JSON.stringify([p.name, p.icon, p.query, p.groupBy, p.onlyAvailable]);
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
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
		children: t.children.map((c) =>
			c.kind === 'task'
				? { kind: 'task', line: c.line, depth: c.depth, task: c.task.key }
				: { kind: 'note', line: c.line, depth: c.depth, text: c.text },
		),
	};
}

function viewJson(content: Content): Record<string, unknown> {
	return {
		title: content.title,
		empty: content.empty,
		error: content.error,
		sections: content.sections.map((s) => ({
			key: s.key,
			title: s.title,
			projects: (s.projects ?? []).map((p) => p.path),
			rows: s.rows.map((r) => ({
				task: r.task.key,
				depth: r.depth,
				dimmed: r.dimmed,
				source: r.source,
				nested: r.nested,
				nestedOpen: r.nestedOpen,
			})),
		})),
	};
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildSnapshot(input: SnapshotInput): Record<string, unknown> {
	const { tasks, projects, config, settings, today } = input;
	const counts = copyCounts(tasks);
	const view = (route: Route): Record<string, unknown> =>
		viewJson(buildContent({ route, tasks, projects, config, settings, today, runQuery: input.runQuery }));

	const taskMap: Record<string, unknown> = {};
	for (const t of [...tasks].sort((a, b) => byText(a.path, b.path) || a.line - b.line)) taskMap[t.key] = taskJson(t, counts);

	const live = [...projects.values()].filter((p) => isLive(p, settings)).sort((a, b) => byText(a.path, b.path));
	const projectViews: Record<string, unknown> = {};
	for (const p of live) projectViews[p.path] = view({ type: 'project', path: p.path });

	const tagViews: Record<string, unknown> = {};
	const tags = nestedTags(tasks, settings.tagsParent, settings);
	for (const t of tags) tagViews[t.tag] = view({ type: 'tag', tag: t.tag });

	const perspectiveViews: Record<string, unknown> = {};
	for (const p of settings.perspectives) perspectiveViews[p.id] = view({ type: 'perspective', id: p.id });

	const areas = [...new Set(live.map((p) => p.area).filter((a): a is string => !!a))].sort((a, b) =>
		a.localeCompare(b, undefined, { numeric: true }),
	);

	return {
		schema: SNAPSHOT_SCHEMA,
		today,
		tasks: taskMap,
		projects: [...projects.values()]
			.sort((a, b) => byText(a.path, b.path))
			.map((p) => ({ ...p, live: isLive(p, settings) })),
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
			tags: tagViews,
		},
		perspectives: settings.perspectives.map((p) => ({ ...p, revision: perspectiveRevision(p) })),
		favorites: resolveFavorites(settings.favorites, {
			projects,
			perspectives: settings.perspectives,
			tasks,
			tagsParent: settings.tagsParent,
			layout: settings,
		}),
		counts: {
			inbox: inboxTasks(tasks, settings).length,
			due: upcomingSections(tasks, today, settings, false, projects.values())
				.filter((s) => s.key === 'overdue' || s.key === today)
				.reduce((n, s) => n + s.tasks.length + (s.projects?.length ?? 0), 0),
		},
		tags: tags.map((t) => ({ tag: t.tag, name: t.name, count: t.count })),
		projectOptions: {
			statuses: statusOptions(projects.values(), settings, ''),
			areas,
			canCreate: settings.newProjectChoice !== '',
		},
	};
}
