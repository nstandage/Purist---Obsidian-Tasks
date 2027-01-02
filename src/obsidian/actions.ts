// Everything a user can do to tasks, shared by the view, Process Inbox and the
// commands. Writes run one at a time and each adds a step to the undo stack.

import { MarkdownView, Notice, TFile, type App } from 'obsidian';
import { moment } from 'obsidian';
import {
	addTask,
	cancelTasks,
	completeTasks,
	deleteBlocks,
	moveTaskIntoProject,
	moveTasks,
	readBlocks,
	replaceTask,
	setProjectProperty,
	skipTasks,
} from '../data/operations';
import { subtasksOf } from '../data/cascade';
import { isLive } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import { yamlText } from '../data/lines';
import { PendingTasks } from '../data/pendingTasks';
import { UndoStack } from '../data/undoStack';
import { WriteQueue } from '../data/writeQueue';
import { openLineOffset, projectNameFrom, retitleLine } from '../data/taskLine';
import { ConflictError, revert, type FileChange } from '../data/transaction';
import type { Project, TaskItem, TaskRef } from '../data/types';
import { pickProject, confirmAction, promptForName } from './modals';
import { createProject } from './projectCreator';
import type { TaskStore } from './store';
import { tasksStatus, type TasksApiV1 } from './tasksPlugin';
import { ObsidianVault } from './vaultPort';

/** The project properties Purist can change. */
export type ProjectField = 'status' | 'sequential' | 'start' | 'due';

export class Actions {
	private readonly vault: ObsidianVault;
	private readonly undoStack = new UndoStack();
	private readonly pending = new PendingTasks();
	private pendingListeners = new Set<(keys: Set<string>) => void>();
	private listeners = new Set<(undoLabel: string | null, steps: number) => void>();
	/** Called when something else took the Purist tab's place. */
	reveal: () => void = () => {};

	constructor(
		private readonly app: App,
		private readonly store: TaskStore,
		private readonly settings: () => PuristSettings,
		/** Shared with the API, so a write from either can never overlap one from the other. */
		private readonly queue: WriteQueue = new WriteQueue(),
	) {
		this.vault = new ObsidianVault(app);
	}

	get canCreateProjects(): boolean {
		return this.settings().newProjectChoice.trim() !== '';
	}

	/** Told the label of the step an undo would take back (null when none) and how many steps there are. */
	onUndoChange(listener: (label: string | null, steps: number) => void): () => void {
		this.listeners.add(listener);
		listener(this.undoStack.top()?.label ?? null, this.undoStack.size);
		return () => this.listeners.delete(listener);
	}

	/** Told which tasks have been tapped (complete or cancel) and are still being written. */
	onPendingChange(listener: (keys: Set<string>) => void): () => void {
		this.pendingListeners.add(listener);
		listener(this.pending.keys());
		return () => this.pendingListeners.delete(listener);
	}

	private announcePending(): void {
		for (const listener of this.pendingListeners) listener(this.pending.keys());
	}

	private announceUndo(): void {
		const label = this.undoStack.top()?.label ?? null;
		for (const listener of this.listeners) listener(label, this.undoStack.size);
	}

	private api(): TasksApiV1 | null {
		const status = tasksStatus(this.app);
		if (status.ok) return status.api;
		new Notice(status.problem);
		return null;
	}

	/**
	 * Runs one write after any already in progress. Returns false if it failed.
	 * The tasks are shown as pending from the moment this is called until the
	 * write has finished and the list has caught up.
	 */
	private write(label: string, work: () => Promise<FileChange[]>, pending: TaskRef[] = []): Promise<boolean> {
		const run = async () => {
			try {
				const changes = await work();
				if (changes.length) {
					this.undoStack.push({ label, changes });
					this.announceUndo();
					await this.store.settle(changes.map((c) => c.path));
				}
				return true;
			} catch (error) {
				new Notice(`Purist: ${error instanceof Error ? error.message : String(error)}`, 8000);
				await this.store.reload();
				return false;
			} finally {
				this.pending.release(pending);
				this.announcePending();
			}
		};
		return this.queue.run(run);
	}

	/** Marks tasks as pending right away, so the row can react before the write starts. */
	private claim(tasks: TaskRef[]): TaskRef[] {
		const fresh = this.pending.claim(tasks);
		if (fresh.length) this.announcePending();
		return fresh;
	}

	private count(label: string, tasks: TaskRef[]): string {
		return tasks.length === 1 ? label : `${label} ${tasks.length} tasks`;
	}

	/**
	 * What closing these tasks takes along: the open tasks under them, as the list knows them.
	 * With a confirmation turned on, asks first (only when there are any). False means stop.
	 */
	private async confirmSubtasks(
		verb: 'Complete' | 'Cancel',
		tasks: TaskRef[],
	): Promise<{ go: boolean; subtasks: TaskRef[] }> {
		const subtasks = subtasksOf(this.store.snapshot.tasks, tasks);
		if (!subtasks.length || !this.settings().confirmSubtasks) return { go: true, subtasks };
		const named = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
		const first = this.store.snapshot.tasks.find((t) => t.path === tasks[0]?.path && t.line === tasks[0]?.line);
		const what = tasks.length === 1 && first ? `“${first.text}”` : named(tasks.length, 'task');
		const question = `${verb} ${what} and ${named(subtasks.length, 'subtask')}?`;
		const go = await confirmAction(
			this.app,
			question,
			verb === 'Complete'
				? 'They are all marked done together. Undo brings them back.'
				: 'They are all cancelled together. Undo brings them back.',
			verb === 'Complete' ? 'Complete' : 'Cancel tasks',
			verb === 'Complete' ? 'Cancel' : 'Go back',
		);
		return { go, subtasks };
	}

	async complete(tasks: TaskRef[]): Promise<boolean> {
		const api = this.api();
		if (!api || !tasks.length) return false;
		// Nothing is awaited before the claim unless a question has to be asked, so a tap shows at once.
		const { go, subtasks } = await this.confirmSubtasks('Complete', tasks);
		if (!go) return false;
		// A second tap on a task already being completed does nothing.
		const fresh = this.claim(tasks);
		if (!fresh.length) return false;
		const under = this.claim(subtasks);
		return this.write(
			this.count('Complete', [...fresh, ...under]),
			() =>
				completeTasks(
					this.vault,
					fresh,
					(line, path) => api.executeToggleTaskDoneCommand(line, path),
					this.store.snapshot.config,
				),
			[...fresh, ...under],
		);
	}

	/** Moves repeating tasks on to their next date, counted from the one they have. */
	async skip(tasks: TaskRef[]): Promise<boolean> {
		const api = this.api();
		if (!api || !tasks.length) return false;
		return this.write(this.count('Skip', tasks), async () => {
			const toggle = (line: string, path: string) => api.executeToggleTaskDoneCommand(line, path);
			return (await skipTasks(this.vault, tasks, toggle, this.store.snapshot.config)).changes;
		});
	}

	async cancel(tasks: TaskRef[]): Promise<boolean> {
		if (!tasks.length) return false;
		const { go, subtasks } = await this.confirmSubtasks('Cancel', tasks);
		if (!go) return false;
		const fresh = this.claim(tasks);
		if (!fresh.length) return false;
		const under = this.claim(subtasks);
		return this.write(
			this.count('Cancel', [...fresh, ...under]),
			() => cancelTasks(this.vault, fresh, this.store.snapshot.config, moment().format('YYYY-MM-DD')),
			[...fresh, ...under],
		);
	}

	/**
	 * Removes the tasks' lines from their notes, children included. Asks first
	 * when that takes more than one line.
	 */
	async delete(tasks: TaskRef[]): Promise<boolean> {
		if (!tasks.length) return false;
		let blocks: Awaited<ReturnType<typeof readBlocks>>;
		try {
			blocks = await readBlocks(this.vault, tasks);
		} catch (error) {
			new Notice(`Purist: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
		const extra = blocks.reduce((sum, b) => sum + b.lines.length - 1, 0);
		if (blocks.length > 1 || extra > 0) {
			const what = blocks.length === 1 ? 'this task' : `these ${blocks.length} tasks`;
			const children = extra > 0 ? ` and the ${extra} indented line${extra === 1 ? '' : 's'} under ${blocks.length === 1 ? 'it' : 'them'}` : '';
			const go = await confirmAction(
				this.app,
				'Delete from the note?',
				`This removes ${what}${children}. Undo brings them back.`,
				'Delete',
			);
			if (!go) return false;
		}
		return this.write(this.count('Delete', tasks), () => deleteBlocks(this.vault, blocks));
	}

	/**
	 * Opens the Tasks modal and writes the result. False if nothing was changed.
	 * (If the modal is dismissed with Esc, Tasks never answers, so nothing here
	 * may be left waiting on it.)
	 */
	async edit(task: TaskRef): Promise<TaskRef | null> {
		const api = this.api();
		if (!api) return null;
		const text = await api.editTaskLineModal(task.raw);
		if (!text) return null;
		const ok = await this.write('Edit', () => replaceTask(this.vault, task, text));
		if (!ok) return null;
		// Where the edited task ended up: the first line that is still open.
		const lines = text.split('\n');
		const offset = openLineOffset(lines, this.store.snapshot.config);
		return { path: task.path, line: task.line + offset, raw: lines[offset] as string };
	}

	/** The title Tasks shows for the task now at `ref`, or null if it is not found. Reloads if the snapshot has not caught up. */
	async titleAt(ref: TaskRef): Promise<string | null> {
		const find = () =>
			this.store.snapshot.tasks.find((t) => t.path === ref.path && t.line === ref.line && t.raw === ref.raw);
		const known = find() ?? (await this.store.reload().then(find));
		return known?.text ?? null;
	}

	/**
	 * Writes a new title into the task's line. Returns where the task is now
	 * (the same ref when the title is unchanged), or null if it could not be written.
	 */
	async retitle(task: TaskRef & { text: string }, title: string): Promise<TaskRef | null> {
		const next = title.replace(/\s+/g, ' ').trim();
		if (!next || next === task.text) return task;
		const raw = retitleLine(task.raw, task.text, next, this.store.snapshot.config);
		if (raw === null) {
			new Notice('Purist: could not find the title in the line. Use Edit details to change it.', 8000);
			return null;
		}
		const ok = await this.write('Rename', () => replaceTask(this.vault, task, raw));
		return ok ? { path: task.path, line: task.line, raw } : null;
	}

	async add(project: Project | null): Promise<boolean> {
		const api = this.api();
		if (!api) return false;
		const text = await api.createTaskLineModal();
		if (!text) return false;
		return this.write('Add task', () => addTask(this.vault, text, project?.path ?? null, this.settings()));
	}

	/** Changes one of a project's properties in its frontmatter. Null or blank clears it. */
	setProjectField(project: Project, field: ProjectField, value: string | boolean | null): Promise<boolean> {
		const key = this.settings().properties[field].trim();
		if (!key) {
			new Notice(`Purist: set the ${field} property name in settings first.`);
			return Promise.resolve(false);
		}
		const yaml = typeof value === 'boolean' ? String(value) : field === 'status' ? yamlText(value ?? '') : value;
		return this.write(`Change ${field}`, () => setProjectProperty(this.vault, project.path, key, yaml));
	}

	moveTo(tasks: TaskRef[], destination: string): Promise<boolean> {
		if (!tasks.length) return Promise.resolve(false);
		if (tasks.every((t) => t.path === destination)) {
			new Notice('Purist: already in that project.');
			return Promise.resolve(false);
		}
		return this.write(this.count('Move', tasks), () =>
			moveTasks(this.vault, tasks, destination, this.settings()),
		);
	}

	pickableProjects(): Project[] {
		const settings = this.settings();
		return [...this.store.snapshot.projects.values()].filter((p) => isLive(p, settings));
	}

	/** Opens the project picker and moves the tasks to the choice. */
	async move(tasks: TaskItem[] | (TaskRef & { text: string })[]): Promise<boolean> {
		if (!tasks.length) return false;
		const choice = await pickProject(
			this.app,
			this.pickableProjects(),
			this.canCreateProjects,
			this.settings().onHoldStatus,
		);
		if (!choice) return false;
		if (choice !== 'new') return this.moveTo(tasks, choice.path);
		// One task becomes the project; several are moved into a new one.
		if (tasks.length === 1) return this.taskToProject(tasks[0] as TaskItem);
		return this.addToNewProject(tasks);
	}

	/**
	 * Prompts for a name, creates an empty project and moves the tasks into it.
	 * `prepare` runs once the project exists (so a cancelled prompt changes
	 * nothing) and may return the tasks' new refs, or null to stop.
	 */
	async addToNewProject(tasks: TaskRef[], prepare?: () => Promise<TaskRef[] | null>): Promise<boolean> {
		if (!tasks.length) return false;
		if (!this.canCreateProjects) {
			new Notice('Purist: set a QuickAdd choice in settings to create projects.');
			return false;
		}
		const file = await this.newProject();
		if (!file) return false;
		const ready = prepare ? await prepare() : tasks;
		return ready ? this.moveTo(ready, file.path) : false;
	}

	/** Prompts for a name and creates an empty project. */
	async newProject(prefill = ''): Promise<TFile | null> {
		const name = await promptForName(this.app, prefill);
		if (!name) return null;
		const safe = projectNameFrom(name);
		if (!safe) return null;
		const file = await createProject(this.app, this.settings(), safe);
		this.reveal();
		if (file) await this.store.reload();
		return file;
	}

	/** Turns a task into a project. The task is untouched unless everything succeeds. */
	async taskToProject(task: TaskRef & { text: string; id?: string }): Promise<boolean> {
		if (!this.canCreateProjects) {
			new Notice('Purist: set a QuickAdd choice in settings to create projects.');
			return false;
		}
		const dependents = task.id
			? this.store.snapshot.tasks.filter((t) => t.dependsOn.includes(task.id as string))
			: [];
		if (dependents.length) {
			const list = dependents.map((t) => `“${t.text}”`).join(', ');
			const go = await confirmAction(
				this.app,
				'Other tasks depend on this one',
				`${list} ${dependents.length === 1 ? 'is' : 'are'} blocked by this task. Turning it into a project removes its line, so that link will point at nothing.`,
				'Continue',
			);
			if (!go) return false;
		}
		const name = await promptForName(this.app, projectNameFrom(task.text));
		if (!name) return false;
		const safe = projectNameFrom(name);
		if (!safe) return false;
		let block: Awaited<ReturnType<typeof readBlocks>>[number];
		try {
			block = (await readBlocks(this.vault, [task]))[0] as typeof block;
		} catch (error) {
			new Notice(`Purist: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
		const file = await createProject(this.app, this.settings(), safe);
		this.reveal();
		if (!file) return false;
		return this.write('Turn into project', () =>
			moveTaskIntoProject(this.vault, block, file.path, this.settings(), this.store.snapshot.config),
		);
	}

	undo(): Promise<boolean> {
		const run = async () => {
			// Read when it is this undo's turn, so several quick undos each take a different step.
			const entry = this.undoStack.top();
			if (!entry) {
				new Notice('Purist: nothing to undo.');
				return false;
			}
			try {
				await revert(this.vault, entry.changes);
				this.undoStack.pop();
				this.announceUndo();
				await this.store.settle(entry.changes.map((c) => c.path));
				new Notice(`Purist: undid “${entry.label}”.`);
				return true;
			} catch (error) {
				if (error instanceof ConflictError) {
					// The note changed since, so this step can never be undone. Forget it so older steps stay reachable.
					this.undoStack.pop();
					this.announceUndo();
					new Notice(
						`Purist: couldn’t undo “${entry.label}” because the note changed since. Nothing was changed.${
							this.undoStack.size ? ' Undo again for the step before.' : ''
						}`,
						8000,
					);
				} else {
					new Notice(`Purist: ${error instanceof Error ? error.message : String(error)}`, 8000);
				}
				return false;
			}
		};
		return this.queue.run(run);
	}

	/** Opens the task's note at its line, reusing a tab that already shows it. */
	async jump(task: TaskRef): Promise<void> {
		await this.openNote(task.path, task.line);
	}

	async openNote(path: string, line?: number): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		const open = this.app.workspace
			.getLeavesOfType('markdown')
			.find((leaf) => leaf.view instanceof MarkdownView && leaf.view.file === file);
		const leaf = open ?? this.app.workspace.getLeaf('tab');
		await leaf.openFile(file, { active: true, ...(line === undefined ? {} : { eState: { line } }) });
		await this.app.workspace.revealLeaf(leaf);
	}
}
