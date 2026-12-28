// The last 200 changes made through the API, in memory. Separate from the
// undo steps the UI keeps: neither can overwrite the other.

import type { FileChange } from './transaction';

export const HISTORY_LIMIT = 200;

export interface HistoryEntry {
	id: string;
	label: string;
	device: string;
	/** ISO time. */
	at: string;
	changes: FileChange[];
	/** Said in the result of an undo, when it leaves something behind (a project note it made). */
	undoNote: string | null;
	/** What undoing takes besides putting lines back. */
	note?: NoteChange;
}

/** A whole note that was made or renamed. */
export type NoteChange =
	| { type: 'created'; path: string; /** Its text once finished: undo only removes it unchanged. */ content: string }
	| { type: 'renamed'; from: string; to: string };

export class ChangeHistory {
	private entries: HistoryEntry[] = [];

	constructor(
		private readonly limit = HISTORY_LIMIT,
		private readonly makeId: () => string = defaultId,
		private readonly now: () => Date = () => new Date(),
	) {}

	add(label: string, device: string, changes: FileChange[], undoNote: string | null = null, note?: NoteChange): HistoryEntry {
		const entry: HistoryEntry = { id: this.makeId(), label, device, at: this.now().toISOString(), changes, undoNote, ...(note ? { note } : {}) };
		this.entries.push(entry);
		while (this.entries.length > this.limit) this.entries.shift();
		return entry;
	}

	/** Newest first. */
	list(): Omit<HistoryEntry, 'changes' | 'undoNote' | 'note'>[] {
		return [...this.entries].reverse().map(({ id, label, device, at }) => ({ id, label, device, at }));
	}

	get(id: string): HistoryEntry | undefined {
		return this.entries.find((e) => e.id === id);
	}

	/** A note was renamed: earlier changes to it can still be undone. */
	renamed(from: string, to: string): void {
		for (const entry of this.entries) {
			entry.changes = entry.changes.map((c) => (c.path === from ? { ...c, path: to } : c));
			if (entry.note?.type === 'created' && entry.note.path === from) entry.note = { ...entry.note, path: to };
		}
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
