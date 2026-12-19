// What sits under a task in its note: open subtasks and plain notes. Read from the
// note's own lines, because Tasks only knows task lines.

import { blockEnd, indentWidth, linePrefix, parseCheckbox } from './lines';
import type { ChildItem, TaskItem, TasksConfig } from './types';

/** The text of a list item or line, without indentation, quote marks or the list marker. */
export function noteText(line: string): string {
	return line
		.slice(linePrefix(line).length)
		.replace(/^(?:[-*+]|\d+[.)])[ \t]+/, '')
		.trim();
}

/**
 * Everything under the task at `line`, in note order with its depth below the task.
 * Open tasks (as `taskAt` knows them) are subtasks; finished ones are left out with
 * everything under them; every other line is a note.
 */
export function childrenOf(
	lines: string[],
	line: number,
	taskAt: (line: number) => TaskItem | undefined,
	config: TasksConfig,
): ChildItem[] {
	const end = blockEnd(lines, line);
	const found: ChildItem[] = [];
	const stack: number[] = [];
	let i = line + 1;
	while (i < end) {
		const text = lines[i] as string;
		if (text.slice(linePrefix(text).length).trim() === '') {
			i++;
			continue;
		}
		const width = indentWidth(text);
		const box = parseCheckbox(text);
		const finished = box ? config.statuses[box.symbol] : undefined;
		const open = taskAt(i);
		if (!open && (finished === 'DONE' || finished === 'CANCELLED')) {
			i = blockEnd(lines, i);
			continue;
		}
		while (stack.length && (stack[stack.length - 1] as number) >= width) stack.pop();
		const depth = stack.length;
		stack.push(width);
		found.push(open ? { kind: 'task', line: i, depth, task: open } : { kind: 'note', line: i, depth, text: noteText(text) });
		i++;
	}
	return found;
}

/**
 * Only the notes: subtasks are dropped together with everything under them,
 * since a project view already lists its subtasks as rows of their own.
 */
export function notesOnly(children: ChildItem[]): ChildItem[] {
	const kept: ChildItem[] = [];
	let skipBelow: number | null = null;
	for (const child of children) {
		if (skipBelow !== null && child.depth > skipBelow) continue;
		skipBelow = null;
		if (child.kind === 'task') skipBelow = child.depth;
		else kept.push(child);
	}
	return kept;
}

/** How many subtasks and how many notes a list of children holds. */
export function countChildren(children: ChildItem[]): { subtasks: number; notes: number } {
	const subtasks = children.filter((c) => c.kind === 'task').length;
	return { subtasks, notes: children.length - subtasks };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "2 subtasks" and "1 note", whichever there are, in that order. */
export function countParts(subtasks: number, notes: number): { kind: 'subtasks' | 'notes'; text: string }[] {
	const parts: { kind: 'subtasks' | 'notes'; text: string }[] = [];
	if (subtasks) parts.push({ kind: 'subtasks', text: plural(subtasks, 'subtask') });
	if (notes) parts.push({ kind: 'notes', text: plural(notes, 'note') });
	return parts;
}

export function childParts(children: ChildItem[]): { kind: 'subtasks' | 'notes'; text: string }[] {
	const { subtasks, notes } = countChildren(children);
	return countParts(subtasks, notes);
}

/** "2 subtasks · 1 note" */
export function describeChildren(children: ChildItem[]): string {
	return childParts(children)
		.map((p) => p.text)
		.join(' · ');
}
