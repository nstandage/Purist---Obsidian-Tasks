// Which tasks and projects each view shows, and how they are grouped.

import { indentWidth } from './lines';
import type { Day, GroupBy, Project, TaskItem, VaultLayout } from './types';

export function inFolder(path: string, folder: string): boolean {
	const clean = folder.replace(/^\/+|\/+$/g, '');
	return clean !== '' && path.startsWith(`${clean}/`);
}

export function isProjectNote(path: string, layout: VaultLayout): boolean {
	return inFolder(path, layout.projectsFolder);
}

export function isExcluded(path: string, layout: VaultLayout): boolean {
	return layout.excludedFolders.some((folder) => inFolder(path, folder));
}

function byFileOrder(a: TaskItem, b: TaskItem): number {
	return a.path.localeCompare(b.path) || a.line - b.line;
}

/** Open tasks outside project notes and excluded folders. The inbox file comes first. */
export function inboxTasks(tasks: TaskItem[], layout: VaultLayout): TaskItem[] {
	const rank = (t: TaskItem) => (t.path === layout.inboxFile ? 0 : 1);
	return tasks
		.filter((t) => !isProjectNote(t.path, layout) && !isExcluded(t.path, layout))
		.sort((a, b) => rank(a) - rank(b) || byFileOrder(a, b));
}

export function addDays(day: Day, count: number): Day {
	const [y, m, d] = day.split('-').map(Number) as [number, number, number];
	return new Date(Date.UTC(y, m - 1, d + count)).toISOString().slice(0, 10);
}

export interface Section {
	key: string;
	title: string;
	tasks: TaskItem[];
}

function dayTitle(day: Day): string {
	const [y, m, d] = day.split('-').map(Number) as [number, number, number];
	return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		timeZone: 'UTC',
	});
}

function byPriority(a: TaskItem, b: TaskItem): number {
	return a.priority - b.priority || byFileOrder(a, b);
}

/** Overdue, Today, Tomorrow, then one section per later day that has tasks. */
export function upcomingSections(
	tasks: TaskItem[],
	today: Day,
	layout: VaultLayout,
	showOnStartDay: boolean,
): Section[] {
	const tomorrow = addDays(today, 1);
	const overdue: TaskItem[] = [];
	const days = new Map<Day, TaskItem[]>([
		[today, []],
		[tomorrow, []],
	]);
	for (const task of tasks) {
		if (isExcluded(task.path, layout)) continue;
		let day = task.due;
		if (!day && showOnStartDay) {
			// Shown on that one day only, so a past day never becomes overdue.
			const other = task.scheduled ?? task.start;
			if (other && other >= today) day = other;
		}
		if (!day) continue;
		if (day < today) overdue.push(task);
		else days.set(day, [...(days.get(day) ?? []), task]);
	}
	const sections: Section[] = [];
	if (overdue.length) {
		overdue.sort((a, b) => (a.due as string).localeCompare(b.due as string) || byPriority(a, b));
		sections.push({ key: 'overdue', title: 'Overdue', tasks: overdue });
	}
	for (const day of [...days.keys()].sort()) {
		const title = day === today ? 'Today' : day === tomorrow ? 'Tomorrow' : dayTitle(day);
		sections.push({ key: day, title, tasks: (days.get(day) as TaskItem[]).sort(byPriority) });
	}
	return sections;
}

function hasStatus(project: Project, status: string): boolean {
	return status !== '' && project.status === status;
}

/** Whether a project is ongoing: it has the ongoing status, or its `ongoing` property is true. */
export function isOngoing(project: Project, layout: VaultLayout): boolean {
	return project.ongoing || hasStatus(project, layout.ongoingStatus);
}

/** Projects that are listed in the sidebar and offered as a place to move tasks. */
export function isLive(project: Project, layout: VaultLayout): boolean {
	return (
		project.status === layout.activeStatus ||
		project.status === layout.onHoldStatus ||
		hasStatus(project, layout.ongoingStatus)
	);
}

/** Path -> line of the first open task in that note. */
function firstOpenLines(open: TaskItem[]): Map<string, number> {
	const first = new Map<string, number>();
	for (const t of open) {
		const line = first.get(t.path);
		if (line === undefined || t.line < line) first.set(t.path, t.line);
	}
	return first;
}

/**
 * "Only available": no future start, not blocked, project active, and only the
 * first open task of a sequential project. Due today or overdue always shows.
 */
export function availableTasks(
	selected: TaskItem[],
	allOpen: TaskItem[],
	projects: Map<string, Project>,
	today: Day,
	layout: VaultLayout,
): TaskItem[] {
	const first = firstOpenLines(allOpen);
	return selected.filter((task) => {
		if (task.due && task.due <= today) return true;
		if (task.start && task.start > today) return false;
		if (task.blocked) return false;
		const project = projects.get(task.path);
		if (!project) return true;
		// A note without a status counts as active, and an ongoing project is active too.
		if (project.status !== '' && project.status !== layout.activeStatus && !hasStatus(project, layout.ongoingStatus)) {
			return false;
		}
		return !project.sequential || first.get(task.path) === task.line;
	});
}

const PRIORITY_NAMES = ['Highest', 'High', 'Medium', 'No priority', 'Low', 'Lowest'];
const DUE_STATUS = ['Overdue', 'Today', 'Later', 'No due date'];

function projectOf(task: TaskItem, projects: Map<string, Project>): Project | undefined {
	return projects.get(task.path) ?? projects.get(task.linkedProjects[0] ?? '');
}

interface GroupLabel {
	/** Sort key. */
	order: string;
	title: string;
}

function labelsFor(
	task: TaskItem,
	groupBy: Exclude<GroupBy, 'none'>,
	projects: Map<string, Project>,
	today: Day,
	globalFilter: string,
): GroupLabel[] {
	const named = (title: string | null | undefined, missing: string): GroupLabel =>
		title ? { order: `0${title}`, title } : { order: '1', title: missing };
	switch (groupBy) {
		case 'dueDate':
			return [
				task.due ? { order: `0${task.due}`, title: dayTitle(task.due) } : { order: '1', title: 'No due date' },
			];
		case 'dueStatus': {
			const i = !task.due ? 3 : task.due < today ? 0 : task.due === today ? 1 : 2;
			return [{ order: String(i), title: DUE_STATUS[i] as string }];
		}
		case 'project':
			return [named(projectOf(task, projects)?.name, 'No project')];
		case 'area':
			return [named(projectOf(task, projects)?.area, 'No area')];
		case 'priority':
			return [{ order: String(task.priority), title: PRIORITY_NAMES[task.priority] ?? 'No priority' }];
		case 'tag': {
			const tags = task.tags.filter((t) => t !== globalFilter);
			return tags.length ? tags.map((t) => named(t, '')) : [named(null, 'No tags')];
		}
		case 'folder': {
			const slash = task.path.lastIndexOf('/');
			return [named(slash < 0 ? '/' : task.path.slice(0, slash), '/')];
		}
	}
}

/** Groups tasks, keeping the query's order inside each group. */
export function groupTasks(
	tasks: TaskItem[],
	groupBy: GroupBy,
	projects: Map<string, Project>,
	today: Day,
	globalFilter: string,
): Section[] {
	if (groupBy === 'none') return tasks.length ? [{ key: 'all', title: '', tasks }] : [];
	const groups = new Map<string, Section>();
	for (const task of tasks) {
		for (const { order, title } of labelsFor(task, groupBy, projects, today, globalFilter)) {
			const section = groups.get(order) ?? { key: order, title, tasks: [] };
			section.tasks.push(task);
			groups.set(order, section);
		}
	}
	return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

export interface ProjectRow {
	project: Project;
	depth: number;
	onHold: boolean;
	/** Active, not ongoing (by status or property), and without a next action. */
	stalled: boolean;
}

export interface AreaGroup {
	area: string | null;
	rows: ProjectRow[];
}

/** Active and on-hold projects, grouped by area and indented under their parent. */
export function projectList(
	projects: Map<string, Project>,
	open: TaskItem[],
	layout: VaultLayout,
): AreaGroup[] {
	const shown = [...projects.values()].filter((p) => isLive(p, layout));
	const withTasks = new Set(open.map((t) => t.path));
	const areas = new Map<string, Project[]>();
	for (const p of shown) areas.set(p.area ?? '', [...(areas.get(p.area ?? '') ?? []), p]);

	const compare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
	const names = [...areas.keys()].sort((a, b) => Number(a === '') - Number(b === '') || compare(a, b));

	return names.map((name) => {
		const members = (areas.get(name) as Project[]).sort((a, b) => compare(a.name, b.name));
		const paths = new Set(members.map((p) => p.path));
		const rows: ProjectRow[] = [];
		const seen = new Set<string>();
		const visit = (p: Project, depth: number) => {
			if (seen.has(p.path)) return;
			seen.add(p.path);
			const onHold = p.status === layout.onHoldStatus;
			rows.push({ project: p, depth, onHold, stalled: !onHold && !isOngoing(p, layout) && !withTasks.has(p.path) });
			for (const child of members.filter((c) => c.parentPath === p.path)) visit(child, depth + 1);
		};
		for (const p of members) if (!p.parentPath || !paths.has(p.parentPath)) visit(p, 0);
		// Projects that are each other's parent still need to appear.
		for (const p of members) visit(p, 0);
		return { area: name || null, rows };
	});
}

export interface ProjectTaskRow {
	task: TaskItem;
	depth: number;
	/** Not available yet: waiting its turn in a sequential project, or its start date is ahead. */
	dimmed: boolean;
}

/** Whether the task cannot be started yet. */
export function startsLater(task: TaskItem, today: Day): boolean {
	return task.start !== null && task.start > today;
}

/** Open tasks in the note in order, then open tasks elsewhere that link to it. */
export function projectView(
	open: TaskItem[],
	project: Project,
	layout: VaultLayout,
	today: Day,
): { own: ProjectTaskRow[]; linked: ProjectTaskRow[] } {
	const stack: number[] = [];
	const own = open
		.filter((t) => t.path === project.path)
		.sort((a, b) => a.line - b.line)
		.map((task, index) => {
			const width = indentWidth(task.raw);
			while (stack.length && (stack[stack.length - 1] as number) >= width) stack.pop();
			const depth = stack.length;
			stack.push(width);
			return { task, depth, dimmed: (project.sequential && index > 0) || startsLater(task, today) };
		});
	const linked = open
		.filter(
			(t) => t.path !== project.path && t.linkedProjects.includes(project.path) && !isExcluded(t.path, layout),
		)
		.sort(byFileOrder)
		.map((task) => ({ task, depth: 0, dimmed: startsLater(task, today) }));
	return { own, linked };
}

export interface TagEntry {
	/** The tag as written on the task, with its `#`. */
	tag: string;
	/** The tag without the parent: `waiting` for `#context/waiting`. */
	name: string;
	count: number;
}

function tagPrefix(parent: string): string {
	return `#${parent.replace(/^#+|\/+$/g, '')}/`.toLowerCase();
}

/** Whether a task has the tag or one nested under it. Tags are not case sensitive. */
function hasTag(task: TaskItem, tag: string): boolean {
	const wanted = tag.toLowerCase();
	return task.tags.some((t) => {
		const lower = t.toLowerCase();
		return lower === wanted || lower.startsWith(`${wanted}/`);
	});
}

/** Open tasks with the tag or a tag nested under it, in file order. Excluded folders are left out. */
export function tasksWithTag(tasks: TaskItem[], tag: string, layout: VaultLayout): TaskItem[] {
	return tasks.filter((t) => !isExcluded(t.path, layout) && hasTag(t, tag)).sort(byFileOrder);
}

/** Tags nested under `parent` on open tasks, for the sidebar. The parent itself is not listed. */
export function nestedTags(tasks: TaskItem[], parent: string, layout: VaultLayout): TagEntry[] {
	const prefix = tagPrefix(parent);
	if (prefix === '#/') return [];
	const found = new Map<string, TagEntry>();
	for (const task of tasks) {
		if (isExcluded(task.path, layout)) continue;
		for (const tag of task.tags) {
			const lower = tag.toLowerCase();
			if (!lower.startsWith(prefix) || lower.length === prefix.length || found.has(lower)) continue;
			found.set(lower, { tag, name: tag.slice(prefix.length), count: 0 });
		}
	}
	const entries = [...found.values()];
	for (const entry of entries) entry.count = tasksWithTag(tasks, entry.tag, layout).length;
	return entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** The tag without its parent, for a title. */
export function tagName(tag: string, parent: string): string {
	const prefix = tagPrefix(parent);
	return prefix !== '#/' && tag.toLowerCase().startsWith(prefix) ? tag.slice(prefix.length) : tag;
}
