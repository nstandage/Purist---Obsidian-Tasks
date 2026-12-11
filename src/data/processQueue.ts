// Process Inbox order. Skipped tasks are remembered by text rather than line
// number, because lines shift as earlier tasks are moved away.

import type { TaskRef } from './types';

export type Skipped = ReadonlyMap<string, number>;

const identity = (task: TaskRef) => `${task.path}\n${task.raw}`;

export function skip(skipped: Skipped, task: TaskRef): Skipped {
	const key = identity(task);
	return new Map(skipped).set(key, (skipped.get(key) ?? 0) + 1);
}

/** The inbox tasks still to be looked at, in order. */
export function remaining<T extends TaskRef>(inbox: T[], skipped: Skipped): T[] {
	const seen = new Map<string, number>();
	return inbox.filter((task) => {
		const key = identity(task);
		const index = seen.get(key) ?? 0;
		seen.set(key, index + 1);
		return index >= (skipped.get(key) ?? 0);
	});
}
