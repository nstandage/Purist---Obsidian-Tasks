// PuristApi: every operation the server can ask for, with no UI. Milestone 0
// has only the reads needed to prove the connection.

import type { App } from 'obsidian';
import { ApiError } from '../data/apiTypes';
import { ChangeHistory } from '../data/changeHistory';
import type { WriteQueue } from '../data/writeQueue';
import { ApiPerspectives } from '../state/apiPerspectives';
import { ApiWriter } from '../state/apiWrites';
import { ObsidianVault } from './vaultPort';
import { ProjectAnswers, type ProjectAnswersValue } from '../data/projectAnswers';
import { createProjectOrThrow, ProjectError } from './projectCreator';
import { normalizePath } from 'obsidian';
import { buildSnapshot } from '../state/apiSnapshot';
import type { PuristSettings } from '../data/settings';
import type { TaskStore } from './store';
import { pluginById, TASKS_ID, tasksStatus } from './tasksPlugin';

type Handler = (params: unknown, device: string) => Promise<unknown> | unknown;

function localToday(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class PuristApi {
	/** The last 50 changes made through the API. Separate from the UI's one undo step. */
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
		queue: WriteQueue,
		saveSettings: () => Promise<void>,
	) {
		this.writer = new ApiWriter({
			vault: new ObsidianVault(app),
			queue,
			history: this.history,
			fresh: async () => {
				const snap = await store.readFresh();
				return { tasks: snap.tasks, projects: snap.projects, config: snap.config };
			},
			settle: (paths) => store.settle(paths),
			toggle: () => {
				const status = tasksStatus(app);
				if (!status.ok) throw new ApiError('obsidian_unavailable', status.problem);
				return (line, path) => status.api.executeToggleTaskDoneCommand(line, path);
			},
			settings,
			today: localToday,
			projectCreationProblem: () => this.projectCreationProblem(),
			createProject: (name, answers) => this.createProject(name, answers),
		});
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
			'tasks.add': (p, d) => this.writer.add(p, d),
			'tasks.edit': (p, d) => this.writer.edit(p, d),
			'tasks.move': (p, d) => this.writer.move(p, d),
			'tasks.toProject': (p, d) => this.writer.toProject(p, d),
			'tasks.delete': (p, d) => this.writer.delete(p, d),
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
		}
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
			purist: { version: this.version },
			tasks: { version: plugin?.manifest.version ?? null, ok: tasks.ok, problem: tasks.ok ? null : tasks.problem },
			indexing: this.store.snapshot.indexing,
			today: localToday(),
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
		});
	}
}
