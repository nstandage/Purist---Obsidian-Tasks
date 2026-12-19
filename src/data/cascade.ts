// Closing a task closes what is under it. These helpers find the lines involved. The write reads
// them from the note itself; the confirmation counts from the list's snapshot of the same notes.

import { blockEnd, fenceOf, parseCheckbox } from './lines';
import { isTaskLine } from './taskLine';
import { isOpen, type TaskItem, type TaskRef, type TasksConfig } from './types';
import { buildTree, descendantsOf } from './tree';

/** Whether a line is an open task: a checkbox Tasks counts as a task, with an open status. */
export function isOpenTaskLine(line: string, config: TasksConfig): boolean {
	const box = parseCheckbox(line);
	return !!box && isTaskLine(line, config) && isOpen(config.statuses[box.symbol] ?? 'TODO');
}

/**
 * The lines of the open tasks under the task at `line`, at any depth, in note order.
 * A finished task is passed over with everything under it, and checkboxes Tasks does not
 * count as tasks (no global filter) are plain notes, as `childrenOf` has it.
 */
export function openDescendantLines(lines: string[], line: number, config: TasksConfig): number[] {
	const end = blockEnd(lines, line);
	const found: number[] = [];
	let fence: string | null = null;
	for (let i = line + 1; i < end; ) {
		const text = lines[i] as string;
		if (fence) {
			if (fenceOf(text)?.startsWith(fence)) fence = null;
			i++;
			continue;
		}
		fence = fenceOf(text);
		const box = parseCheckbox(text);
		const type = box ? config.statuses[box.symbol] : undefined;
		if (box && (type === 'DONE' || type === 'CANCELLED')) {
			i = blockEnd(lines, i);
			continue;
		}
		if (isOpenTaskLine(text, config)) found.push(i);
		i++;
	}
	return found;
}

/**
 * Open tasks in the snapshot that sit under any of `tasks`, other than those already among
 * them. What a confirmation counts as "and N subtasks", known without touching a note.
 */
export function subtasksOf(all: TaskItem[], tasks: TaskRef[]): TaskItem[] {
	const tree = buildTree(all);
	const chosen = new Set(tasks.map((t) => `${t.path}:${t.line}`));
	const found = new Map<string, TaskItem>();
	for (const ref of tasks) {
		const task = tree.byKey.get(`${ref.path}:${ref.line}`);
		if (!task) continue;
		for (const sub of descendantsOf(task, tree)) if (!chosen.has(sub.key)) found.set(sub.key, sub);
	}
	return [...found.values()];
}
