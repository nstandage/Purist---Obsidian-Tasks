// The API's task writes: find the task again, change it through `runTransaction`,
// remember the change for undo. No UI and no Obsidian here, so it can be tested
// with a fake vault.

import { ChangeHistory } from '../data/changeHistory';
import { ApiError } from '../data/apiTypes';
import { locate, type ApiRef } from '../data/locate';
import { splitDoc } from '../data/lines';
import {
	cancelTasks,
	completeTasks,
	deleteBlocks,
	addTask,
	moveTasks,
	moveTaskIntoProject,
	readBlocks,
	replaceTask,
	type Toggle,
} from '../data/operations';
import { isLive } from '../data/selectors';
import { projectNameFrom } from '../data/taskLine';
import type { PuristSettings } from '../data/settings';
import { FieldError, firstMismatch, planAdd, planEdit, type Expected, type Fields } from '../data/taskFields';
import { ConflictError, revert, type FileChange, type VaultPort } from '../data/transaction';
import type { Day, Project, TaskItem, TaskRef, TasksConfig } from '../data/types';
import type { WriteQueue } from '../data/writeQueue';
import { copyCounts, taskJson } from './apiSnapshot';

export interface FreshData {
	tasks: TaskItem[];
	projects: Map<string, Project>;
	config: TasksConfig;
}

export interface WriteDeps {
	vault: VaultPort;
	queue: WriteQueue;
	history: ChangeHistory;
	/** A fresh read of Tasks (`TaskStore.readFresh`). */
	fresh: () => Promise<FreshData>;
	/** Waits until Tasks has re-read the files. */
	settle: (paths: string[]) => Promise<void>;
	/** Throws `obsidian_unavailable` if Tasks is missing. */
	toggle: () => Toggle;
	settings: () => PuristSettings;
	today: () => Day;
	/** Why a project can't be created right now, or null if it can. */
	projectCreationProblem?: () => string | null;
	/** Creates the project note and returns its path. Throws an ApiError, naming the note if it was made. */
	createProject?: (name: string, answers: { status: string; area: string }) => Promise<string>;
}

export interface WriteResult {
	/** Null when nothing was changed or the change can't be undone (an undo). */
	changeId: string | null;
	label: string;
	/** The task as it is now, in snapshot form, or null if it is no longer open. */
	task: Record<string, unknown> | null;
	message: string | null;
	/** `tasks.toProject` only: the new note. */
	projectPath?: string;
}

export function parseRef(value: unknown): ApiRef {
	const r = value as Partial<ApiRef> | null;
	const bad = () => new ApiError('bad_request', 'The task ref is not valid.');
	if (!r || typeof r !== 'object') throw bad();
	const { path, line, raw, fileCopies, vaultCopies } = r;
	if (typeof path !== 'string' || !path || typeof raw !== 'string' || !raw) throw bad();
	if (![line, fileCopies, vaultCopies].every((n) => Number.isInteger(n))) throw bad();
	if ((line as number) < 0 || (fileCopies as number) < 1 || (vaultCopies as number) < 1) throw bad();
	return { path, line: line as number, raw, fileCopies: fileCopies as number, vaultCopies: vaultCopies as number };
}

/** Turns failures from the data layer into errors with a code. */
function asApiError(error: unknown): ApiError {
	if (error instanceof ApiError) return error;
	if (error instanceof FieldError) return new ApiError('invalid_task', error.message, { field: error.field });
	if (error instanceof ConflictError) {
		return new ApiError('conflict', 'This task changed while it was being written. Nothing was changed.', {
			reason: 'not_found',
			candidates: [],
		});
	}
	const message = error instanceof Error ? error.message : String(error);
	if (/could not complete this task/i.test(message)) return new ApiError('invalid_task', message);
	console.error('Purist API write failed', error);
	return new ApiError('internal', `The change failed: ${message}`);
}

/**
 * When Tasks never shows the new line (it can stop re-reading a note that has a rule it can't
 * parse), the field most likely at fault: a recurrence rule if one was asked for, then a date.
 */
function unseenField(expected: Expected): string {
	if (typeof expected.recurrence === 'string') return 'recurrence';
	for (const f of ['due', 'start', 'scheduled'] as const) if (typeof expected[f] === 'string') return f;
	return 'text';
}

export class ApiWriter {
	constructor(private readonly d: WriteDeps) {}

	changes(): unknown {
		return { changes: this.d.history.list() };
	}

	complete(params: unknown, device: string): Promise<WriteResult> {
		return this.taskWrite(params, device, 'Complete', (ref, fresh) =>
			completeTasks(this.d.vault, [ref], this.d.toggle(), fresh.config),
		);
	}

	cancel(params: unknown, device: string): Promise<WriteResult> {
		return this.taskWrite(params, device, 'Cancel', (ref, fresh) =>
			cancelTasks(this.d.vault, [ref], fresh.config, this.d.today()),
		);
	}

	move(params: unknown, device: string): Promise<WriteResult> {
		const to = (params as { projectPath?: unknown } | null)?.projectPath;
		if (typeof to !== 'string' || !to) throw new ApiError('bad_request', 'projectPath is required.');
		return this.taskWrite(
			params,
			device,
			'Move',
			async (ref, fresh) => {
				const project = fresh.projects.get(to);
				if (!project || !isLive(project, this.d.settings())) {
					throw new ApiError('not_found', 'That project does not exist or is not active.');
				}
				if (ref.path === to) return [];
				return moveTasks(this.d.vault, [ref], to, this.d.settings());
			},
			'This task is already in that project.',
		);
	}

	delete(params: unknown, device: string): Promise<WriteResult> {
		const include = (params as { includeChildren?: unknown } | null)?.includeChildren === true;
		return this.taskWrite(params, device, 'Delete', async (ref) => {
			const [block] = await readBlocks(this.d.vault, [ref]);
			const extra = (block?.lines.length ?? 1) - 1;
			if (extra > 0 && !include) {
				throw new ApiError(
					'has_children',
					`This task has ${extra} indented line${extra === 1 ? '' : 's'} under it. Nothing was deleted. Send includeChildren to delete them too.`,
					{ count: extra },
				);
			}
			return deleteBlocks(this.d.vault, block ? [block] : []);
		});
	}

	add(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { projectPath?: unknown; fields?: unknown };
		if (p.projectPath !== null && p.projectPath !== undefined && typeof p.projectPath !== 'string') {
			throw new ApiError('bad_request', 'projectPath must be text or null.');
		}
		if (!p.fields || typeof p.fields !== 'object') throw new ApiError('bad_request', 'fields is required.');
		const destination = (p.projectPath as string | null | undefined) ?? null;
		const fields = p.fields as Fields;
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const settings = this.d.settings();
			if (destination !== null) {
				const project = fresh.projects.get(destination);
				if (!project || !isLive(project, settings)) throw new ApiError('not_found', 'That project does not exist or is not active.');
			}
			let plan;
			try {
				plan = planAdd(fields, fresh.config, this.d.today());
			} catch (error) {
				throw asApiError(error);
			}
			let changes: FileChange[];
			try {
				changes = await addTask(this.d.vault, plan.line, destination, settings);
			} catch (error) {
				throw asApiError(error);
			}
			return this.finishFieldWrite('Add task', device, changes, plan.line, plan.expected, destination ?? settings.inboxFile, -1);
		});
	}

	edit(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { changes?: unknown };
		if (!p.changes || typeof p.changes !== 'object') throw new ApiError('bad_request', 'changes is required.');
		const requested = p.changes as Fields;
		return this.taskWrite(
			params,
			device,
			'Edit',
			() => Promise.resolve([]), // replaced below: the edit needs the task's current text
			'Nothing needed to change.',
			async (ref, fresh) => {
				const item = fresh.tasks.find((t) => t.path === ref.path && t.line === ref.line && t.raw === ref.raw);
				if (!item) throw new ApiError('conflict', 'This task changed since your list was loaded. Nothing was changed.', { reason: 'not_found', candidates: [] });
				let plan;
				try {
					plan = planEdit(item.raw, item.text, requested, fresh.config);
				} catch (error) {
					throw asApiError(error);
				}
				if (plan.line === item.raw) return null;
				let changes: FileChange[];
				try {
					changes = await replaceTask(this.d.vault, ref, plan.line);
				} catch (error) {
					throw asApiError(error);
				}
				return { changes, line: plan.line, expected: plan.expected, at: ref.line };
			},
		);
	}

	/** Turns a task into a project. The task is untouched unless everything succeeds. */
	toProject(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { name?: unknown; status?: unknown; area?: unknown; allowDependents?: unknown };
		const ref = parseRef((params as { ref?: unknown } | null)?.ref);
		if (typeof p.name !== 'string' || !projectNameFrom(p.name)) throw new ApiError('bad_request', 'A project needs a name.');
		for (const f of ['status', 'area'] as const) {
			if (p[f] !== undefined && typeof p[f] !== 'string') throw new ApiError('bad_request', `${f} must be text.`);
		}
		const name = projectNameFrom(p.name);
		return this.d.queue.run(async () => {
			const create = this.d.createProject;
			if (!create) throw new ApiError('project_creation_not_ready', 'Creating projects is not available.');
			const problem = this.d.projectCreationProblem?.() ?? null;
			if (problem) throw new ApiError('project_creation_not_ready', problem);
			const fresh = await this.d.fresh();
			const found = await this.find(ref, fresh);
			const item = fresh.tasks.find((t) => t.path === found.path && t.line === found.line && t.raw === found.raw);
			// Tasks that wait for this one would point at nothing once its line is gone.
			const dependents = item?.id ? fresh.tasks.filter((t) => t.dependsOn.includes(item.id)) : [];
			if (dependents.length && p.allowDependents !== true) {
				throw new ApiError(
					'has_dependents',
					`${dependents.length} other task${dependents.length === 1 ? ' depends' : 's depend'} on this one. Turning it into a project removes its line, so nothing was changed. Send allowDependents to continue.`,
					{ titles: dependents.map((t) => t.text) },
				);
			}
			let block;
			try {
				block = (await readBlocks(this.d.vault, [found]))[0];
			} catch (error) {
				throw asApiError(error);
			}
			if (!block) throw new ApiError('conflict', 'This task changed since your list was loaded. Nothing was changed.', { reason: 'not_found', candidates: [] });
			const settings = this.d.settings();
			const path = await create(name, {
				status: typeof p.status === 'string' && p.status ? p.status : settings.activeStatus,
				area: typeof p.area === 'string' ? p.area : '',
			});
			let changes: FileChange[];
			try {
				changes = await moveTaskIntoProject(this.d.vault, block, path, settings, fresh.config);
			} catch (error) {
				const e = asApiError(error);
				throw new ApiError(e.code, `${e.message} The new note “${path}” was created and left in place.`, { ...(e.details as object | null), note: path });
			}
			const entry = this.d.history.add('Turn into project', device, changes, `Undoing this puts the task back and leaves the new note “${path}”.`);
			await this.d.settle([...changes.map((c) => c.path), found.path]);
			return { changeId: entry.id, label: 'Turn into project', task: null, message: `Created “${path}”. Undoing this puts the task back and leaves the new note.`, projectPath: path } as WriteResult;
		});
	}

	undo(params: unknown): Promise<WriteResult> {
		const id = (params as { id?: unknown } | null)?.id;
		if (typeof id !== 'string' || !id) throw new ApiError('bad_request', 'A change id is required.');
		const expired = () => new ApiError('undo_expired', 'That change is no longer in the undo history, so it can’t be undone.');
		if (!this.d.history.get(id)) throw expired();
		return this.d.queue.run(async () => {
			// It may have been undone while this waited its turn.
			const entry = this.d.history.get(id);
			if (!entry) throw expired();
			try {
				await revert(this.d.vault, entry.changes);
			} catch (error) {
				if (error instanceof ConflictError) {
					throw new ApiError('conflict', 'The lines this change touched have changed since, so it can’t be undone. Nothing was changed.', {
						reason: 'copies_changed',
						candidates: [],
					});
				}
				throw asApiError(error);
			}
			this.d.history.remove(id);
			await this.d.settle(entry.changes.map((c) => c.path));
			return { changeId: null, label: `Undo ${entry.label}`, task: null, message: entry.undoNote };
		});
	}

	// ---- shared steps ----

	private taskWrite(
		params: unknown,
		device: string,
		label: string,
		work: (ref: TaskRef, fresh: FreshData) => Promise<FileChange[]>,
		nothingMessage: string | null = null,
		fieldWork?: (ref: TaskRef, fresh: FreshData) => Promise<{ changes: FileChange[]; line: string; expected: Expected; at: number } | null>,
	): Promise<WriteResult> {
		const ref = parseRef((params as { ref?: unknown } | null)?.ref);
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const found = await this.find(ref, fresh);
			if (fieldWork) {
				const done = await fieldWork(found, fresh);
				if (!done) return { changeId: null, label, task: null, message: nothingMessage };
				return this.finishFieldWrite(label, device, done.changes, done.line, done.expected, found.path, done.at);
			}
			let changes: FileChange[];
			try {
				changes = await work(found, fresh);
			} catch (error) {
				throw asApiError(error);
			}
			if (changes.length === 0) return { changeId: null, label, task: null, message: nothingMessage };
			const entry = this.d.history.add(label, device, changes);
			await this.d.settle(changes.map((c) => c.path));
			const after = await this.d.fresh();
			return { changeId: entry.id, label, task: this.taskNow(after, changes), message: null };
		});
	}

	/**
	 * After an add or an edit: wait for Tasks to re-read, then compare what it reports with what was
	 * asked. Tasks ignores a rule or date it can't read, so on any difference the change is reverted.
	 */
	private async finishFieldWrite(
		label: string,
		device: string,
		changes: FileChange[],
		line: string,
		expected: Expected,
		path: string,
		nearLine: number,
	): Promise<WriteResult> {
		const entry = this.d.history.add(label, device, changes);
		await this.d.settle(changes.map((c) => c.path));
		const after = await this.d.fresh();
		const candidates = after.tasks.filter((t) => t.path === path && t.raw === line);
		const wanted = changes.flatMap((c) => c.hunks).find((h) => h.inserted.includes(line))?.at;
		const item =
			candidates.find((t) => t.line === (wanted ?? nearLine)) ??
			candidates.sort((a, b) => Math.abs(a.line - nearLine) - Math.abs(b.line - nearLine))[0];
		const bad: string | null = item ? firstMismatch(expected, item) : unseenField(expected);
		if (bad === null && item) {
			return { changeId: entry.id, label, task: taskJson(item, copyCounts(after.tasks)), message: null };
		}
		// Tasks reads the line differently from what was asked: put the note back.
		try {
			await revert(this.d.vault, changes);
			this.d.history.remove(entry.id);
			await this.d.settle(changes.map((c) => c.path));
		} catch {
			throw new ApiError(
				'outcome_unknown',
				'Tasks read the new line differently from what was asked, and putting the note back failed. Check the note before trying again.',
			);
		}
		throw new ApiError(
			'invalid_task',
			item
				? `Tasks reads the ${bad} differently from what you asked, so nothing was changed.`
				: `Tasks did not accept the new line (it may not be able to read the ${bad}), so nothing was changed.`,
			{ field: bad },
		);
	}

	/** Finds the task again, immediately before the write. */
	private async find(ref: ApiRef, fresh: FreshData): Promise<TaskRef> {
		const content = await this.d.vault.read(ref.path);
		const found = locate({
			ref,
			lines: content === null ? null : splitDoc(content).lines,
			elsewhere: fresh.tasks.filter((t) => t.raw === ref.raw && t.path !== ref.path).map((t) => ({ path: t.path, line: t.line })),
			inNote: fresh.tasks.filter((t) => t.path === ref.path).map((t) => ({ line: t.line, raw: t.raw })),
			globalFilter: fresh.config.globalFilter,
		});
		if (!found.ok) {
			throw new ApiError('conflict', 'This task changed since your list was loaded. Nothing was changed.', {
				reason: found.reason,
				candidates: found.candidates,
			});
		}
		return { path: found.path, line: found.line, raw: found.raw };
	}

	/** The task as it is now: an open task on a line this change wrote. A repeating task gives its next occurrence. */
	private taskNow(after: FreshData, changes: FileChange[]): Record<string, unknown> | null {
		const written = new Map<string, Set<string>>();
		for (const change of changes) {
			const set = written.get(change.path) ?? new Set<string>();
			for (const hunk of change.hunks) for (const line of hunk.inserted) set.add(line);
			written.set(change.path, set);
		}
		const hit = after.tasks.find((t) => written.get(t.path)?.has(t.raw));
		return hit ? taskJson(hit, copyCounts(after.tasks)) : null;
	}
}
