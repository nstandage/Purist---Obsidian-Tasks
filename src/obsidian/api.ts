// PuristApi: every operation a connected app can ask for, with no UI.

import { Platform, type App, type ViewState, type WorkspaceLeaf } from 'obsidian';
import { ApiError } from '../data/apiTypes';
import { ChangeHistory } from '../data/changeHistory';
import type { WriteQueue } from '../data/writeQueue';
import { ApiPerspectives } from '../state/apiPerspectives';
import { ApiProjects } from '../state/apiProjects';
import { ApiWriter } from '../state/apiWrites';
import { ObsidianVault } from './vaultPort';
import { ProjectAnswers, type ProjectAnswersValue } from '../data/projectAnswers';
import { createProjectOrThrow, ProjectError } from './projectCreator';
import { normalizePath } from 'obsidian';
import { cleanFavorites, replaceFavorites, resolveFavorites } from '../data/favorites';
import { buildSnapshot, settingsJson } from '../state/apiSnapshot';
import type { PuristSettings } from '../data/settings';
import type { TaskStore } from './store';
import { pluginById, TASKS_ID, tasksStatus } from './tasksPlugin';

type Handler = (params: unknown, device: string) => Promise<unknown> | unknown;

/** Every tag in the vault, with its `#`. Not in Obsidian's types. */
function allTags(app: App): string[] {
	const cache = app.metadataCache as unknown as { getTags?: () => Record<string, number> };
	return Object.keys(cache.getTags?.() ?? {});
}

declare const require: (name: string) => unknown;

function focusObsidian(): void {
	const electron = require('electron') as { remote?: { app: { focus(o: { steal: boolean }): void }; getCurrentWindow(): { isMinimized(): boolean; restore(): void; show(): void } } };
	const window = electron.remote?.getCurrentWindow();
	if (window?.isMinimized()) window.restore();
	window?.show();
	electron.remote?.app.focus({ steal: true });
}

/**
 * A QuickAdd choice can be set to open the note it makes. Someone may be reading or writing in Obsidian
 * while an app creates a project, so a tab that now shows the new note goes back to what it showed, or
 * closes if it is new. Every other tab is left alone: the person may have used it meanwhile.
 */
function rememberView(app: App, path: string): () => Promise<void> {
	const all = () => {
		const leaves: WorkspaceLeaf[] = [];
		app.workspace.iterateAllLeaves((leaf) => void leaves.push(leaf));
		return leaves;
	};
	const active = app.workspace.getMostRecentLeaf();
	const before = new Map<WorkspaceLeaf, { state: ViewState; place: unknown }>();
	// Kept up to date, so a tab opened meanwhile and then taken over by the new note goes back too.
	const note = () => {
		for (const leaf of all()) {
			const state = leaf.getViewState();
			if (state.state?.file !== path) before.set(leaf, { state, place: leaf.getEphemeralState() as unknown });
		}
	};
	note();
	const events = [app.workspace.on('layout-change', note), app.workspace.on('active-leaf-change', note), app.workspace.on('file-open', note)];
	return async () => {
		for (const event of events) app.workspace.offref(event);
		const showing = all().filter((leaf) => leaf.getViewState().state?.file === path);
		const inFront = showing.includes(app.workspace.getMostRecentLeaf() as WorkspaceLeaf);
		for (const leaf of showing) {
			const old = before.get(leaf);
			if (old) await leaf.setViewState(old.state, old.place);
			else leaf.detach();
		}
		if (inFront && active && all().includes(active)) app.workspace.setActiveLeaf(active, { focus: false });
	};
}

function localToday(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class PuristApi {
	/** The last 200 changes made through the API. Separate from the UI's undo steps. */
	readonly history = new ChangeHistory();
	/** Answers the project template asks for, only while a project is being made. */
	private readonly answers = new ProjectAnswers();
	private readonly writer: ApiWriter;
	private readonly perspectives: ApiPerspectives;
	private readonly handlers: Record<string, Handler>;

	constructor(
		private readonly app: App,
		private readonly store: TaskStore,
		private readonly settings: () => PuristSettings,
		private readonly version: string,
		private readonly queue: WriteQueue,
		private readonly saveSettings: () => Promise<void>,
		private readonly openNote: (path: string, line?: number) => Promise<void>,
	) {
		const vault = new ObsidianVault(app);
		const shared = {
			vault,
			queue,
			history: this.history,
			fresh: async () => {
				const snap = await store.readFresh();
				return { tasks: snap.tasks, projects: snap.projects, config: snap.config };
			},
			settle: (paths: string[]) => store.settle(paths),
			settings,
			projectCreationProblem: () => this.projectCreationProblem(),
			createProject: (name: string, answers: ProjectAnswersValue) => this.createProject(name, answers),
		};
		const projects = new ApiProjects({
			...shared,
			rename: (from, to) => vault.renameWithLinks(from, to),
			trash: (path) => vault.trashNote(path),
			existing: (path) => vault.existing(path),
			linkText: (path, from) => vault.linkText(path, from),
		});
		this.writer = new ApiWriter({
			...shared,
			indent: () => vault.indent(),
			toggle: () => {
				const status = tasksStatus(app);
				if (!status.ok) throw new ApiError('obsidian_unavailable', status.problem);
				return (line, path) => status.api.executeToggleTaskDoneCommand(line, path);
			},
			today: localToday,
		}, projects);
		this.perspectives = new ApiPerspectives({
			settings,
			save: saveSettings,
			queue,
			ready: async () => void (await store.readFresh()),
			runQuery: (query) => store.runQuery(query),
		});
		this.handlers = {
			status: () => this.status(),
			snapshot: () => this.snapshot(),
			'changes.list': () => this.writer.changes(),
			'tasks.complete': (p, d) => this.writer.complete(p, d),
			'tasks.cancel': (p, d) => this.writer.cancel(p, d),
			'tasks.skip': (p, d) => this.writer.skip(p, d),
			'tasks.add': (p, d) => this.writer.add(p, d),
			'tasks.edit': (p, d) => this.writer.edit(p, d),
			'tasks.move': (p, d) => this.writer.move(p, d),
			'tasks.toProject': (p, d) => this.writer.toProject(p, d),
			'tasks.delete': (p, d) => this.writer.delete(p, d),
			'tasks.uncomplete': (p, d) => this.writer.uncomplete(p, d),
			'tasks.uncancel': (p, d) => this.writer.uncancel(p, d),
			'lists.headings': (p) => this.writer.headings(p),
			'lists.append': (p, d) => this.writer.append(p, d),
			'projects.create': (p, d) => projects.create(p, d),
			'projects.update': (p, d) => projects.update(p, d),
			'projects.rename': (p, d) => projects.rename(p, d),
			'favorites.set': (p) => this.setFavorites(p),
			'settings.update': (p) => this.updateSettings(p),
			'ui.open': (p) => this.open(p),
			'changes.undo': (p) => this.writer.undo(p),
			'perspectives.preview': (p) => this.perspectives.preview(p),
			'perspectives.create': (p) => this.perspectives.create(p),
			'perspectives.update': (p) => this.perspectives.update(p),
			'perspectives.delete': (p) => this.perspectives.delete(p),
		};
	}

	/**
	 * Called by the project template, before it asks its questions. Returns the answers once, or null,
	 * in which case the template asks as usual. Only ever set while the API is creating a project.
	 */
	takeProjectAnswers(path: string): ProjectAnswersValue | null {
		return typeof path === 'string' ? this.answers.take(path) : null;
	}

	/** Why a project can't be created by the API, or null. */
	private projectCreationProblem(): string | null {
		const settings = this.settings();
		if (!settings.newProjectChoice.trim()) return 'No QuickAdd choice is set in Purist’s settings, so projects can’t be created.';
		if (!settings.projectTemplateAcceptsAnswers) {
			return 'Turn on “Project template accepts answers from the API” in Purist’s settings, after changing your project template to ask Purist for its answers. Nothing was changed.';
		}
		if (!pluginById(this.app, 'quickadd')) return 'QuickAdd is needed to create projects. Install and enable it.';
		return null;
	}

	/** Creates the note with the template answered from `answers`. Gives up after 30 seconds. */
	private async createProject(name: string, answers: ProjectAnswersValue): Promise<string> {
		const settings = this.settings();
		const folder = settings.projectsFolder.replace(/^\/+|\/+$/g, '');
		const expected = normalizePath(`${folder}/${name}.md`);
		this.answers.put(expected, answers);
		const putBack = rememberView(this.app, expected);
		try {
			return (await createProjectOrThrow(this.app, settings, name, { timeoutMs: 30_000 })).path;
		} catch (error) {
			if (!(error instanceof ProjectError)) throw error;
			// A note that was made is left in place and named.
			const note = error.note ?? (this.app.vault.getAbstractFileByPath(expected) ? expected : null);
			const stillWaiting = this.answers.has(expected);
			const message = stillWaiting
				? 'The project template did not ask Purist for its answers in time, so nothing was moved. Check that the template has been changed as described in the README.'
				: error.message.replace(/^Purist: /, '');
			const code = error.kind === 'not_ready' ? 'project_creation_not_ready' : error.kind === 'exists' ? 'project_exists' : 'project_setup_failed';
			throw new ApiError(code, note && code === 'project_setup_failed' ? `${message} The note “${note}” was created and left in place.` : message, note ? { note } : null);
		} finally {
			this.answers.clear(expected);
			await putBack().catch((error) => console.error('Purist: could not go back to the note that was open', error));
		}
	}

	/** Replaces the sidebar's favorites, in order. Kept in settings, so undo does not cover it. */
	private setFavorites(params: unknown): Promise<unknown> {
		const list = (params as { favorites?: unknown } | null)?.favorites;
		const favorites = cleanFavorites(list);
		if (!Array.isArray(list) || favorites.length !== list.length) throw new ApiError('bad_request', 'favorites must be a list of different projects, tags and perspectives.');
		return this.queue.run(async () => {
			const settings = this.settings();
			const { tasks, projects } = await this.store.readFresh();
			const shown = resolveFavorites(settings.favorites, { projects, perspectives: settings.perspectives, tasks, tagsParent: settings.tagsParent, layout: settings });
			settings.favorites = replaceFavorites(settings.favorites, shown.map((e) => e.favorite), favorites);
			await this.saveSettings();
			return { changeId: null, label: 'Change favorites', task: null, message: null };
		});
	}

	/** The one setting with a switch in Purist's own view. Undo does not cover it. */
	private updateSettings(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		if (typeof p.showOnStartDay !== 'boolean' || Object.keys(p).length !== 1) throw new ApiError('bad_request', 'showOnStartDay must be true or false. No other setting can be changed.');
		const on = p.showOnStartDay;
		return this.queue.run(async () => {
			this.settings().showOnStartDay = on;
			await this.saveSettings();
			return { changeId: null, label: 'Change settings', task: null, message: null };
		});
	}

	/** Shows a note in Obsidian, at a line if one is given, and brings Obsidian to the front. */
	private async open(params: unknown): Promise<unknown> {
		const { path, line } = (params ?? {}) as { path?: unknown; line?: unknown };
		if (typeof path !== 'string' || (line !== undefined && line !== null && !Number.isInteger(line))) throw new ApiError('bad_request', 'path is required.');
		if (!this.app.vault.getAbstractFileByPath(path)) throw new ApiError('not_found', 'That note no longer exists.');
		await this.openNote(path, typeof line === 'number' ? line : undefined);
		if (Platform.isDesktopApp) focusObsidian();
		return { opened: path };
	}

	/** Whether this version of Purist has the method. */
	has(method: string): boolean {
		return method in this.handlers;
	}

	async call(method: string, params: unknown, device = ''): Promise<unknown> {
		const handler = this.handlers[method];
		if (!handler) throw new ApiError('internal', `The method ${method} is not available in this version of Purist.`);
		return handler(params, device);
	}

	status(): unknown {
		const tasks = tasksStatus(this.app);
		const plugin = pluginById(this.app, TASKS_ID);
		return {
			purist: { version: this.version, methods: Object.keys(this.handlers) },
			tasks: { version: plugin?.manifest.version ?? null, ok: tasks.ok, problem: tasks.ok ? null : tasks.problem },
			indexing: this.store.snapshot.indexing,
			today: localToday(),
			settings: settingsJson(this.settings()),
		};
	}

	/** Everything the apps show, from one fresh read. */
	async snapshot(): Promise<unknown> {
		const snap = await this.store.readFresh();
		return buildSnapshot({
			tasks: snap.tasks,
			projects: snap.projects,
			config: snap.config,
			settings: this.settings(),
			today: localToday(),
			runQuery: (query) => this.store.runQuery(query),
			allTags: allTags(this.app),
			projectCreationProblem: this.projectCreationProblem(),
		});
	}
}
