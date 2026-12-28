// Reads open tasks (through Tasks) and project notes (through the metadata
// cache) into one snapshot, and refreshes it when files change.

import { getLinkpath, TFile, type App, type Component, type EventRef } from 'obsidian';
import { parseDay, type PuristSettings } from '../data/settings';
import { isProjectNote } from '../data/selectors';
import { removeGlobalFilter } from '../data/taskLine';
import { childrenOf } from '../data/children';
import { linkTasks } from '../data/tree';
import { splitDoc } from '../data/lines';
import { linkName, scalar } from '../data/properties';
import { DEFAULT_TASKS_CONFIG, isOpen, type Day, type Project, type TaskItem, type TasksConfig } from '../data/types';
import { ApiError } from '../data/apiTypes';
import { loadTasksConfig, tasksStatus, type TasksApiTask } from './tasksPlugin';

export interface Snapshot {
	/** Why nothing can be shown, if Tasks is missing or too old. */
	problem: string | null;
	/** Tasks is still reading the vault. */
	indexing: boolean;
	/** Every open task Tasks knows about. */
	tasks: TaskItem[];
	projects: Map<string, Project>;
	config: TasksConfig;
}

export type QueryResult = { tasks: TaskItem[]; error: null } | { tasks: []; error: string };

function day(date: TasksApiTask['due']): Day | null {
	const m = date?.moment;
	return m && m.isValid() ? m.format('YYYY-MM-DD') : null;
}

/** How long after the newest file change Tasks is given to re-read it. */
const QUIET_MS = 400;
const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export class TaskStore {
	snapshot: Snapshot = {
		problem: null,
		indexing: true,
		tasks: [],
		projects: new Map(),
		config: DEFAULT_TASKS_CONFIG,
	};
	private listeners = new Set<(snapshot: Snapshot) => void>();
	private timer: number | null = null;
	private cacheState = '';
	private started = false;
	/** Note lines by path, for reading what is nested under a task. Valid while the file's mtime is unchanged. */
	private noteLines = new Map<string, { mtime: number; lines: string[] }>();
	private reading = new Set<string>();

	constructor(
		private readonly app: App,
		private readonly settings: () => PuristSettings,
	) {}

	start(owner: Component): void {
		const workspace = this.app.workspace;
		const onTasks = (data: { state?: unknown }) => {
			this.cacheState = String(data?.state ?? '');
			this.scheduleRefresh();
		};
		// Tasks' own events are not in Obsidian's types.
		const on = workspace.on.bind(workspace) as unknown as (name: string, cb: (data: never) => void) => EventRef;
		owner.registerEvent(on('obsidian-tasks-plugin:cache-update', onTasks as (data: never) => void));
		owner.registerEvent(this.app.metadataCache.on('changed', () => this.scheduleRefresh()));
		owner.registerEvent(this.app.vault.on('rename', () => this.scheduleRefresh()));
		owner.registerEvent(this.app.vault.on('delete', () => this.scheduleRefresh()));
		owner.register(() => {
			if (this.timer !== null) window.clearTimeout(this.timer);
		});
		this.started = true;
		void this.reload();
	}

	/** Re-reads Tasks' settings as well as the tasks. */
	async reload(): Promise<void> {
		const config = await loadTasksConfig(this.app);
		this.snapshot = { ...this.snapshot, config };
		this.app.workspace.trigger('obsidian-tasks-plugin:request-cache-update', (data: { state?: unknown }) => {
			this.cacheState = String(data?.state ?? '');
		});
		this.refresh();
	}

	subscribe(listener: (snapshot: Snapshot) => void): () => void {
		const idle = this.listeners.size === 0;
		this.listeners.add(listener);
		listener(this.snapshot);
		if (idle && this.started) this.refresh();
		return () => this.listeners.delete(listener);
	}

	scheduleRefresh(): void {
		// Nothing on screen: subscribing or reloading will read afresh.
		if (this.listeners.size === 0) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			this.refresh();
		}, 80);
	}

	/** A real note for `queryTasks`, so `query.file` placeholders resolve. */
	private queryPath(): string {
		const inbox = this.settings().inboxFile;
		if (this.app.vault.getAbstractFileByPath(inbox) instanceof TFile) return inbox;
		return this.app.vault.getMarkdownFiles()[0]?.path ?? inbox;
	}

	refresh(): void {
		const status = tasksStatus(this.app);
		const config = this.snapshot.config;
		let next: Snapshot;
		if (!status.ok) {
			next = { problem: status.problem, indexing: false, tasks: [], projects: new Map(), config };
		} else {
			try {
				const path = this.queryPath();
				const projects = this.readProjects();
				const blocked = new Set(
					status.api.queryTasks('not done\nis blocked', path).map((t) => `${t.path}:${t.lineNumber}`),
				);
				const tasks = status.api
					.queryTasks('not done', path)
					.filter((t) => isOpen(t.status.type))
					.map((t) => this.toItem(t, projects, blocked, config));
				const unread = this.attachChildren(tasks, config);
				linkTasks(tasks, projects, unread);
				const indexing = tasks.length === 0 && this.cacheState !== '' && this.cacheState !== 'Warm';
				next = { problem: null, indexing, tasks, projects, config };
			} catch (error) {
				console.error('Purist: could not read tasks', error);
				next = { ...this.snapshot, problem: `Tasks could not be read: ${String(error)}` };
			}
		}
		this.snapshot = next;
		for (const listener of this.listeners) listener(next);
	}

	/**
	 * Fills in each task's subtasks and notes from the note's lines, reading notes it has not seen yet.
	 * Returns the notes whose tasks could not be given their children yet.
	 */
	private attachChildren(tasks: TaskItem[], config: TasksConfig): Set<string> {
		const waiting = new Set<string>();
		const byPath = new Map<string, TaskItem[]>();
		for (const task of tasks) byPath.set(task.path, [...(byPath.get(task.path) ?? []), task]);
		const unread: string[] = [];
		for (const [path, list] of byPath) {
			const file = this.app.vault.getAbstractFileByPath(path);
			const cached = this.noteLines.get(path);
			if (!(file instanceof TFile)) continue;
			if (!cached || cached.mtime !== file.stat.mtime) {
				waiting.add(path);
				if (!this.reading.has(path)) unread.push(path);
				continue;
			}
			const atLine = new Map(list.map((t) => [t.line, t]));
			for (const task of list) {
				// A task that moved since the note was read is left without children rather than given the wrong ones.
				if (cached.lines[task.line] === task.raw) {
					task.children = childrenOf(cached.lines, task.line, (line) => atLine.get(line), config);
				} else waiting.add(path);
			}
		}
		for (const path of this.noteLines.keys()) if (!byPath.has(path)) this.noteLines.delete(path);
		if (unread.length) void this.readNotes(unread);
		return waiting;
	}

	private async readNotes(paths: string[]): Promise<void> {
		for (const path of paths) this.reading.add(path);
		try {
			for (const path of paths) {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) continue;
				const mtime = file.stat.mtime;
				this.noteLines.set(path, { mtime, lines: splitDoc(await this.app.vault.cachedRead(file)).lines });
			}
		} finally {
			for (const path of paths) this.reading.delete(path);
		}
		this.scheduleRefresh();
	}

	private toItem(
		t: TasksApiTask,
		projects: Map<string, Project>,
		blocked: Set<string>,
		config: TasksConfig,
	): TaskItem {
		const key = `${t.path}:${t.lineNumber}`;
		const linkedProjects: string[] = [];
		const file = this.app.vault.getAbstractFileByPath(t.path);
		if (file instanceof TFile) {
			for (const link of this.app.metadataCache.getFileCache(file)?.links ?? []) {
				if (link.position.start.line !== t.lineNumber) continue;
				const target = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(link.link), t.path);
				if (target && projects.has(target.path)) linkedProjects.push(target.path);
			}
		}
		return {
			key,
			path: t.path,
			line: t.lineNumber,
			// Tasks keeps the \r of CRLF files; lines are compared without it.
			raw: t.originalMarkdown.replace(/\r$/, ''),
			text: removeGlobalFilter(t.description, config.globalFilter),
			statusSymbol: t.status.symbol,
			statusType: t.status.type,
			due: day(t.due),
			start: day(t.start),
			scheduled: day(t.scheduled),
			priority: Number(t.priority),
			tags: [...t.tags],
			id: t.id,
			dependsOn: [...t.dependsOn],
			recurrence: t.recurrenceRule ?? '',
			blocked: blocked.has(key),
			linkedProjects,
			children: [],
			parentKey: null,
			effectiveDue: day(t.due),
			effectiveStart: day(t.start),
			dueConflict: false,
		};
	}

	private readProjects(): Map<string, Project> {
		const settings = this.settings();
		const names = settings.properties;
		const projects = new Map<string, Project>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!isProjectNote(file.path, settings)) continue;
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
			const areaRaw = scalar(fm[names.area]);
			const area = linkName(areaRaw);
			const order = fm[names.order];
			const parent = scalar(fm[names.parent]);
			const parentFile = parent
				? this.app.metadataCache.getFirstLinkpathDest(
						getLinkpath(parent.replace(/^\[\[|(\|[^\]]*)?\]\]$/g, '')),
						file.path,
					)
				: null;
			projects.set(file.path, {
				path: file.path,
				name: file.basename,
				status: scalar(fm[names.status]),
				area: area && area !== 'null' ? area : null,
				parentPath: parentFile?.path ?? null,
				sequential: String(fm[names.sequential]) === 'true',
				ongoing: String(fm[names.ongoing]) === 'true',
				start: parseDay(fm[names.start]),
				due: parseDay(fm[names.due]),
				order: names.order && order !== null && order !== '' && Number.isFinite(Number(order)) && typeof order !== 'boolean' && !Array.isArray(order) ? Number(order) : null,
				areaRaw: area && area !== 'null' ? areaRaw : null,
			});
		}
		return projects;
	}

	/** Runs a perspective's query. Query errors come back as text. */
	runQuery(query: string): QueryResult {
		const status = tasksStatus(this.app);
		if (!status.ok) return { tasks: [], error: status.problem };
		try {
			const known = new Map(this.snapshot.tasks.map((t) => [t.key, t]));
			const tasks = status.api
				.queryTasks(query, this.queryPath())
				.map((t) => known.get(`${t.path}:${t.lineNumber}`))
				.filter((t): t is TaskItem => t !== undefined);
			return { tasks, error: null };
		} catch (error) {
			return { tasks: [], error: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * A snapshot that is safe to build an answer from, with or without a Purist tab
	 * open: Tasks' settings are loaded, Tasks has finished indexing (an empty vault
	 * counts as finished, once Tasks says so), recent edits have been picked up, and
	 * the lines nested under tasks have been read. Throws `obsidian_unavailable`
	 * if that doesn't happen within `timeoutMs`.
	 */
	async readFresh(timeoutMs = 10_000): Promise<Snapshot> {
		const end = Date.now() + timeoutMs;
		const late = (what: string) => new ApiError('obsidian_unavailable', `${what} Try again shortly.`);
		const status = tasksStatus(this.app);
		if (!status.ok) throw new ApiError('obsidian_unavailable', status.problem);

		this.snapshot = { ...this.snapshot, config: await loadTasksConfig(this.app) };

		// Ask Tasks for its state, and wait until it says its cache is warm.
		this.cacheState = '';
		for (;;) {
			this.app.workspace.trigger('obsidian-tasks-plugin:request-cache-update', (data: { state?: unknown }) => {
				this.cacheState = String(data?.state ?? '');
			});
			if (this.cacheState === 'Warm') break;
			if (Date.now() > end) throw late('Tasks is still reading the vault.');
			await sleep(50);
		}

		// Let Tasks catch up with an edit made a moment ago.
		let newest = 0;
		for (const file of this.app.vault.getMarkdownFiles()) newest = Math.max(newest, file.stat.mtime);
		const wait = Math.min(newest + QUIET_MS - Date.now(), 2000);
		if (wait > 0) await sleep(wait);

		for (;;) {
			this.refresh();
			const unread = this.unreadPaths();
			if (unread.length === 0 && this.reading.size === 0 && !this.snapshot.problem) break;
			if (this.snapshot.problem) throw new ApiError('obsidian_unavailable', this.snapshot.problem);
			if (Date.now() > end) throw late('The vault is still being read.');
			if (unread.length) await this.readNotes(unread);
			else await sleep(50);
		}
		return this.snapshot;
	}

	/** Notes with open tasks whose lines have not been read (or have changed since). */
	private unreadPaths(): string[] {
		const paths = new Set(this.snapshot.tasks.map((t) => t.path));
		const out: string[] = [];
		for (const path of paths) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) continue;
			const cached = this.noteLines.get(path);
			if (!cached || cached.mtime !== file.stat.mtime) out.push(path);
		}
		return out;
	}

	/** Whether Tasks still holds a task line that is not what the note says now. One query, nothing rebuilt. */
	private tasksAreStale(contents: Map<string, string[]>): boolean {
		const status = tasksStatus(this.app);
		if (!status.ok) return false;
		try {
			return status.api.queryTasks('not done', this.queryPath()).some((t) => {
				const lines = contents.get(t.path);
				return lines !== undefined && lines[t.lineNumber] !== t.originalMarkdown.replace(/\r$/, '');
			});
		} catch {
			return false;
		}
	}

	/**
	 * After a write, waits (briefly) until Tasks has re-read the files, so the
	 * next action does not run against stale line numbers.
	 */
	async settle(paths: string[]): Promise<void> {
		const contents = new Map<string, string[]>();
		for (const path of new Set(paths)) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) contents.set(path, splitDoc(await this.app.vault.read(file)).lines);
		}
		// Check cheaply whether Tasks has caught up, and rebuild everything once it has,
		// rather than rebuilding every 50 ms: on a phone that rebuild is what freezes the list.
		for (let attempt = 0; attempt < 40 && this.tasksAreStale(contents); attempt++) {
			await new Promise((resolve) => window.setTimeout(resolve, 50));
		}
		this.refresh();
	}
}
