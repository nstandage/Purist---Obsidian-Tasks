// What one Purist tab is looking at and what is selected in it.

import type { ListAction } from '../data/keys';
import { resolveFavorites } from '../data/favorites';
import { click, EMPTY_SELECTION, only, reselect, step, type Selection } from '../data/selection';
import { inboxTasks, nestedTags, projectList, upcomingSections } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import type { Day, Favorite, TaskItem } from '../data/types';
import type { Actions } from '../obsidian/actions';
import type { Snapshot, TaskStore } from '../obsidian/store';
import { buildContent, type Content, type Route, type Row } from './content';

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

export const DEFAULT_SIDEBAR: SidebarLayout = { width: null, hidden: false };

export class ViewState {
	snapshot: Snapshot = $state.raw() as Snapshot;
	settings: PuristSettings = $state.raw() as PuristSettings;
	today: Day = $state(localToday());
	route: Route = $state.raw({ type: 'inbox' });
	/** Sidebar sections the user has folded away. */
	collapsed: string[] = $state.raw([]);
	sidebar: SidebarLayout = $state.raw(DEFAULT_SIDEBAR);
	/** Called when something saved with the tab changed. */
	onLayoutChange: () => void = () => {};
	selection: Selection = $state.raw(EMPTY_SELECTION);
	undoLabel: string | null = $state(null);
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
		}),
	);
	rows: Row[] = $derived(this.content.sections.flatMap((s) => s.rows));

	areas = $derived(projectList(this.snapshot.projects, this.snapshot.tasks, this.settings));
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
	dueCount = $derived(
		upcomingSections(this.snapshot.tasks, this.today, this.settings, false)
			.filter((s) => s.key === 'overdue' || s.key === this.today)
			.reduce((n, s) => n + s.tasks.length, 0),
	);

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
			actions.onUndoChange((label) => (this.undoLabel = label)),
		);
	}

	dispose(): void {
		for (const dispose of this.disposers) dispose();
	}

	checkDate(): void {
		if (localToday() !== this.today) this.today = localToday();
	}

	private keepingSelection(change: () => void): void {
		const before = this.selection.keys.length ? this.rows : [];
		change();
		if (this.selection.keys.length) this.selection = reselect(this.selection, before, this.rows);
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
			case 'move':
				return void this.actions.move(tasks);
			case 'cancel':
				return void this.actions.cancel(tasks);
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
		}
	}
}
