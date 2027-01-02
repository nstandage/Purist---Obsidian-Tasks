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
	addTaskBlock,
	appendToList,
	editTasks,
	listHeadings,
	moveTasks,
	moveTasksTo,
	moveTaskIntoProject,
	readBlocks,
	reopenTasks,
	skipTasks,
	type ClosedTask,
	type ListHeading,
	type Position,
	type Reopened,
	type TaskEdit,
	type Toggle,
} from '../data/operations';
import { isOpenTaskLine } from '../data/cascade';
import { isDestination } from '../data/selectors';
import { parseNotes } from '../data/taskNotes';
import { projectNameFrom, statusTypeOf } from '../data/taskLine';
import type { PuristSettings } from '../data/settings';
import { FieldError, firstMismatch, planAdd, planEdit, type Expected, type Fields } from '../data/taskFields';
import { ConflictError, revert, type FileChange, type VaultPort } from '../data/transaction';
import type { Day, Project, TaskItem, TaskRef, TasksConfig } from '../data/types';
import type { WriteQueue } from '../data/writeQueue';
import { parseProjectChanges, type ApiProjects } from './apiProjects';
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
	/** One level of indentation as the vault writes it. A tab unless given. */
	indent?: () => string;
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
	/** Every task of a change to several. `task` is the first. */
	tasks?: Record<string, unknown>[];
	/** After completing or cancelling: what `tasks.uncomplete` or `tasks.uncancel` needs to reopen each task. */
	closed?: ClosedTask[];
	/** Project changes only: the project as it is now, or null if it is gone. */
	project?: Record<string, unknown> | null;
}

const labelFor = (label: string, count: number) => (count === 1 ? label : `${label} ${count} tasks`);

/** One `ref`, or several in `refs`. */
function parseRefs(params: unknown): ApiRef[] {
	const p = (params ?? {}) as { ref?: unknown; refs?: unknown };
	if (p.refs === undefined) return [parseRef(p.ref)];
	if (!Array.isArray(p.refs) || !p.refs.length || p.ref !== undefined) throw new ApiError('bad_request', 'refs must be a list of task refs.');
	return p.refs.map(parseRef);
}

function parsePosition(value: unknown): { where: Position['where']; ref: ApiRef } | null {
	if (value === undefined || value === null) return null;
	const v = value as { where?: unknown; ref?: unknown };
	if (v.where !== 'before' && v.where !== 'after' && v.where !== 'under') {
		throw new ApiError('bad_request', 'position needs where: before, after or under.');
	}
	return { where: v.where, ref: parseRef(v.ref) };
}

function notesParam(value: unknown, name: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'string') throw new ApiError('bad_request', `${name} must be text.`);
	return value;
}

function notePath(params: unknown): string {
	const path = (params as { path?: unknown } | null)?.path;
	if (typeof path !== 'string' || !/[^/]\.md$/i.test(path)) throw new ApiError('bad_request', 'path must be a note.');
	return path;
}

/** Checks what an app sends back to reopen a task: it may only turn closed task lines into open ones. */
function parseClosed(value: unknown, kind: ClosedTask['kind'], config: TasksConfig): ClosedTask {
	const c = value as Partial<ClosedTask> | null;
	const bad = () => new ApiError('bad_request', 'What was sent to reopen this task is not valid.');
	const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every((l) => typeof l === 'string' && !/[\r\n]/.test(l));
	const pair = (v: unknown): boolean => {
		const p = v as { was?: unknown; now?: unknown } | null;
		if (!p || typeof p.was !== 'string' || !isOpenTaskLine(p.was, config) || /[\r\n]/.test(p.was)) return false;
		if (p.now === null) return true;
		const type = typeof p.now === 'string' ? statusTypeOf(p.now, config) : null;
		return type === 'DONE' || type === 'CANCELLED';
	};
	if (!c || typeof c !== 'object' || c.kind !== kind || typeof c.path !== 'string' || !c.path || !Number.isInteger(c.line)) throw bad();
	if (!pair(c) || !texts(c.before) || !texts(c.after) || !texts(c.next) || !Array.isArray(c.under) || !c.under.every(pair)) throw bad();
	if (c.before[0] !== c.was || (c.now !== null && !c.after.includes(c.now as string))) throw bad();
	return c as ClosedTask;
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
	constructor(
		private readonly d: WriteDeps,
		/** For a new project's properties, and for undoing changes to whole notes. */
		private readonly projects?: ApiProjects,
	) {}

	changes(): unknown {
		return { changes: this.d.history.list() };
	}

	complete(params: unknown, device: string): Promise<WriteResult> {
		return this.close(params, device, 'Complete', (refs, fresh, closed) =>
			completeTasks(this.d.vault, refs, this.d.toggle(), fresh.config, { closed }),
		);
	}

	cancel(params: unknown, device: string): Promise<WriteResult> {
		return this.close(params, device, 'Cancel', (refs, fresh, closed) =>
			cancelTasks(this.d.vault, refs, fresh.config, this.d.today(), { closed }),
		);
	}

	/** Moves repeating tasks on to their next date, counted from the date they have now, without completing them. */
	skip(params: unknown, device: string): Promise<WriteResult> {
		const refs = parseRefs(params);
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const found = await this.findAll(refs, fresh);
			let done: Awaited<ReturnType<typeof skipTasks>>;
			try {
				done = await skipTasks(this.d.vault, found, this.d.toggle(), fresh.config);
			} catch (error) {
				throw asApiError(error);
			}
			return this.finishFieldWrites(
				labelFor('Skip', refs.length), device, done.changes,
				done.skipped.map((s) => ({ line: s.line, expected: s.expected, path: s.ref.path, at: s.ref.line })),
			);
		});
	}

	private close(
		params: unknown,
		device: string,
		label: string,
		work: (refs: TaskRef[], fresh: FreshData, closed: Map<string, ClosedTask[]>) => Promise<FileChange[]>,
	): Promise<WriteResult> {
		const closed = new Map<string, ClosedTask[]>();
		return this.taskWrite(params, device, label, (refs, fresh) => work(refs, fresh, closed)).then((result) => ({
			...result,
			closed: [...closed.values()].flat(),
		}));
	}

	/** Reopens tasks from what `complete` or `cancel` returned in `closed`. */
	uncomplete(params: unknown, device: string): Promise<WriteResult> {
		return this.reopen(params, device, 'complete', 'Uncomplete');
	}

	uncancel(params: unknown, device: string): Promise<WriteResult> {
		return this.reopen(params, device, 'cancel', 'Uncancel');
	}

	private reopen(params: unknown, device: string, kind: ClosedTask['kind'], label: string): Promise<WriteResult> {
		const list = (params as { closed?: unknown } | null)?.closed;
		if (!Array.isArray(list) || !list.length) throw new ApiError('bad_request', 'closed is required.');
		return this.d.queue.run(async () => {
			const { config } = await this.d.fresh();
			const closed = list.map((c) => parseClosed(c, kind, config));
			let done: Reopened;
			try {
				done = await reopenTasks(this.d.vault, closed);
			} catch (error) {
				throw asApiError(error);
			}
			const entry = this.d.history.add(labelFor(label, closed.length), device, done.changes);
			await this.d.settle(done.changes.map((c) => c.path));
			const after = await this.d.fresh();
			const tasks = this.tasksAt(after, done.lines);
			const said: string[] = [];
			if (done.nextKept) said.push(done.nextKept === 1 ? 'The next occurrence was changed, moved or removed since, so it was left alone.' : `${done.nextKept} next occurrences were changed, moved or removed since, so they were left alone.`);
			if (done.missing) said.push(`${done.missing} subtask${done.missing === 1 ? '' : 's'} changed since and ${done.missing === 1 ? 'was' : 'were'} not reopened.`);
			return { changeId: entry.id, label: entry.label, task: tasks[0] ?? null, tasks, message: said.join(' ') || null };
		});
	}

	/** `projectPath` null means the Inbox. With `position`, tasks go next to another task instead, in its note. */
	move(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { projectPath?: unknown; position?: unknown };
		const position = parsePosition(p.position);
		if (!position && p.projectPath !== null && (typeof p.projectPath !== 'string' || !p.projectPath)) {
			throw new ApiError('bad_request', 'projectPath is required.');
		}
		return this.taskWrite(
			params,
			device,
			'Move',
			async (refs, fresh) => {
				if (position) {
					const ref = await this.find(position.ref, fresh);
					return moveTasksTo(this.d.vault, refs, { where: position.where, ref }, this.indent());
				}
				const to = this.destination(p.projectPath as string | null, fresh);
				return moveTasks(this.d.vault, refs, to ?? this.d.settings().inboxFile, this.d.settings());
			},
			position ? 'This task is already there.' : p.projectPath === null ? 'This task is already in the Inbox.' : 'This task is already in that project.',
		);
	}

	delete(params: unknown, device: string): Promise<WriteResult> {
		const include = (params as { includeChildren?: unknown } | null)?.includeChildren === true;
		return this.taskWrite(params, device, 'Delete', async (refs) => {
			const blocks = await readBlocks(this.d.vault, refs);
			const extra = blocks.reduce((sum, b) => sum + b.lines.length - 1, 0);
			if (extra > 0 && !include) {
				throw new ApiError(
					'has_children',
					`${refs.length === 1 ? 'This task has' : 'These tasks have'} ${extra} indented line${extra === 1 ? '' : 's'} under ${refs.length === 1 ? 'it' : 'them'}. Nothing was deleted. Send includeChildren to delete them too.`,
					{ count: extra },
				);
			}
			return deleteBlocks(this.d.vault, blocks);
		});
	}

	/**
	 * Adds a task, with optional plain `notes` (text, one note per line) under it. `projectPath` null means
	 * the Inbox. With `position`, it goes next to another task instead, in that task's note.
	 */
	add(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { projectPath?: unknown; fields?: unknown; notes?: unknown; position?: unknown };
		if (p.projectPath !== null && p.projectPath !== undefined && typeof p.projectPath !== 'string') {
			throw new ApiError('bad_request', 'projectPath must be text or null.');
		}
		if (!p.fields || typeof p.fields !== 'object') throw new ApiError('bad_request', 'fields is required.');
		const notes = notesParam(p.notes, 'notes') ?? '';
		const position = parsePosition(p.position);
		const fields = p.fields as Fields;
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const settings = this.d.settings();
			const destination = position ? null : this.destination((p.projectPath as string | null | undefined) ?? null, fresh);
			const beside = position ? { where: position.where, ref: await this.find(position.ref, fresh) } : null;
			let plan;
			let changes: FileChange[];
			try {
				plan = planAdd(fields, fresh.config, this.d.today());
				changes = await addTaskBlock(
					this.d.vault, plan.line, parseNotes(notes), beside ? { position: beside } : { projectPath: destination },
					settings, fresh.config, this.indent(),
				);
			} catch (error) {
				throw asApiError(error);
			}
			// Beside a subtask the line is indented, so read it back from what was written.
			const path = beside ? beside.ref.path : (destination ?? settings.inboxFile);
			const line = plan.line;
			const hunk = changes.flatMap((c) => c.hunks).find((h) => h.inserted.some((l) => l.endsWith(line)));
			const offset = hunk ? hunk.inserted.findIndex((l) => l.endsWith(line)) : -1;
			const raw = hunk ? (hunk.inserted[offset] as string) : line;
			return this.finishFieldWrites('Add task', device, changes, [{ line: raw, expected: plan.expected, path, at: hunk ? hunk.at + offset : -1 }]);
		});
	}

	/**
	 * Changes fields of one or more tasks. `notes` replaces a single task's plain note lines, without touching
	 * its subtasks; `notesWere` is the text the app started from, so notes changed elsewhere are never overwritten.
	 */
	edit(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { changes?: unknown; notes?: unknown; notesWere?: unknown };
		const notes = notesParam(p.notes, 'notes');
		const notesWere = notesParam(p.notesWere, 'notesWere');
		if (notes !== null && notesWere === null) throw new ApiError('bad_request', 'notesWere is required with notes.');
		if ((!p.changes && notes === null) || (p.changes && typeof p.changes !== 'object')) throw new ApiError('bad_request', 'changes is required.');
		const requested = (p.changes ?? {}) as Fields;
		const refs = parseRefs(params);
		if (refs.length > 1 && (requested.text !== undefined || notes !== null)) {
			throw new ApiError('bad_request', 'The title and notes can only be changed for one task at a time.');
		}
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const found = await this.findAll(refs, fresh);
			const edits: TaskEdit[] = [];
			const expected: Expected[] = [];
			try {
				for (const ref of found) {
					const item = fresh.tasks.find((t) => t.path === ref.path && t.line === ref.line && t.raw === ref.raw);
					if (!item) throw new ApiError('conflict', 'This task changed since your list was loaded. Nothing was changed.', { reason: 'not_found', candidates: [] });
					const plan = planEdit(item.raw, item.text, requested, fresh.config);
					if (plan.line === item.raw && (notes === null || notes === notesWere)) continue;
					edits.push({
						ref,
						line: plan.line,
						...(notes === null ? {} : { notes: { wanted: parseNotes(notes), was: notesWere as string, indent: this.indent() } }),
					});
					expected.push(plan.expected);
				}
			} catch (error) {
				throw asApiError(error);
			}
			const label = labelFor('Edit', found.length);
			const nothing: WriteResult = { changeId: null, label, task: null, message: 'Nothing needed to change.' };
			if (!edits.length) return nothing;
			let changes: FileChange[];
			try {
				changes = await editTasks(this.d.vault, edits, fresh.config);
			} catch (error) {
				throw asApiError(error);
			}
			if (!changes.length) return nothing;
			return this.finishFieldWrites(
				label, device, changes,
				edits.map((e, i) => ({ line: e.line, expected: expected[i] as Expected, path: e.ref.path, at: e.ref.line })),
			);
		});
	}

	/** The headings of a note, for choosing where a list line goes. */
	async headings(params: unknown): Promise<{ headings: ListHeading[] }> {
		const headings = await listHeadings(this.d.vault, notePath(params));
		if (!headings) throw new ApiError('not_found', 'That note does not exist.');
		return { headings };
	}

	/** Adds plain text at the end of a note, or of the section under `heading`. */
	append(params: unknown, device: string): Promise<WriteResult> {
		const path = notePath(params);
		const p = params as { text?: unknown; heading?: unknown };
		const text = typeof p.text === 'string' ? p.text.split(/\r\n|[\r\n\u2028\u2029]/).map((l) => l.trim()).filter(Boolean) : [];
		if (!text.length) throw new ApiError('bad_request', 'text is required.');
		const h = (p.heading ?? null) as Partial<ListHeading> | null;
		if (h !== null && (typeof h !== 'object' || typeof h.title !== 'string' || !Number.isInteger(h.level))) {
			throw new ApiError('bad_request', 'heading must have a title and a level.');
		}
		const heading = h ? { title: h.title as string, level: h.level as number, line: Number.isInteger(h.line) ? (h.line as number) : 0 } : null;
		return this.d.queue.run(async () => {
			if ((await this.d.vault.read(path)) === null) throw new ApiError('not_found', 'That note does not exist.');
			let changes: FileChange[];
			try {
				changes = await appendToList(this.d.vault, path, text, heading);
			} catch (error) {
				throw asApiError(error);
			}
			const entry = this.d.history.add('Add to list', device, changes);
			await this.d.settle([path]);
			return { changeId: entry.id, label: 'Add to list', task: null, message: null };
		});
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
		const more = params as { parent?: unknown; sequential?: unknown };
		const extra = parseProjectChanges({
			...(more.parent === undefined ? {} : { parent: more.parent }),
			...(more.sequential === undefined ? {} : { sequential: more.sequential }),
		});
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
			// Checked before the note is made, so a parent that is gone leaves nothing behind.
			const parent = extra.parent ? fresh.projects.get(extra.parent) : undefined;
			if (extra.parent && !parent) throw new ApiError('not_found', 'The parent project no longer exists.');
			if (Object.keys(extra).length && !this.projects) throw new ApiError('project_creation_not_ready', 'Project properties are not available.');
			const path = await create(name, {
				status: typeof p.status === 'string' && p.status ? p.status : settings.activeStatus,
				area: typeof p.area === 'string' ? p.area : (parent?.area ?? ''),
			});
			let changes: FileChange[];
			try {
				changes = await moveTaskIntoProject(this.d.vault, block, path, settings, fresh.config, this.projects?.newProjectSteps(path, extra, fresh));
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
				if (entry.note && this.projects) await this.projects.undoNote(entry);
				else await revert(this.d.vault, entry.changes);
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
		name: string,
		work: (refs: TaskRef[], fresh: FreshData) => Promise<FileChange[]>,
		nothingMessage: string | null = null,
	): Promise<WriteResult> {
		const refs = parseRefs(params);
		const label = labelFor(name, refs.length);
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const found = await this.findAll(refs, fresh);
			let changes: FileChange[];
			try {
				changes = await work(found, fresh);
			} catch (error) {
				throw asApiError(error);
			}
			if (changes.length === 0) return { changeId: null, label, task: null, message: nothingMessage };
			const entry = this.d.history.add(label, device, changes);
			await this.d.settle(changes.map((c) => c.path));
			const tasks = this.tasksNow(await this.d.fresh(), changes);
			return { changeId: entry.id, label, task: tasks[0] ?? null, tasks, message: null };
		});
	}

	/**
	 * After an add or an edit: wait for Tasks to re-read, then compare what it reports with what was
	 * asked. Tasks ignores a rule or date it can't read, so on any difference everything is reverted.
	 * `at` is the line written to, before lines above it in the same change moved it.
	 */
	private async finishFieldWrites(
		label: string,
		device: string,
		changes: FileChange[],
		written: { line: string; expected: Expected; path: string; at: number }[],
	): Promise<WriteResult> {
		const entry = this.d.history.add(label, device, changes);
		await this.d.settle(changes.map((c) => c.path));
		const after = await this.d.fresh();
		const items: TaskItem[] = [];
		let failure: { bad: string; item: boolean } | null = null;
		for (const w of written) {
			const wanted = changes
				.filter((c) => c.path === w.path)
				.flatMap((c) => c.hunks.flatMap((h) => h.inserted.flatMap((l, i) => (l === w.line ? [h.at + i] : []))));
			const spot = wanted.sort((a, b) => Math.abs(a - w.at) - Math.abs(b - w.at)).find((l) => !items.some((t) => t.path === w.path && t.line === l)) ?? w.at;
			const item = after.tasks
				.filter((t) => t.path === w.path && t.raw === w.line && !items.includes(t))
				.sort((a, b) => Math.abs(a.line - spot) - Math.abs(b.line - spot))[0];
			const bad = item ? firstMismatch(w.expected, item) : unseenField(w.expected);
			if (item && bad === null) items.push(item);
			else {
				failure = { bad: bad as string, item: !!item };
				break;
			}
		}
		if (!failure) {
			const counts = copyCounts(after.tasks);
			const tasks = items.map((t) => taskJson(t, counts));
			return { changeId: entry.id, label, task: tasks[0] ?? null, tasks, message: null };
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
			failure.item
				? `Tasks reads the ${failure.bad} differently from what you asked, so nothing was changed.`
				: `Tasks did not accept the new line (it may not be able to read the ${failure.bad}), so nothing was changed.`,
			{ field: failure.bad },
		);
	}

	private indent(): string {
		return this.d.indent?.() ?? '\t';
	}

	/** Checks a project path given as a destination. Null, or the Inbox note itself, is the Inbox. */
	private destination(path: string | null, fresh: FreshData): string | null {
		const settings = this.d.settings();
		if (path === null || path === settings.inboxFile) return null;
		const project = fresh.projects.get(path);
		if (!project || !isDestination(project, settings)) throw new ApiError('not_found', 'That project does not exist or is not active.');
		return path;
	}

	/** Finds every task again. Two refs that lead to the same line are refused: one of them is out of date. */
	private async findAll(refs: ApiRef[], fresh: FreshData): Promise<TaskRef[]> {
		const found: TaskRef[] = [];
		for (const ref of refs) {
			const at = await this.find(ref, fresh);
			if (found.some((f) => f.path === at.path && f.line === at.line)) {
				throw new ApiError('conflict', 'These tasks changed since your list was loaded. Nothing was changed.', { reason: 'ambiguous', candidates: [] });
			}
			found.push(at);
		}
		return found;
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

	/** The tasks as they are now: open tasks on lines this change wrote. A repeating task gives its next occurrence. */
	private tasksNow(after: FreshData, changes: FileChange[]): Record<string, unknown>[] {
		const written = new Map<string, Map<number, string>>();
		for (const change of changes) {
			const lines = written.get(change.path) ?? new Map<number, string>();
			for (const hunk of change.hunks) hunk.inserted.forEach((line, i) => lines.set(hunk.at + i, line));
			written.set(change.path, lines);
		}
		const hits = after.tasks.filter((t) => written.get(t.path)?.get(t.line) === t.raw);
		// Fall back to the text alone when a later step in the same note moved the lines.
		const loose = hits.length ? hits : after.tasks.filter((t) => [...(written.get(t.path)?.values() ?? [])].includes(t.raw)).slice(0, 1);
		const counts = copyCounts(after.tasks);
		return loose.map((t) => taskJson(t, counts));
	}

	private tasksAt(after: FreshData, lines: { path: string; line: number }[]): Record<string, unknown>[] {
		const counts = copyCounts(after.tasks);
		return lines.flatMap(({ path, line }) => {
			const t = after.tasks.find((x) => x.path === path && x.line === line);
			return t ? [taskJson(t, counts)] : [];
		});
	}
}
