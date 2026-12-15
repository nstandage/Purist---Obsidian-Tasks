// The write operations. Each returns the changes made so they can be undone.

import {
	appendAtEnd,
	appendUnderHeading,
	blockEnd,
	dedent,
	linePrefix,
	parseCheckbox,
	setFrontmatterValue,
	splitDoc,
	type Splice,
} from './lines';
import { cancelLine, ensureGlobalFilter, statusTypeOf } from './taskLine';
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

export function completeTasks(
	vault: VaultPort,
	tasks: TaskRef[],
	toggle: Toggle,
	config: TasksConfig,
): Promise<FileChange[]> {
	return runTransaction(
		vault,
		replaceLines(tasks, (ref) => completedLines(ref, toggle, config)),
	);
}

export function cancelTasks(
	vault: VaultPort,
	tasks: TaskRef[],
	config: TasksConfig,
	today: Day,
): Promise<FileChange[]> {
	return runTransaction(
		vault,
		replaceLines(tasks, (ref) => [cancelLine(ref.raw, config, today)]),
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
