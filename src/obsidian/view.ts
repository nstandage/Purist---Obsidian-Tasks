// The Purist tab: mounts the layout and routes keys, menus and navigation.

import { ItemView, Menu, Platform, Scope, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import { displayBinding, LIST_ACTIONS, matchAction, type ListAction } from '../data/keys';
import type { Route } from '../state/content';
import { toggleFavorite, isFavorite } from '../data/favorites';
import type { Favorite } from '../data/types';
import { DEFAULT_SIDEBAR, NO_TOGGLES, ViewState, type ChildToggles, type SidebarLayout } from '../state/viewState.svelte';
import App from '../ui/App.svelte';
import type { Host } from '../ui/dom';
import type PuristPlugin from '../main';
import { PerspectiveModal } from './perspectiveModal';

export const VIEW_TYPE = 'purist-view';

const isApple = () => Platform.isMacOS || Platform.isIosApp;

function finite(value: unknown, min: number): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.round(value)) : null;
}

function readToggles(saved: unknown): ChildToggles {
	const list = (value: unknown) =>
		Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
	const data = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
	return { open: list(data.open), closed: list(data.closed) };
}

function readSidebar(saved: Record<string, unknown>): SidebarLayout {
	return { width: finite(saved.width, 0), hidden: saved.hidden === true };
}

export class PuristView extends ItemView {
	private component: Record<string, unknown> | null = null;
	private state: ViewState | null = null;
	private route: Route = { type: 'inbox' };
	private collapsed: string[] = [];
	private sidebar: SidebarLayout = DEFAULT_SIDEBAR;
	private childToggles: ChildToggles = NO_TOGGLES;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: PuristPlugin,
	) {
		super(leaf);
		// Opening a note must never replace this tab.
		this.navigation = false;
		this.scope = new Scope(this.app.scope);
		this.scope.register(null, null, (event) => this.onKey(event));
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Purist';
	}

	override getIcon(): string {
		return 'circle-check-big';
	}

	override getState(): Record<string, unknown> {
		return {
			route: this.state?.route ?? this.route,
			collapsed: this.state?.collapsed ?? this.collapsed,
			sidebar: this.state?.sidebar ?? this.sidebar,
			children: this.state?.childToggles ?? this.childToggles,
		};
	}

	override async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const saved = state as { route?: Route; collapsed?: unknown; sidebar?: unknown; children?: unknown } | null;
		if (saved?.route?.type) {
			this.route = saved.route;
			if (this.state) this.state.route = saved.route;
		}
		if (Array.isArray(saved?.collapsed)) {
			this.collapsed = saved.collapsed.filter((s): s is string => typeof s === 'string');
			if (this.state) this.state.collapsed = this.collapsed;
		}
		if (saved?.sidebar && typeof saved.sidebar === 'object') {
			this.sidebar = readSidebar(saved.sidebar as Record<string, unknown>);
			if (this.state) this.state.sidebar = this.sidebar;
		}
		if (saved?.children) {
			this.childToggles = readToggles(saved.children);
			if (this.state) this.state.childToggles = this.childToggles;
		}
		await super.setState(state, result);
	}

	override async onOpen(): Promise<void> {
		const plugin = this.plugin;
		const state = new ViewState(plugin.store, plugin.actions, () => plugin.settings);
		state.route = this.route;
		state.collapsed = this.collapsed;
		state.sidebar = this.sidebar;
		state.childToggles = this.childToggles;
		state.onLayoutChange = () => this.app.workspace.requestSaveLayout();
		this.state = state;

		const host: Host = {
			isMobile: Platform.isMobile,
			openLink: (target, from) => void this.app.workspace.openLinkText(target, from, 'tab'),
			processInbox: () => plugin.processInbox(),
			newProject: () => {
				void plugin.actions.newProject().then((file) => {
					if (file) state.go({ type: 'project', path: file.path });
				});
			},
			editPerspective: (id) => {
				new PerspectiveModal(this.app, plugin, id, (saved) => {
					if (saved) state.go({ type: 'perspective', id: saved });
					else if (state.route.type === 'perspective' && state.route.id === id) state.go({ type: 'inbox' });
				}).open();
			},
			taskMenu: (event) => this.taskMenu(event),
			toggleFavorite: (favorite) => this.toggleFavorite(favorite),
			favoriteMenu: (event, favorite) => {
				event.preventDefault();
				const pinned = isFavorite(plugin.settings.favorites, favorite);
				const menu = new Menu();
				menu.addItem((item) =>
					item
						.setTitle(pinned ? 'Remove from favorites' : 'Add to favorites')
						.setIcon(pinned ? 'star-off' : 'star')
						.onClick(() => this.toggleFavorite(favorite)),
				);
				menu.showAtMouseEvent(event);
			},
			toggleShowOnStartDay: () => {
				plugin.settings.showOnStartDay = !plugin.settings.showOnStartDay;
				void plugin.saveSettings();
			},
		};

		this.contentEl.empty();
		this.contentEl.addClass('purist-view');
		this.contentEl.tabIndex = -1;
		this.component = mount(App, { target: this.contentEl, props: { view: state, host } });

		// Clicking a button must not move focus onto it, or Space and Enter would
		// press it again instead of acting on the selected tasks.
		this.registerDomEvent(this.contentEl, 'mousedown', (event) => {
			if (!(event.target as HTMLElement).closest('button')) return;
			event.preventDefault();
			this.focus();
		});
		// Keep keyboard focus inside the view after a click on empty space or a row.
		this.registerDomEvent(this.contentEl, 'click', () => {
			if (!this.contentEl.contains(this.contentEl.doc.activeElement)) this.focus();
		});
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf !== this.leaf) return;
				void plugin.store.reload();
				window.setTimeout(() => this.focus());
			}),
		);
		this.registerInterval(window.setInterval(() => state.checkDate(), 60_000));
	}

	override async onClose(): Promise<void> {
		if (this.component) void unmount(this.component);
		this.component = null;
		this.route = this.state?.route ?? this.route;
		this.collapsed = this.state?.collapsed ?? this.collapsed;
		this.sidebar = this.state?.sidebar ?? this.sidebar;
		this.childToggles = this.state?.childToggles ?? this.childToggles;
		this.state?.dispose();
		this.state = null;
	}

	private toggleFavorite(favorite: Favorite): void {
		this.plugin.settings.favorites = toggleFavorite(this.plugin.settings.favorites, favorite);
		void this.plugin.saveSettings();
	}

	private focus(): void {
		this.contentEl.focus({ preventScroll: true });
	}

	private onKey(event: KeyboardEvent): false | void {
		const state = this.state;
		if (!state || event.isComposing) return;
		const target = event.target as HTMLElement | null;
		// Only while Purist has focus, and never while typing.
		if (target && target !== target.ownerDocument.body && !this.containerEl.contains(target)) return;
		if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
		const action = matchAction(event, this.plugin.settings.keys, LIST_ACTIONS, isApple());
		if (!action) return;
		// A button reached with Tab keeps its own Space and Enter. (Clicked buttons
		// never take focus: see onOpen.)
		if (target?.closest('button') && (event.key === 'Enter' || event.key === ' ')) return;
		event.preventDefault();
		state.perform(action);
		return false;
	}

	/** The touch and right-click equivalent of every task key. */
	private taskMenu(event: MouseEvent): void {
		const state = this.state;
		if (!state) return;
		const tasks = state.selectedTasks();
		if (!tasks.length) return;
		// A native menu can only show plain text, which would drop the dimmed shortcuts.
		const menu = new Menu().setUseNativeMenu(false);
		const keys = this.plugin.settings.keys;
		// The name on the left and its key, dimmed, on the right, so a glance finds either.
		const add = (action: ListAction, icon: string, warning = false) =>
			menu.addItem((item) => {
				const hint = Platform.isMobile ? '' : displayBinding(keys[action], isApple());
				const title = createFragment((f) => {
					const row = f.createSpan({ cls: 'purist-menu-title' });
					row.createSpan({ text: LIST_ACTIONS[action] });
					if (hint) row.createSpan({ cls: 'purist-menu-hint', text: hint });
				});
				item.setTitle(title)
					.setIcon(icon)
					.setWarning(warning)
					.onClick(() => state.perform(action));
			});
		// Groups: do something with it, change it, go to it, get rid of it.
		add('complete', 'check');
		if (tasks.every((t) => t.recurrence)) add('skip', 'skip-forward');
		add('move', 'folder-input');
		if (tasks.length === 1) {
			menu.addSeparator();
			add('edit', 'pencil');
			if (this.plugin.actions.canCreateProjects) {
				menu.addItem((item) =>
					item
						.setTitle('Turn into project')
						.setIcon('folder-plus')
						.onClick(() => void this.plugin.actions.taskToProject(tasks[0]!)),
				);
			}
			menu.addSeparator();
			add('jump', 'arrow-up-right');
			if (state.projectFor(tasks[0]!)) add('jumpProject', 'folder-open');
		}
		menu.addSeparator();
		add('cancel', 'x');
		add('delete', 'trash', true);
		menu.showAtMouseEvent(event);
	}
}
