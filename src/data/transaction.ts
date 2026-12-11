// Every write Purist makes goes through here: each step verifies the lines it is
// about to touch inside one atomic `process` call, and the resulting hunks are
// enough to undo it later (or immediately, if a later step fails).

import { joinDoc, splitDoc, type Splice } from './lines';

export interface VaultPort {
	/** Null when the file does not exist. */
	read(path: string): Promise<string | null>;
	/** Atomic read-modify-write (`app.vault.process`). */
	process(path: string, fn: (content: string) => string): Promise<void>;
	create(path: string, content: string): Promise<void>;
}

export class ConflictError extends Error {
	constructor(
		readonly path: string,
		message = `"${path}" changed since Purist last read it. Nothing was changed.`,
	) {
		super(message);
		this.name = 'ConflictError';
	}
}

/** One contiguous change, positioned in the file as it was *after* the write. */
export interface Hunk {
	at: number;
	removed: string[];
	inserted: string[];
	before: string | null;
	after: string | null;
}

export interface FileChange {
	path: string;
	hunks: Hunk[];
}

export interface Step {
	path: string;
	/** Create an empty file first if it is missing. */
	createIfMissing?: boolean;
	/** Returns the splices for the current lines, or throws ConflictError. */
	plan(lines: string[]): Splice[];
}

export function applySplices(lines: string[], splices: Splice[]): { lines: string[]; hunks: Hunk[] } {
	const ordered = [...splices].sort((a, b) => a.start - b.start || a.remove - b.remove);
	const out: string[] = [];
	const placed: { at: number; removed: string[]; inserted: string[] }[] = [];
	let cursor = 0;
	for (const s of ordered) {
		if (s.start < cursor) throw new Error('Overlapping edits');
		out.push(...lines.slice(cursor, s.start));
		const at = out.length;
		const removed = lines.slice(s.start, s.start + s.remove);
		out.push(...s.insert);
		cursor = s.start + s.remove;
		const previous = placed[placed.length - 1];
		// Merge touching changes so each hunk has stable neighbours.
		if (previous && previous.at + previous.inserted.length === at) {
			previous.removed.push(...removed);
			previous.inserted.push(...s.insert);
		} else {
			placed.push({ at, removed, inserted: [...s.insert] });
		}
	}
	out.push(...lines.slice(cursor));
	const hunks = placed.map((p) => ({
		...p,
		before: p.at > 0 ? (out[p.at - 1] as string) : null,
		after: out[p.at + p.inserted.length] ?? null,
	}));
	return { lines: out, hunks };
}

function matchesAt(lines: string[], hunk: Hunk, at: number): boolean {
	return at + hunk.inserted.length <= lines.length && hunk.inserted.every((l, i) => lines[at + i] === l);
}

function contextAt(lines: string[], hunk: Hunk, at: number): boolean {
	const before = at > 0 ? (lines[at - 1] as string) : null;
	const after = lines[at + hunk.inserted.length] ?? null;
	return before === hunk.before && after === hunk.after;
}

/** Where a hunk's inserted lines are now, or null if that cannot be known for sure. */
export function locateHunk(lines: string[], hunk: Hunk): number | null {
	const candidates: number[] = [];
	for (let at = 0; at <= lines.length - hunk.inserted.length; at++) {
		if (matchesAt(lines, hunk, at)) candidates.push(at);
	}
	const inContext = candidates.filter((at) => contextAt(lines, hunk, at));
	if (inContext.includes(hunk.at)) return hunk.at;
	if (inContext.length === 1) return inContext[0] as number;
	if (inContext.length > 1) return null;
	// Neighbouring lines changed. Trust the original position only if the lines
	// are unique, so a duplicate task can never be reverted by mistake.
	if (hunk.inserted.length > 0 && candidates.length === 1 && candidates[0] === hunk.at) return hunk.at;
	return null;
}

export function revertSplices(lines: string[], change: FileChange): Splice[] {
	return change.hunks.map((hunk) => {
		const at = locateHunk(lines, hunk);
		if (at === null) {
			throw new ConflictError(change.path, `Cannot undo: the affected lines in "${change.path}" have changed.`);
		}
		return { start: at, remove: hunk.inserted.length, insert: hunk.removed };
	});
}

async function runStep(vault: VaultPort, step: Step): Promise<FileChange | null> {
	if (step.createIfMissing && (await vault.read(step.path)) === null) {
		await vault.create(step.path, '');
	}
	let hunks: Hunk[] = [];
	let failure: unknown = null;
	await vault.process(step.path, (content) => {
		try {
			const doc = splitDoc(content);
			const result = applySplices(doc.lines, step.plan(doc.lines));
			hunks = result.hunks;
			failure = null;
			return joinDoc({ lines: result.lines, eol: doc.eol });
		} catch (error) {
			failure = error;
			return content;
		}
	});
	if (failure) throw failure;
	return hunks.length ? { path: step.path, hunks } : null;
}

/** Throws ConflictError if the step could not run against the file as it is now. */
async function dryRun(vault: VaultPort, step: Step): Promise<void> {
	const content = await vault.read(step.path);
	if (content === null) {
		if (step.createIfMissing) return;
		throw new ConflictError(step.path, `"${step.path}" no longer exists. Nothing was changed.`);
	}
	step.plan(splitDoc(content).lines);
}

/**
 * Runs steps in order. All are checked before the first write; if one still fails
 * (the file changed in between), the earlier ones are rolled back.
 */
export async function runTransaction(vault: VaultPort, steps: Step[]): Promise<FileChange[]> {
	for (const step of steps) await dryRun(vault, step);
	const done: FileChange[] = [];
	try {
		for (const step of steps) {
			const change = await runStep(vault, step);
			if (change) done.push(change);
		}
	} catch (error) {
		try {
			await revert(vault, done);
		} catch {
			const paths = done.map((c) => `"${c.path}"`).join(', ');
			throw new Error(
				`A write failed and could not be rolled back. Check ${paths}: a task may appear twice. Nothing was deleted without being written elsewhere first.`,
			);
		}
		throw error;
	}
	return done;
}

/**
 * Reverts changes, last written first. For a move that restores the source
 * before removing the copy, so a task can never be lost part way.
 */
export async function revert(vault: VaultPort, changes: FileChange[]): Promise<void> {
	const steps: Step[] = [...changes].reverse().map((change) => ({
		path: change.path,
		plan: (lines) => revertSplices(lines, change),
	}));
	// Later reverts to the same file only make sense once earlier ones have run.
	const checked = new Set<string>();
	for (const step of steps) {
		if (checked.has(step.path)) continue;
		checked.add(step.path);
		await dryRun(vault, step);
	}
	for (const step of steps) await runStep(vault, step);
}
