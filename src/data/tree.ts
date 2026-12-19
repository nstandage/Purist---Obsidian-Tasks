// How open tasks nest, and the dates a task inherits from what it sits under.
// Pure: works on the snapshot's tasks, whose `children` were read from the notes.

import { indentWidth } from './lines';
import type { Day, Project, TaskItem } from './types';

export interface TaskTree {
	byKey: Map<string, TaskItem>;
	/** Direct subtasks of each task, in note order. */
	kids: Map<string, TaskItem[]>;
}

const inOrder = (a: TaskItem, b: TaskItem) => a.path.localeCompare(b.path) || a.line - b.line;

function earlier(a: Day | null, b: Day | null): Day | null {
	return a === null ? b : b === null ? a : a < b ? a : b;
}

function later(a: Day | null, b: Day | null): Day | null {
	return a === null ? b : b === null ? a : a > b ? a : b;
}

/**
 * Sets each task's parent and the dates it inherits. The parent is the nearest open task
 * above it with a deeper indent, which is the open task with the largest line that lists
 * it among its children. A task under a finished one has no open parent (`childrenOf`
 * leaves those out). A task with no task parent inherits from the project note it is in.
 *
 * effectiveDue = min(own due, parent's effectiveDue); effectiveStart = max(own start,
 * parent's effectiveStart). Nothing is written to a note.
 *
 * `unread` lists notes whose lines have not been read yet (the note was just edited, say), so
 * `children` is empty there. Their tasks nest by indentation for the moment, so a list does
 * not flatten and nest again; it can only be wrong when a finished task sits between.
 */
export function linkTasks(tasks: TaskItem[], projects: Map<string, Project>, unread: ReadonlySet<string> = new Set()): void {
	const ordered = [...tasks].sort(inOrder);
	const byKey = new Map(ordered.map((t) => [t.key, t]));
	for (const task of ordered) task.parentKey = null;
	// Deeper parents come later in the note, so they overwrite the ones above them.
	for (const parent of ordered) {
		if (unread.has(parent.path)) continue;
		for (const child of parent.children) {
			if (child.kind !== 'task') continue;
			const found = byKey.get(child.task.key);
			if (found && found !== parent) found.parentKey = parent.key;
		}
	}
	let stack: { width: number; key: string }[] = [];
	let stackPath = '';
	for (const task of ordered) {
		if (!unread.has(task.path)) continue;
		if (task.path !== stackPath) {
			stack = [];
			stackPath = task.path;
		}
		const width = indentWidth(task.raw);
		while (stack.length && (stack[stack.length - 1] as { width: number }).width >= width) stack.pop();
		task.parentKey = stack[stack.length - 1]?.key ?? null;
		stack.push({ width, key: task.key });
	}
	// A parent always precedes its children in the note, so it has its dates already.
	for (const task of ordered) {
		const parent = task.parentKey ? byKey.get(task.parentKey) : undefined;
		const project = parent ? undefined : projects.get(task.path);
		const upDue = parent ? parent.effectiveDue : (project?.due ?? null);
		const upStart = parent ? parent.effectiveStart : (project?.start ?? null);
		task.effectiveDue = earlier(task.due, upDue);
		task.effectiveStart = later(task.start, upStart);
		task.dueConflict = task.due !== null && upDue !== null && task.due > upDue;
	}
}

export function buildTree(tasks: TaskItem[]): TaskTree {
	const byKey = new Map(tasks.map((t) => [t.key, t]));
	const kids = new Map<string, TaskItem[]>();
	for (const task of [...tasks].sort(inOrder)) {
		if (!task.parentKey || !byKey.has(task.parentKey)) continue;
		kids.set(task.parentKey, [...(kids.get(task.parentKey) ?? []), task]);
	}
	return { byKey, kids };
}

/** Open ancestors, nearest first. */
export function ancestorsOf(task: TaskItem, tree: TaskTree): TaskItem[] {
	const found: TaskItem[] = [];
	const seen = new Set<string>([task.key]);
	let at = task.parentKey ? tree.byKey.get(task.parentKey) : undefined;
	while (at && !seen.has(at.key)) {
		found.push(at);
		seen.add(at.key);
		at = at.parentKey ? tree.byKey.get(at.parentKey) : undefined;
	}
	return found;
}

/** Every open task under `task`, in note order. */
export function descendantsOf(task: TaskItem, tree: TaskTree): TaskItem[] {
	const found: TaskItem[] = [];
	const visit = (t: TaskItem) => {
		for (const kid of tree.kids.get(t.key) ?? []) {
			found.push(kid);
			visit(kid);
		}
	};
	visit(task);
	return found;
}

/**
 * Tasks of a result that stand as rows of their own: those with no open ancestor that is
 * also in the result. The rest are listed under that ancestor.
 */
export function topLevel(matched: TaskItem[], tree: TaskTree): TaskItem[] {
	const keys = new Set(matched.map((t) => t.key));
	return matched.filter((t) => !ancestorsOf(t, tree).some((a) => keys.has(a.key)));
}
