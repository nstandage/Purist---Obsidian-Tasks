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
	moveTasks,
	readBlocks,
	type Toggle,
} from '../data/operations';
import { isLive } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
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
}

export interface WriteResult {
	/** Null when nothing was changed or the change can't be undone (an undo). */
	changeId: string | null;
	label: string;
	/** The task as it is now, in snapshot form, or null if it is no longer open. */
	task: Record<string, unknown> | null;
	message: string | null;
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
			return { changeId: null, label: `Undo ${entry.label}`, task: null, message: null };
		});
	}

	// ---- shared steps ----

	private taskWrite(
		params: unknown,
		device: string,
		label: string,
		work: (ref: TaskRef, fresh: FreshData) => Promise<FileChange[]>,
		nothingMessage: string | null = null,
	): Promise<WriteResult> {
		const ref = parseRef((params as { ref?: unknown } | null)?.ref);
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const found = await this.find(ref, fresh);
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
