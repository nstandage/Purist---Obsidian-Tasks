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
	/** Projects due in this section (Upcoming only). They are not tasks, so they are listed apart. */
	projects?: Project[];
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

/** Projects that count as due: live, not on hold, with a due date. */
function dueProjects(projects: Iterable<Project>, layout: VaultLayout): Project[] {
	return [...projects].filter((p) => p.due !== null && isLive(p, layout) && !hasStatus(p, layout.onHoldStatus));
}

/**
 * Overdue, Today, Tomorrow, then one section per later day that has tasks or
 * projects due. A project is not a task, so Tasks cannot list it: Purist adds it.
 */
export function upcomingSections(
	tasks: TaskItem[],
	today: Day,
	layout: VaultLayout,
	showOnStartDay: boolean,
	projects: Iterable<Project> = [],
): Section[] {
	const tomorrow = addDays(today, 1);
	const overdue: TaskItem[] = [];
	const overdueProjects: Project[] = [];
	const days = new Map<Day, TaskItem[]>([
		[today, []],
		[tomorrow, []],
	]);
	const dayProjects = new Map<Day, Project[]>();
	for (const task of tasks) {
		if (isExcluded(task.path, layout)) continue;
		let day = task.due;
		if (!day && showOnStartDay) {
			// Shown on that one day only, so a past day never becomes overdue.
			const other = [task.scheduled, task.start].find((d) => d && d >= today);
			if (other) day = other;
		}
		if (!day) continue;
		if (day < today) overdue.push(task);
		else days.set(day, [...(days.get(day) ?? []), task]);
	}
	for (const project of dueProjects(projects, layout)) {
		const due = project.due as Day;
		if (due < today) overdueProjects.push(project);
		else {
			if (!days.has(due)) days.set(due, []);
			dayProjects.set(due, [...(dayProjects.get(due) ?? []), project]);
		}
	}
	const byName = (a: Project, b: Project) => a.name.localeCompare(b.name, undefined, { numeric: true });
	const sections: Section[] = [];
	if (overdue.length || overdueProjects.length) {
		overdue.sort((a, b) => (a.due as string).localeCompare(b.due as string) || byPriority(a, b));
		overdueProjects.sort((a, b) => (a.due as string).localeCompare(b.due as string) || byName(a, b));
		sections.push({ key: 'overdue', title: 'Overdue', tasks: overdue, projects: overdueProjects });
	}
	for (const day of [...days.keys()].sort()) {
		const title = day === today ? 'Today' : day === tomorrow ? 'Tomorrow' : dayTitle(day);
		sections.push({
			key: day,
			title,
			tasks: (days.get(day) as TaskItem[]).sort(byPriority),
			projects: (dayProjects.get(day) ?? []).sort(byName),
		});
	}
	return sections;
}

export interface DueCounts {
	/** Due before today. */
	overdue: number;
	/** Due today. */
	today: number;
}

/**
 * What the sidebar flags on Upcoming: open tasks and projects due before today,
 * and due today. Start and scheduled dates never count, whatever "show on start
 * day" is set to.
 */
export function dueCounts(
	tasks: TaskItem[],
	today: Day,
	layout: VaultLayout,
	projects: Iterable<Project> = [],
): DueCounts {
	const counts: DueCounts = { overdue: 0, today: 0 };
	for (const section of upcomingSections(tasks, today, layout, false, projects)) {
		const size = section.tasks.length + (section.projects?.length ?? 0);
		if (section.key === 'overdue') counts.overdue = size;
		else if (section.key === today) counts.today = size;
	}
	return counts;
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
		hasStatus(project, layout.onHoldStatus) ||
		hasStatus(project, layout.ongoingStatus)
	);
}

/**
 * Status values to offer for a project: the configured ones first, then every
 * other value already used in the vault (such as "someday"), then its own.
 */
export function statusOptions(projects: Iterable<Project>, layout: VaultLayout, current: string): string[] {
	const configured = [layout.activeStatus, layout.onHoldStatus, layout.ongoingStatus].filter((s) => s !== '');
	const others = new Set<string>();
	for (const p of projects) if (p.status !== '') others.add(p.status);
	if (current !== '') others.add(current);
	for (const status of configured) others.delete(status);
	return [...new Set(configured), ...[...others].sort((a, b) => a.localeCompare(b))];
}

/** Whether the project's own start date is still ahead. Its tasks wait for it. */
export function hasNotStarted(project: Project, today: Day): boolean {
	return project.start !== null && project.start > today;
}

/** How pressing a project's due date is: `late` once it has passed, `soon` from today until three days out. */
export type DueUrgency = 'late' | 'soon' | null;

/** A project due within this many days is flagged as due soon. */
const DUE_SOON_DAYS = 3;

export function dueUrgency(due: Day | null, today: Day): DueUrgency {
	if (!due) return null;
	if (due < today) return 'late';
	return due <= addDays(today, DUE_SOON_DAYS) ? 'soon' : null;
}

/** Whether a task's due date has passed, is today, or neither. What the row's bar and date chip show. */
export type DueDayState = 'overdue' | 'today' | null;

export function dueDayState(due: Day | null, today: Day): DueDayState {
	if (!due) return null;
	if (due < today) return 'overdue';
	return due === today ? 'today' : null;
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
		if (hasNotStarted(project, today)) return false;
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
			const tags = [...new Set(task.tags)].filter((t) => t !== globalFilter);
			return tags.length ? tags.map((t) => named(t, '')) : [named(null, 'No tags')];
		}
		case 'folder': {
			const slash = task.path.lastIndexOf('/');
			return [named(slash < 0 ? '/' : task.path.slice(0, slash), '/')];
		}
	}
}

/**
 * Named groups sort by name, with numbers read as numbers; the "none" group
 * (key `1`) is last. The first character is compared on its own, so a name that
 * starts with a digit cannot be read as part of the number before it.
 */
function byGroupKey(a: Section, b: Section): number {
	return (
		a.key.charCodeAt(0) - b.key.charCodeAt(0) ||
		a.key.slice(1).localeCompare(b.key.slice(1), undefined, { numeric: true })
	);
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
	return [...groups.values()].sort(byGroupKey);
}

export interface ProjectRow {
	project: Project;
	depth: number;
	onHold: boolean;
	/** Active, not ongoing (by status or property), and without a next action. */
	stalled: boolean;
	/** The project's due date is close or past, unless it is on hold. */
	urgency: DueUrgency;
	/** Its start date is still ahead. */
	notStarted: boolean;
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
	today: Day,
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
			const onHold = hasStatus(p, layout.onHoldStatus);
			rows.push({
				project: p,
				depth,
				onHold,
				stalled: !onHold && !isOngoing(p, layout) && !withTasks.has(p.path),
				urgency: onHold ? null : dueUrgency(p.due, today),
				notStarted: hasNotStarted(p, today),
			});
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
			return {
				task,
				depth,
				dimmed: (project.sequential && index > 0) || startsLater(task, today) || hasNotStarted(project, today),
			};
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
