// Tasks that have been tapped and are waiting for their write to finish, so the
// list can react at once and a second tap on the same task is ignored.

import type { TaskRef } from './types';

/** The key a task row has: its note and line. */
export const refKey = (ref: TaskRef): string => `${ref.path}:${ref.line}`;

export class PendingTasks {
	private readonly counts = new Map<string, number>();

	/** Marks the tasks not already pending, and returns just those. */
	claim(tasks: TaskRef[]): TaskRef[] {
		const fresh = tasks.filter((t) => !this.counts.has(refKey(t)));
		for (const task of fresh) this.counts.set(refKey(task), 1);
		return fresh;
	}

	release(tasks: TaskRef[]): void {
		for (const task of tasks) this.counts.delete(refKey(task));
	}

	has(key: string): boolean {
		return this.counts.has(key);
	}

	keys(): Set<string> {
		return new Set(this.counts.keys());
	}
}
