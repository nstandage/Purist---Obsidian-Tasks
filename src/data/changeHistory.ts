// The last 50 task changes made through the API, in memory. Separate from the
// one undo step the UI keeps: neither can overwrite the other.

import type { FileChange } from './transaction';

export const HISTORY_LIMIT = 50;

export interface HistoryEntry {
	id: string;
	label: string;
	device: string;
	/** ISO time. */
	at: string;
	changes: FileChange[];
	/** Said in the result of an undo, when it leaves something behind (a project note it made). */
	undoNote: string | null;
}

export class ChangeHistory {
	private entries: HistoryEntry[] = [];

	constructor(
		private readonly limit = HISTORY_LIMIT,
		private readonly makeId: () => string = defaultId,
		private readonly now: () => Date = () => new Date(),
	) {}

	add(label: string, device: string, changes: FileChange[], undoNote: string | null = null): HistoryEntry {
		const entry: HistoryEntry = { id: this.makeId(), label, device, at: this.now().toISOString(), changes, undoNote };
		this.entries.push(entry);
		while (this.entries.length > this.limit) this.entries.shift();
		return entry;
	}

	/** Newest first. */
	list(): Omit<HistoryEntry, 'changes' | 'undoNote'>[] {
		return [...this.entries].reverse().map(({ id, label, device, at }) => ({ id, label, device, at }));
	}

	get(id: string): HistoryEntry | undefined {
		return this.entries.find((e) => e.id === id);
	}

	/** Forgets an entry once it is undone. Undoing an undo is not supported. */
	remove(id: string): void {
		this.entries = this.entries.filter((e) => e.id !== id);
	}
}

function defaultId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(3));
	return `c-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
