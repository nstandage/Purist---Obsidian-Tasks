// The undo steps the UI keeps, newest last. Separate from the API's change
// history: neither can overwrite the other.

import type { FileChange } from './transaction';

export const UNDO_LIMIT = 20;

export interface UndoEntry {
	label: string;
	changes: FileChange[];
}

export class UndoStack {
	private entries: UndoEntry[] = [];

	constructor(private readonly limit = UNDO_LIMIT) {}

	/** Adds a step. Past the limit the oldest step is forgotten. */
	push(entry: UndoEntry): void {
		this.entries.push(entry);
		while (this.entries.length > this.limit) this.entries.shift();
	}

	/** The step an undo would take back, or undefined when there is none. */
	top(): UndoEntry | undefined {
		return this.entries[this.entries.length - 1];
	}

	/** Forgets the newest step. */
	pop(): UndoEntry | undefined {
		return this.entries.pop();
	}

	get size(): number {
		return this.entries.length;
	}
}
