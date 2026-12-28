// The plain note lines under a task, as text a person can edit: one line per note, with a tab for
// each level below the first. Subtasks and everything under them are never part of that text.

import { childrenOf, notesOnly, noteText } from './children';
import { isOpenTaskLine } from './cascade';
import { fenceOf, indentWidth, linePrefix, type Splice } from './lines';
import { isTaskLine } from './taskLine';
import { applySplices } from './transaction';
import type { TaskItem, TasksConfig } from './types';

export interface NoteLine {
	depth: number;
	/** The text without indentation or list marker. */
	text: string;
	/** The list marker as typed, or null when none was. */
	marker: string | null;
}

const MARKER = /^([-*+]|\d+[.)])[ \t]+/;

/** Splits typed or pasted text into note lines. Blank lines are dropped; indentation becomes depth. */
export function parseNotes(text: string): NoteLine[] {
	const out: NoteLine[] = [];
	const stack: number[] = [];
	for (const line of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
		if (line.trim() === '') continue;
		const width = indentWidth(line.replace(/>/g, 'x'));
		while (stack.length && (stack[stack.length - 1] as number) >= width) stack.pop();
		const body = line.trim();
		const marker = MARKER.exec(body)?.[1] ?? null;
		const rest = marker ? body.replace(MARKER, '').trim() : body;
		if (rest === '') continue;
		out.push({ depth: stack.length, text: rest, marker });
		stack.push(width);
	}
	return out;
}

/** A note must never become a task, so a checkbox typed into one is written as plain text. */
function plainLine(line: string, config: TasksConfig): string {
	return isTaskLine(line, config) ? line.replace(/\[(.)\]/u, '\\[$1]') : line;
}

/** New note lines to put under a task whose own line starts with `prefix`. */
export function noteLines(notes: NoteLine[], prefix: string, indent: string, config: TasksConfig): string[] {
	return notes.map((n) => plainLine(`${prefix}${indent.repeat(n.depth + 1)}${n.marker ?? '-'} ${n.text}`, config));
}

interface Existing {
	line: number;
	depth: number;
	text: string;
}

function ownNotes(lines: string[], at: number, config: TasksConfig): Existing[] {
	const open = (line: number) => (isOpenTaskLine(lines[line] as string, config) ? ({} as TaskItem) : undefined);
	return notesOnly(childrenOf(lines, at, open, config)).map((c) => ({
		line: c.line,
		depth: c.depth,
		text: c.kind === 'note' ? c.text : '',
	}));
}

/** A task's notes as editable text. The same text the snapshot's `children` give. */
export function notesText(lines: string[], at: number, config: TasksConfig): string {
	return ownNotes(lines, at, config)
		.map((n) => '\t'.repeat(n.depth) + n.text)
		.join('\n');
}

const same = (a: Existing, b: NoteLine) => a.depth === b.depth && a.text === noteText(b.text);

/**
 * The changes that turn a task's notes into `wanted`. A note that stays keeps its line byte for byte,
 * a reworded one keeps its indentation and marker, and nothing else under the task is touched.
 */
export function noteSplices(lines: string[], at: number, wanted: NoteLine[], indent: string, config: TasksConfig): Splice[] {
	const splices = smallestSplices(lines, at, wanted, indent, config);
	const got = ownNotes(applySplices(lines, splices).lines, at, config);
	const text = (n: NoteLine) => noteText(plainLine(`- ${n.text}`, config).slice(2));
	if (got.length === wanted.length && got.every((g, i) => g.depth === wanted[i]!.depth && g.text === text(wanted[i]!))) return splices;
	// A note that changed level can end up under a subtask that sits between the notes. Then all of
	// them are written again, above the subtasks.
	return [
		{ start: at + 1, remove: 0, insert: noteLines(wanted, linePrefix(lines[at] as string), indent, config) },
		...ownNotes(lines, at, config).map((n) => ({ start: n.line, remove: 1, insert: [] })),
	];
}

function smallestSplices(lines: string[], at: number, wanted: NoteLine[], indent: string, config: TasksConfig): Splice[] {
	const have = ownNotes(lines, at, config);
	const taskPrefix = linePrefix(lines[at] as string);

	// Longest common run of unchanged notes.
	const best: number[][] = Array.from({ length: have.length + 1 }, () => new Array<number>(wanted.length + 1).fill(0));
	for (let i = have.length - 1; i >= 0; i--) {
		for (let j = wanted.length - 1; j >= 0; j--) {
			best[i]![j] = same(have[i]!, wanted[j]!) ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
		}
	}

	const inFence = (line: number): string | null => {
		let fence: string | null = null;
		for (let i = at + 1; i < line; i++) {
			const mark = fenceOf(lines[i] as string);
			if (fence) {
				if (mark?.startsWith(fence)) fence = null;
			} else fence = mark;
		}
		return fence;
	};
	const listLines = new Set(have.map((h) => h.line));
	/** Where a new note goes after note `i` (or first, straight after the task). Past what is nested under it. */
	const insertAfter = (i: number, depth: number): number => {
		if (i < 0) return at + 1;
		const note = have[i] as Existing;
		let line = note.line + 1;
		if (depth > note.depth) return line;
		const width = indentWidth(lines[note.line] as string);
		while (line < lines.length && !listLines.has(line) && indentWidth(lines[line] as string) > width) line++;
		return line;
	};
	/** Indentation as other notes at that depth have it. */
	const prefixFor = (depth: number): string => {
		const peer = have.find((h) => h.depth === depth);
		return peer ? linePrefix(lines[peer.line] as string) : taskPrefix + indent.repeat(depth + 1);
	};
	const fresh = (n: NoteLine, where: number): string => {
		// Inside a code block a bullet would be part of the code.
		if (inFence(where)) return prefixFor(n.depth) + (n.marker ? `${n.marker} ` : '') + n.text;
		return plainLine(`${prefixFor(n.depth)}${n.marker ?? '-'} ${n.text}`, config);
	};

	const splices: Splice[] = [];
	const insertions = new Map<number, string[]>();
	let i = 0;
	let j = 0;
	while (i < have.length || j < wanted.length) {
		if (i < have.length && j < wanted.length && same(have[i]!, wanted[j]!)) {
			i++;
			j++;
			continue;
		}
		// One run of removed and added notes.
		const gone: number[] = [];
		const added: NoteLine[] = [];
		while ((i < have.length || j < wanted.length) && !(i < have.length && j < wanted.length && same(have[i]!, wanted[j]!) && best[i]![j]! > 0)) {
			if (j >= wanted.length || (i < have.length && best[i + 1]![j]! >= best[i]![j + 1]!)) gone.push(i++);
			else added.push(wanted[j++] as NoteLine);
		}
		const pairs = Math.min(gone.length, added.length);
		for (let k = 0; k < pairs; k++) {
			const old = have[gone[k] as number] as Existing;
			const n = added[k] as NoteLine;
			const raw = lines[old.line] as string;
			const prefix = linePrefix(raw);
			const marker = MARKER.exec(raw.slice(prefix.length))?.[0] ?? '';
			const line =
				old.depth === n.depth
					? inFence(old.line)
						? prefix + marker + n.text
						: plainLine(prefix + (n.marker && marker ? `${n.marker} ` : marker) + n.text, config)
					: fresh(n, old.line);
			splices.push({ start: old.line, remove: 1, insert: [line] });
		}
		for (const g of gone.slice(pairs)) splices.push({ start: (have[g] as Existing).line, remove: 1, insert: [] });
		if (added.length > pairs) {
			let after = pairs > 0 ? (gone[pairs - 1] as number) : i - gone.length - 1;
			if (gone.length > pairs) after = gone[gone.length - 1] as number;
			for (const n of added.slice(pairs)) {
				const where = insertAfter(after, n.depth);
				insertions.set(where, [...(insertions.get(where) ?? []), fresh(n, where)]);
			}
		}
	}
	for (const [start, insert] of insertions) splices.push({ start, remove: 0, insert });
	return splices;
}
