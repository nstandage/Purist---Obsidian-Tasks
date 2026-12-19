// The write operations. Each returns the changes made so they can be undone.

import {
	appendAtEnd,
	appendUnderHeading,
	blockEnd,
	dedent,
	fenceOf,
	linePrefix,
	parseCheckbox,
	setFrontmatterValue,
	splitDoc,
	type Splice,
} from './lines';
import { isOpenTaskLine, openDescendantLines } from './cascade';
import { copyForRecurrence, recurrenceShift } from './taskFields';
import { cancelLine, ensureGlobalFilter, isTaskLine, statusTypeOf } from './taskLine';
import { ConflictError, runTransaction, type FileChange, type Step, type VaultPort } from './transaction';
import type { Day, TaskRef, TasksConfig, VaultLayout } from './types';

function verify(lines: string[], ref: TaskRef): void {
	if (lines[ref.line] !== ref.raw) throw new ConflictError(ref.path);
}

function byPath<T extends TaskRef>(tasks: T[]): Map<string, T[]> {
	const map = new Map<string, T[]>();
	for (const task of tasks) {
		const list = map.get(task.path) ?? [];
		if (!list.some((t) => t.line === task.line)) list.push(task);
		map.set(task.path, list);
	}
	return map;
}

/** Replaces each task line, applied from the bottom of each file up. */
function replaceLines(tasks: TaskRef[], replacement: (ref: TaskRef) => string[]): Step[] {
	return [...byPath(tasks)].map(([path, refs]) => ({
		path,
		plan(lines) {
			return [...refs]
				.sort((a, b) => b.line - a.line)
				.map((ref) => {
					verify(lines, ref);
					return { start: ref.line, remove: 1, insert: replacement(ref) };
				});
		},
	}));
}

/** `executeToggleTaskDoneCommand` */
export type Toggle = (line: string, path: string) => string;

/**
 * The line(s) that replace a task once completed. Statuses can cycle (to do →
 * in progress → done), so toggle until a done line appears.
 */
export function completedLines(ref: TaskRef, toggle: Toggle, config: TasksConfig): string[] {
	let current = ref.raw;
	for (let attempt = 0; attempt < 5; attempt++) {
		const result = toggle(current, ref.path);
		// "On completion: delete" returns nothing.
		if (result === '') return [];
		const lines = result.split('\n');
		if (lines.some((l) => statusTypeOf(l, config) === 'DONE')) return lines;
		if (lines.length !== 1 || lines[0] === current) break;
		current = lines[0] as string;
	}
	throw new Error('Tasks could not complete this task. Check its status settings.');
}

export interface CascadeOptions {
	/** Also close the open tasks under each task, in the same transaction. On unless turned off. */
	cascade?: boolean;
}

/** Whether `line` is a task Tasks counts, with an open status. */
const isOpenLine = (line: string, config: TasksConfig) => isOpenTaskLine(line, config);

interface Group {
	root: TaskRef;
	/** Open tasks under the root, as lines of the note. */
	under: number[];
}

/**
 * Each selected task with the open tasks under it. A selected task that is itself under
 * another selected one is part of that group, so no line is written twice.
 */
function groupsIn(lines: string[], refs: TaskRef[], config: TasksConfig, cascade: boolean): Group[] {
	const groups: Group[] = [];
	const covered = new Set<number>();
	for (const ref of [...refs].sort((a, b) => a.line - b.line)) {
		verify(lines, ref);
		if (covered.has(ref.line)) continue;
		const under = cascade ? openDescendantLines(lines, ref.line, config) : [];
		for (const line of under) covered.add(line);
		groups.push({ root: ref, under });
	}
	return groups;
}

const here = (path: string, lines: string[], line: number): TaskRef => ({ path, line, raw: lines[line] as string });

/** What a completed task under a completed parent leaves behind: its done line, never a next occurrence. */
function closedSubtask(ref: TaskRef, toggle: Toggle, config: TasksConfig): string[] {
	return completedLines(ref, toggle, config).filter((l) => !isOpenLine(l, config));
}

/**
 * The note's lines for a recurring parent that was completed together with what is under
 * it: the parent's done line, its tasks and notes all done; and the next occurrence, followed
 * by an unchecked copy of every task and note under the parent, their dates moved as far as the
 * parent's. Which of the two comes first follows the order Tasks returned.
 */
function recurringBlock(
	block: string[],
	under: Set<number>,
	result: string[],
	ref: TaskRef,
	toggle: Toggle,
	config: TasksConfig,
): string[] {
	const next = result.findIndex((l) => isOpenLine(l, config));
	const fresh = result[next] as string;
	const done = result.filter((_, i) => i !== next);
	const shift = recurrenceShift(ref.raw, fresh, config);
	const body = block.slice(1);
	let fence: string | null = null;
	const copies = body.map((line) => {
		if (fence) {
			if (fenceOf(line)?.startsWith(fence)) fence = null;
			return line;
		}
		fence = fenceOf(line);
		return isTaskLine(line, config) ? copyForRecurrence(line, shift, config) : line;
	});
	const closed = body.flatMap((line, i) =>
		under.has(ref.line + 1 + i) ? closedSubtask({ path: ref.path, line: ref.line + 1 + i, raw: line }, toggle, config) : [line],
	);
	return next === 0 ? [fresh, ...copies, ...done, ...closed] : [...done, ...closed, fresh, ...copies];
}

/**
 * Completes tasks, and (unless `cascade` is off) every open task under them, in one
 * transaction, so one undo restores all. A recurring task that has anything under it
 * is replaced as a whole block: its done lines stay where they were, and the next
 * occurrence gets unchecked copies of what was under it.
 */
export function completeTasks(
	vault: VaultPort,
	tasks: TaskRef[],
	toggle: Toggle,
	config: TasksConfig,
	options: CascadeOptions = {},
): Promise<FileChange[]> {
	const cascade = options.cascade !== false;
	const steps: Step[] = [...byPath(tasks)].map(([path, refs]) => ({
		path,
		plan(lines) {
			const splices: Splice[] = [];
			for (const { root, under } of groupsIn(lines, refs, config, cascade)) {
				const result = completedLines(root, toggle, config);
				const reopened = result.filter((l) => isOpenLine(l, config)).length === 1 && result.length === 2;
				const end = blockEnd(lines, root.line);
				// Anything under a recurring parent (ticked subtasks, notes) belongs to this occurrence and is copied to the next.
				if (reopened && cascade && end > root.line + 1) {
					splices.push({
						start: root.line,
						remove: end - root.line,
						insert: recurringBlock(lines.slice(root.line, end), new Set(under), result, root, toggle, config),
					});
					continue;
				}
				splices.push({ start: root.line, remove: 1, insert: result });
				for (const line of under) {
					splices.push({ start: line, remove: 1, insert: closedSubtask(here(path, lines, line), toggle, config) });
				}
			}
			return splices;
		},
	}));
	return runTransaction(vault, steps);
}

/** Cancels tasks, and (unless `cascade` is off) every open task under them, in one transaction. */
export function cancelTasks(
	vault: VaultPort,
	tasks: TaskRef[],
	config: TasksConfig,
	today: Day,
	options: CascadeOptions = {},
): Promise<FileChange[]> {
	const cascade = options.cascade !== false;
	return runTransaction(
		vault,
		[...byPath(tasks)].map(([path, refs]) => ({
			path,
			plan: (lines: string[]) =>
				groupsIn(lines, refs, config, cascade).flatMap(({ root, under }) =>
					[root.line, ...under].map((line) => ({
						start: line,
						remove: 1,
						insert: [cancelLine(lines[line] as string, config, today)],
					})),
				),
		})),
	);
}

/** Writes the result of `editTaskLineModal`. An empty result means do nothing. */
export function replaceTask(vault: VaultPort, task: TaskRef, text: string): Promise<FileChange[]> {
	if (text === '') return Promise.resolve([]);
	return runTransaction(
		vault,
		replaceLines([task], () => text.split('\n')),
	);
}

/** Adds a new line under a project's actions heading, or to the end of the inbox file. A project without the heading gets it at the top. */
export function addTask(
	vault: VaultPort,
	text: string,
	projectPath: string | null,
	layout: VaultLayout,
): Promise<FileChange[]> {
	if (text === '') return Promise.resolve([]);
	const block = text.split('\n');
	return runTransaction(vault, [
		{
			path: projectPath ?? layout.inboxFile,
			createIfMissing: projectPath === null,
			plan: (lines) => [
				projectPath === null
					? appendAtEnd(lines, block)
					: appendUnderHeading(lines, layout, 'actions', block),
			],
		},
	]);
}

/** Sets one frontmatter property of a project note (YAML text, or null to clear it). */
export function setProjectProperty(
	vault: VaultPort,
	path: string,
	key: string,
	value: string | null,
): Promise<FileChange[]> {
	return runTransaction(vault, [
		{
			path,
			plan(lines) {
				const splice = setFrontmatterValue(lines, key, value);
				return splice ? [splice] : [];
			},
		},
	]);
}

/** A task line together with its indented children, as read from disk. */
export interface TaskBlock {
	ref: TaskRef;
	lines: string[];
}

/** Reads each task's block. Tasks nested inside another selected task come with it. */
export async function readBlocks(vault: VaultPort, tasks: TaskRef[]): Promise<TaskBlock[]> {
	const blocks: TaskBlock[] = [];
	for (const [path, refs] of byPath(tasks)) {
		const content = await vault.read(path);
		if (content === null) throw new ConflictError(path);
		const lines = splitDoc(content).lines;
		let coveredUntil = 0;
		for (const ref of [...refs].sort((a, b) => a.line - b.line)) {
			verify(lines, ref);
			if (ref.line < coveredUntil) continue;
			coveredUntil = blockEnd(lines, ref.line);
			blocks.push({ ref, lines: lines.slice(ref.line, coveredUntil) });
		}
	}
	const order = (block: TaskBlock) =>
		tasks.findIndex((t) => t.path === block.ref.path && t.line === block.ref.line);
	return blocks.sort((a, b) => order(a) - order(b));
}

function removeBlocks(blocks: TaskBlock[]): Step[] {
	const grouped = new Map<string, TaskBlock[]>();
	for (const block of blocks) {
		grouped.set(block.ref.path, [...(grouped.get(block.ref.path) ?? []), block]);
	}
	return [...grouped].map(([path, list]) => ({
		path,
		plan(lines): Splice[] {
			return list.map((block) => {
				const start = block.ref.line;
				const unchanged =
					blockEnd(lines, start) - start === block.lines.length &&
					block.lines.every((l, i) => lines[start + i] === l);
				if (!unchanged) throw new ConflictError(path);
				return { start, remove: block.lines.length, insert: [] };
			});
		},
	}));
}

/** Deletes task blocks, children included. Nothing is written if a line changed since it was read. */
export function deleteBlocks(vault: VaultPort, blocks: TaskBlock[]): Promise<FileChange[]> {
	return runTransaction(vault, removeBlocks(blocks));
}

/**
 * Moves tasks with their children under the destination's actions heading.
 * The destination is written first. Tasks already there are left alone.
 */
export async function moveTasks(
	vault: VaultPort,
	tasks: TaskRef[],
	destination: string,
	layout: VaultLayout,
): Promise<FileChange[]> {
	const blocks = await readBlocks(
		vault,
		tasks.filter((t) => t.path !== destination),
	);
	if (blocks.length === 0) return [];
	const moved = blocks.flatMap((b) => dedent(b.lines, linePrefix(b.ref.raw)));
	return runTransaction(vault, [
		{ path: destination, plan: (lines) => [appendUnderHeading(lines, layout, 'actions', moved)] },
		...removeBlocks(blocks),
	]);
}

/** Splits a task's children into subtasks (for actions) and notes. */
export function splitChildren(
	block: string[],
	config: TasksConfig,
): { actions: string[]; notes: string[] } {
	const actions: string[] = [];
	const notes: string[] = [];
	let i = 1;
	while (i < block.length) {
		const first = block[i] as string;
		if (first.trim() === '') {
			i++;
			continue;
		}
		const end = blockEnd(block, i);
		const child = dedent(block.slice(i, end), linePrefix(first));
		if (parseCheckbox(first)) actions.push(...child.map((l) => ensureGlobalFilter(l, config)));
		else notes.push(...child);
		i = end;
	}
	return { actions, notes };
}

/**
 * Fills a freshly created project note from a task, then removes the task.
 * The project is written first.
 */
export function moveTaskIntoProject(
	vault: VaultPort,
	block: TaskBlock,
	projectPath: string,
	layout: VaultLayout,
	config: TasksConfig,
): Promise<FileChange[]> {
	const { actions, notes } = splitChildren(block.lines, config);
	const steps: Step[] = [];
	if (actions.length) {
		steps.push({
			path: projectPath,
			plan: (lines) => [appendUnderHeading(lines, layout, 'actions', actions)],
		});
	}
	if (notes.length) {
		steps.push({
			path: projectPath,
			plan: (lines) => [appendUnderHeading(lines, layout, 'notes', notes)],
		});
	}
	steps.push(...removeBlocks([block]));
	return runTransaction(vault, steps);
}
