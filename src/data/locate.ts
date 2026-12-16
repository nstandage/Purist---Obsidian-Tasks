// Finding a task again from the ref an app saved (see the backend spec, section 6).
// Pure: the caller supplies the note's lines and the open copies elsewhere.

import { parseCheckbox } from './lines';
import { removeGlobalFilter } from './taskLine';

/** What an app stores for a task and sends back unchanged. `line` is 0-based. */
export interface ApiRef {
	path: string;
	line: number;
	raw: string;
	/** Open tasks with exactly this line in that note, when the snapshot was made. */
	fileCopies: number;
	/** Open tasks with exactly this line in the whole vault, when the snapshot was made. */
	vaultCopies: number;
}

export type LocateReason = 'not_found' | 'ambiguous' | 'copies_changed';

export interface Candidate {
	line: number;
	raw: string;
}

export type LocateResult =
	| { ok: true; path: string; line: number; raw: string }
	| { ok: false; reason: LocateReason; candidates: Candidate[] };

export interface OpenCopy {
	path: string;
	line: number;
}

/** Open tasks in the original note (path, line, raw) to offer as candidates. */
export interface LocateInput {
	ref: ApiRef;
	/** The note's current lines, or null if it no longer exists. */
	lines: string[] | null;
	/** Open copies of the exact line in other notes, now. */
	elsewhere: OpenCopy[];
	/** Open tasks now in the original note, for suggestions on a conflict. */
	inNote: Candidate[];
	globalFilter: string;
}

const METADATA = /\s*(?:[📅⏳🛫🔁🏁🆔⛔⏫🔼🔽⏬🔺➕✅❌]|\[\w+::).*$/u;

/** The words of a task before its dates, priority and so on, for matching "the same title". */
export function titleOf(raw: string, globalFilter: string): string {
	const rest = parseCheckbox(raw)?.rest ?? raw;
	return removeGlobalFilter(rest, globalFilter).replace(METADATA, '').trim().toLowerCase();
}

export function locate(input: LocateInput): LocateResult {
	const { ref, lines } = input;
	const fail = (reason: LocateReason): LocateResult => {
		const title = titleOf(ref.raw, input.globalFilter);
		const candidates = input.inNote
			.filter((c) => c.line !== ref.line && c.raw !== ref.raw && titleOf(c.raw, input.globalFilter) === title)
			.slice(0, 5);
		return { ok: false, reason, candidates };
	};

	const copies: number[] = [];
	if (lines) lines.forEach((l, i) => l === ref.raw && copies.push(i));

	if (copies.length > 0) {
		// Another device may already have handled one of the copies.
		if (copies.length !== ref.fileCopies) return fail('copies_changed');
		if (copies.includes(ref.line)) return { ok: true, path: ref.path, line: ref.line, raw: ref.raw };
		const distance = (line: number) => Math.abs(line - ref.line);
		const best = Math.min(...copies.map(distance));
		const nearest = copies.filter((c) => distance(c) === best);
		if (nearest.length > 1) return fail('ambiguous');
		return { ok: true, path: ref.path, line: nearest[0] as number, raw: ref.raw };
	}

	// Not in its note any more. If it was the only one in the vault and exactly one
	// open copy exists elsewhere, the task was moved.
	if (ref.vaultCopies === 1 && input.elsewhere.length === 1) {
		const moved = input.elsewhere[0] as OpenCopy;
		return { ok: true, path: moved.path, line: moved.line, raw: ref.raw };
	}
	return fail(input.elsewhere.length > 1 ? 'copies_changed' : 'not_found');
}
