// What one Purist tab is looking at and what is selected in it.

import { Notice } from 'obsidian';
import type { ListAction } from '../data/keys';
import { resolveFavorites } from '../data/favorites';
import { click, EMPTY_SELECTION, only, reselect, step, type Selection } from '../data/selection';
import { dueCounts, inboxTasks, nestedTags, projectList, projectOf } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import type { Day, Favorite, TaskItem } from '../data/types';
import type { Actions } from '../obsidian/actions';
import type { Snapshot, TaskStore } from '../obsidian/store';
import { buildContent, projectOpenKey, type Content, type Route, type Row } from './content';

function localToday(): Day {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** How this tab's sidebar is laid out. Saved with the tab, since it depends on the window. */
export interface SidebarLayout {
	/** Pixels, or null for the default. */
	width: number | null;
	hidden: boolean;
}

/** Tasks whose nested items the person opened or closed, against what the view would do by default. */
export interface ChildToggles {
	open: string[];
	closed: string[];
}

export const NO_TOGGLES: ChildToggles = { open: [], closed: [] };
/** Enough to remember what a person has touched without growing the saved layout forever. */
const MAX_TOGGLES = 300;

export const DEFAULT_SIDEBAR: SidebarLayout = { width: null, hidden: false };

export class ViewState {
	snapshot: Snapshot = $state.raw() as Snapshot;
	settings: PuristSettings = $state.raw() as PuristSettings;
	today: Day = $state(localToday());
	route: Route = $state.raw({ type: 'inbox' });
	/** Sidebar sections the user has folded away. */
	collapsed: string[] = $state.raw([]);
	sidebar: SidebarLayout = $state.raw(DEFAULT_SIDEBAR);
	childToggles: ChildToggles = $state.raw(NO_TOGGLES);
	/** Called when something saved with the tab changed. */
	onLayoutChange: () => void = () => {};
	selection: Selection = $state.raw(EMPTY_SELECTION);
	undoLabel: string | null = $state(null);
	/** How many steps ⌘Z can take back. */
	undoSteps = $state(0);
	/** Tasks that were just completed or cancelled and are still being written. */
	completing: ReadonlySet<string> = $state.raw(new Set<string>());
	/** Narrow layout only: the content view is on top of the sidebar. */
	showingContent = $state(false);

	content: Content = $derived.by(() =>
		buildContent({
			route: this.route,
			tasks: this.snapshot.tasks,
			projects: this.snapshot.projects,
			config: this.snapshot.config,
			settings: this.settings,
			today: this.today,
			runQuery: (query) => this.store.runQuery(query),
			isNestedOpen: (task, byDefault) => this.isNestedOpen(task, byDefault),
		}),
	);
	/** Every listed row in order: a section's project lists come before its tasks. */
	rows: Row[] = $derived(this.content.sections.flatMap((s) => [...(s.projects ?? []).flatMap((p) => p.rows), ...s.rows]));

	areas = $derived(projectList(this.snapshot.projects, this.snapshot.tasks, this.settings, this.today));
	tags = $derived(nestedTags(this.snapshot.tasks, this.settings.tagsParent, this.settings));
	favorites = $derived(
		resolveFavorites(this.settings.favorites, {
			projects: this.snapshot.projects,
			perspectives: this.settings.perspectives,
			tasks: this.snapshot.tasks,
			tagsParent: this.settings.tagsParent,
			layout: this.settings,
		}),
	);
	/** What the current view could be pinned as, if it can be. */
	currentFavorite: Favorite | null = $derived.by(() => {
		const route = this.route;
		if (route.type === 'tag') return route;
		if (route.type === 'project') return this.content.project ? route : null;
		if (route.type === 'perspective') return this.content.perspective ? route : null;
		return null;
	});
	inboxCount = $derived(inboxTasks(this.snapshot.tasks, this.settings).length);
	due = $derived(dueCounts(this.snapshot.tasks, this.today, this.settings, this.snapshot.projects.values()));

	private readonly disposers: (() => void)[] = [];

	constructor(
		private readonly store: TaskStore,
		readonly actions: Actions,
		settings: () => PuristSettings,
		private readonly readSettings = settings,
	) {
		this.settings = { ...readSettings() };
		this.snapshot = store.snapshot;
		this.disposers.push(
			store.subscribe((snapshot) => {
				this.keepingSelection(() => {
					this.snapshot = snapshot;
					this.settings = { ...this.readSettings() };
					this.today = localToday();
				});
			}),
			actions.onPendingChange((keys) => (this.completing = keys)),
			actions.onUndoChange((label, steps) => {
				this.undoLabel = label;
				this.undoSteps = steps;
			}),
		);
	}

	dispose(): void {
		for (const dispose of this.disposers) dispose();
	}

	private lastCheck = 0;

	/**
	 * On a phone, a checkbox tap that follows another within a third of a second is
	 * ignored: the first tap's task has left and the next one has slid under the finger.
	 * Records this tap when it is let through.
	 */
	tooSoonAfterCheck(now: number = Date.now()): boolean {
		if (now - this.lastCheck < 300) return true;
		this.lastCheck = now;
		return false;
	}

	checkDate(): void {
		if (localToday() !== this.today) this.today = localToday();
	}

	private keepingSelection(change: () => void): void {
		const before = this.selection.keys.length ? this.rows : [];
		change();
		if (this.selection.keys.length) this.selection = reselect(this.selection, before, this.rows);
	}

	/** A task is identified by its note and its line's text, so the choice survives the line moving. */
	private childKey(task: TaskItem): string {
		return `${task.path}|${task.raw}`;
	}

	/** Whether the thing remembered under `key` is open, given what a view does by default. */
	isOpen(key: string, byDefault: boolean): boolean {
		if (this.childToggles.open.includes(key)) return true;
		if (this.childToggles.closed.includes(key)) return false;
		return byDefault;
	}

	isNestedOpen(task: TaskItem, byDefault: boolean): boolean {
		return this.isOpen(this.childKey(task), byDefault);
	}

	/** Opens or closes `key`. Only a choice that differs from the default is remembered. */
	toggleKey(key: string, byDefault = false): void {
		const open = !this.isOpen(key, byDefault);
		const without = (list: string[]) => list.filter((k) => k !== key);
		const add = (list: string[]) => [...without(list), key].slice(-MAX_TOGGLES);
		const differs = open !== byDefault;
		this.childToggles = {
			open: open && differs ? add(this.childToggles.open) : without(this.childToggles.open),
			closed: !open && differs ? add(this.childToggles.closed) : without(this.childToggles.closed),
		};
		this.onLayoutChange();
	}

	toggleNested(row: Row): void {
		this.toggleKey(this.childKey(row.task));
	}

	toggleProject(path: string): void {
		this.toggleKey(projectOpenKey(path));
	}

	toggleSection(id: string): void {
		this.collapsed = this.collapsed.includes(id) ? this.collapsed.filter((s) => s !== id) : [...this.collapsed, id];
		this.onLayoutChange();
	}

	/** Pass `save: false` while dragging and call `saveLayout` when the drag ends. */
	setSidebar(change: Partial<SidebarLayout>, save = true): void {
		this.sidebar = { ...this.sidebar, ...change };
		if (save) this.onLayoutChange();
	}

	saveLayout(): void {
		this.onLayoutChange();
	}

	go(route: Route): void {
		this.route = route;
		this.selection = EMPTY_SELECTION;
		this.showingContent = true;
	}

	back(): void {
		this.showingContent = false;
	}

	/** The selected tasks, in list order, each once. */
	selectedTasks(): TaskItem[] {
		const keys = new Set(this.selection.keys);
		const tasks = new Map<string, TaskItem>();
		for (const r of this.rows) if (keys.has(r.key)) tasks.set(r.task.key, r.task);
		return [...tasks.values()];
	}

	click(key: string, toggle: boolean, extend: boolean): void {
		this.selection = click(
			this.selection,
			this.rows.map((r) => r.key),
			key,
			toggle,
			extend,
		);
	}

	select(key: string): void {
		this.selection = only(key);
	}

	private step(delta: 1 | -1, extend: boolean): void {
		this.selection = step(
			this.selection,
			this.rows.map((r) => r.key),
			delta,
			extend,
		);
	}

	/** The project a task belongs to, or undefined when it has none. */
	projectFor(task: TaskItem) {
		return projectOf(task, this.snapshot.projects);
	}

	/** Opens the task's project in Purist. */
	jumpToProject(task: TaskItem): void {
		const project = this.projectFor(task);
		if (project) this.go({ type: 'project', path: project.path });
		else new Notice('Purist: this task is not in a project.');
	}

	perform(action: ListAction): void {
		const tasks = this.selectedTasks();
		const first = tasks[0];
		switch (action) {
			case 'up':
				return this.step(-1, false);
			case 'down':
				return this.step(1, false);
			case 'extendUp':
				return this.step(-1, true);
			case 'extendDown':
				return this.step(1, true);
			case 'complete':
				return void this.actions.complete(tasks);
			case 'skip':
				return void this.actions.skip(tasks);
			case 'move':
				return void this.actions.move(tasks);
			case 'cancel':
				return void this.actions.cancel(tasks);
			case 'delete':
				return void this.actions.delete(tasks);
			case 'edit':
				if (tasks.length === 1 && first) void this.actions.edit(first);
				return;
			case 'undo':
				return void this.actions.undo();
			case 'add':
				return void this.actions.add(this.content.project);
			case 'jump':
				if (first) void this.actions.jump(first);
				return;
			case 'jumpProject':
				if (first) this.jumpToProject(first);
				return;
		}
	}
}
