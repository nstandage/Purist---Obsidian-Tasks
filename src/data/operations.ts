// The write operations. Each returns the changes made so they can be undone.

import {
	appendAtEnd,
	appendUnderHeading,
	blockEnd,
	dedent,
	fenceOf,
	findHeadings,
	indentWidth,
	isListItem,
	linePrefix,
	parseCheckbox,
	setFrontmatterValue,
	splitDoc,
	type Splice,
} from './lines';
import { isOpenTaskLine, openDescendantLines } from './cascade';
import { copyForRecurrence, FieldError, planSkip, recurrenceShift, resetForRecurrence, type Expected } from './taskFields';
import { cancelLine, ensureGlobalFilter, isTaskLine, statusTypeOf } from './taskLine';
import { noteLines, noteSplices, notesText, type NoteLine } from './taskNotes';
import { applySplices, ConflictError, runTransaction, type FileChange, type Step, type VaultPort } from './transaction';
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
	/** Filled with what is needed to reopen each task later, by note. */
	closed?: Map<string, ClosedTask[]>;
}

/**
 * What closing one task did, kept so it can be reopened after its neighbours have changed (which an
 * undo refuses). The API hands this out and takes it back unchanged.
 */
export interface ClosedTask {
	kind: 'complete' | 'cancel';
	path: string;
	/** Where the task's block starts now. A hint: the lines are found by their text. */
	line: number;
	/** The task's line as it was, and as it is now (null when completing removed it). */
	was: string;
	now: string | null;
	/** The whole block (the task and what is under it) before and after. */
	before: string[];
	after: string[];
	/** The open tasks under it that were closed with it. */
	under: { was: string; now: string | null }[];
	/** The next occurrence a repeating task left behind, with the copies under it. */
	next: string[];
}

/** Notes what a group's splices do to its block. `shift` is how far earlier groups moved this one. */
function closedTask(
	kind: ClosedTask['kind'],
	path: string,
	lines: string[],
	group: Group,
	splices: Splice[],
	shift: number,
	config: TasksConfig,
	closedLine: (line: number) => string | null,
	next: string[],
): ClosedTask {
	const start = group.root.line;
	const before = lines.slice(start, blockEnd(lines, start));
	return {
		kind,
		path,
		line: start + shift,
		was: group.root.raw,
		now: closedLine(start),
		before,
		after: applySplices(before, splices.map((s) => ({ ...s, start: s.start - start }))).lines,
		under: group.under.map((line) => ({ was: lines[line] as string, now: closedLine(line) })),
		next,
	};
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

/** Runs `change` on every task line under a task, leaving notes and code blocks alone. */
function mapTasksUnder(body: string[], config: TasksConfig, change: (line: string) => string): string[] {
	let fence: string | null = null;
	return body.map((line) => {
		if (fence) {
			if (fenceOf(line)?.startsWith(fence)) fence = null;
			return line;
		}
		fence = fenceOf(line);
		return isTaskLine(line, config) ? change(line) : line;
	});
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
	const copies = mapTasksUnder(body, config, (line) => copyForRecurrence(line, shift, config));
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
			const closed: ClosedTask[] = [];
			let shift = 0;
			const lastOf = (list: string[]) => list.filter((l) => !isOpenLine(l, config)).pop() ?? null;
			const note = (group: Group, own: Splice[], result: string[], next: string[]) => {
				const token = closedTask('complete', path, lines, group, own, shift, config, (line) =>
					line === group.root.line ? lastOf(result) : lastOf(closedSubtask(here(path, lines, line), toggle, config)), next);
				shift += token.after.length - token.before.length;
				closed.push(token);
				splices.push(...own);
			};
			for (const group of groupsIn(lines, refs, config, cascade)) {
				const { root, under } = group;
				const result = completedLines(root, toggle, config);
				const reopened = result.filter((l) => isOpenLine(l, config)).length === 1 && result.length === 2;
				const end = blockEnd(lines, root.line);
				// Anything under a recurring parent (ticked subtasks, notes) belongs to this occurrence and is copied to the next.
				if (reopened && cascade && end > root.line + 1) {
					const insert = recurringBlock(lines.slice(root.line, end), new Set(under), result, root, toggle, config);
					const first = insert.indexOf(result.find((l) => isOpenLine(l, config)) as string);
					note(group, [{ start: root.line, remove: end - root.line, insert }], result, insert.slice(first, first + end - root.line));
					continue;
				}
				note(
					group,
					[
						{ start: root.line, remove: 1, insert: result },
						...under.map((line) => ({ start: line, remove: 1, insert: closedSubtask(here(path, lines, line), toggle, config) })),
					],
					result,
					reopened ? result.filter((l) => isOpenLine(l, config)) : [],
				);
			}
			options.closed?.set(path, closed);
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
			plan: (lines: string[]) => {
				const cancelled = (line: number) => cancelLine(lines[line] as string, config, today);
				const closed: ClosedTask[] = [];
				const splices = groupsIn(lines, refs, config, cascade).flatMap((group) => {
					const own = [group.root.line, ...group.under].map((line) => ({ start: line, remove: 1, insert: [cancelled(line)] }));
					closed.push(closedTask('cancel', path, lines, group, own, 0, config, cancelled, []));
					return own;
				});
				options.closed?.set(path, closed);
				return splices;
			},
		})),
	);
}

/** A skipped task's new line and the dates Tasks should now read from it. */
export interface SkippedTask {
	ref: TaskRef;
	line: string;
	expected: Expected;
}

/**
 * Moves repeating tasks on to their next occurrence, counted from the date each one has. The line is
 * rewritten where it is, with nothing marked done or cancelled. Tasks under it start again, as they do
 * for the next occurrence of a completed one: unticked, their dates moved as far as the parent's.
 */
export async function skipTasks(
	vault: VaultPort,
	tasks: TaskRef[],
	toggle: Toggle,
	config: TasksConfig,
): Promise<{ changes: FileChange[]; skipped: SkippedTask[] }> {
	const planned = new Map<string, SkippedTask[]>();
	const changes = await runTransaction(
		vault,
		[...byPath(tasks)].map(([path, refs]) => ({
			path,
			plan(lines: string[]) {
				const skipped: SkippedTask[] = [];
				const splices = groupsIn(lines, refs, config, true).map(({ root }): Splice => {
					const { line, dates } = planSkip(root.raw, (raw) => completedLines({ ...root, raw }, toggle, config), config);
					const end = blockEnd(lines, root.line);
					const shift = recurrenceShift(root.raw, line, config);
					const under = mapTasksUnder(lines.slice(root.line + 1, end), config, (l) => resetForRecurrence(l, shift, config));
					skipped.push({ ref: root, line, expected: dates });
					return { start: root.line, remove: end - root.line, insert: [line, ...under] };
				});
				planned.set(path, skipped);
				return splices;
			},
		})),
	);
	// In the order asked for. One that is under another went with it.
	const all = [...planned.values()].flat();
	const skipped = tasks.flatMap((t) => all.find((s) => s.ref.path === t.path && s.ref.line === t.line) ?? []);
	return { changes, skipped };
}

export interface Reopened {
	changes: FileChange[];
	/** Lines the tasks are on now. */
	lines: { path: string; line: number; raw: string }[];
	/** Next occurrences left in place because they were no longer as Tasks made them. */
	nextKept: number;
	/** Subtasks that could not be found again, and were left as they are. */
	missing: number;
}

/**
 * Reopens tasks closed by `completeTasks` or `cancelTasks`, with the subtasks closed with them, and
 * removes the next occurrence of a repeating one if nobody has touched it. Works after the lines
 * around them have changed. All or nothing: a task whose own closed line is gone is a conflict.
 */
export async function reopenTasks(vault: VaultPort, closed: ClosedTask[]): Promise<Reopened> {
	const groups = new Map<string, ClosedTask[]>();
	for (const c of closed) groups.set(c.path, [...(groups.get(c.path) ?? []), c]);
	const found = new Map<string, { roots: Map<number, string>; nextKept: number; missing: number }>();
	const steps: Step[] = [...groups].map(([path, list]) => ({
		path,
		plan(lines) {
			const splices: Splice[] = [];
			const taken = new Set<number>();
			const roots = new Map<number, string>();
			let nextKept = 0;
			let missing = 0;
			const free = (start: number, length: number) => {
				for (let i = start; i < start + length; i++) if (taken.has(i)) return false;
				return true;
			};
			/** Where a run of lines is now, nearest to `hint`. */
			const locateRun = (run: string[], hint: number, ok: (at: number) => boolean = () => true): number => {
				let best = -1;
				for (let at = 0; at + run.length <= lines.length; at++) {
					if (lines[at] !== run[0] || !run.every((l, i) => lines[at + i] === l) || !free(at, run.length) || !ok(at)) continue;
					if (best < 0 || Math.abs(at - hint) < Math.abs(best - hint)) best = at;
				}
				return best;
			};
			const claim = (start: number, length: number) => {
				for (let i = start; i < start + length; i++) taken.add(i);
			};
			for (const c of list) {
				if (c.now === null) throw new ConflictError(path, 'Tasks removed this line when it was completed, so it can only be brought back with undo. Nothing was changed.');
				// The next occurrence counts as untouched only if nothing was added under it either.
				const untouched = (at: number) => blockEnd(lines, at) - at === c.next.length;
				const nextIn = c.next.length ? c.after.findIndex((_, i) => c.next.every((l, k) => c.after[i + k] === l)) : -1;
				const whole = locateRun(c.after, c.line, (at) => nextIn < 0 || untouched(at + nextIn));
				if (whole >= 0) {
					claim(whole, c.after.length);
					splices.push({ start: whole, remove: c.after.length, insert: c.before });
					roots.set(whole, c.was);
					continue;
				}
				const root = locateRun([c.now], c.line);
				if (root < 0) throw new ConflictError(path, 'The closed task is no longer in its note as it was, so it can’t be reopened. Nothing was changed.');
				claim(root, 1);
				splices.push({ start: root, remove: 1, insert: [c.was] });
				roots.set(root, c.was);
				const end = blockEnd(lines, root);
				let from = root + 1;
				for (const sub of c.under) {
					let at = -1;
					for (let i = from; sub.now !== null && i < end; i++) {
						if (lines[i] === sub.now && !taken.has(i)) {
							at = i;
							break;
						}
					}
					if (at < 0) {
						missing++;
						continue;
					}
					claim(at, 1);
					splices.push({ start: at, remove: 1, insert: [sub.was] });
					from = at + 1;
				}
				if (c.next.length) {
					const next = locateRun(c.next, c.line, untouched);
					if (next < 0) nextKept++;
					else {
						claim(next, c.next.length);
						splices.push({ start: next, remove: c.next.length, insert: [] });
					}
				}
			}
			found.set(path, { roots, nextKept, missing });
			return splices;
		},
	}));
	const changes = await runTransaction(vault, steps);
	const lines: Reopened['lines'] = [];
	for (const [path, f] of found) {
		const now = splitDoc((await vault.read(path)) ?? '').lines;
		for (const raw of f.roots.values()) {
			const line = now.findIndex((l, i) => l === raw && !lines.some((x) => x.path === path && x.line === i));
			if (line >= 0) lines.push({ path, line, raw });
		}
	}
	const sum = (k: 'nextKept' | 'missing') => [...found.values()].reduce((n, f) => n + f[k], 0);
	return { changes, lines, nextKept: sum('nextKept'), missing: sum('missing') };
}

/** One task's new line and, if they are to change, its notes. */
export interface TaskEdit {
	ref: TaskRef;
	line: string;
	notes?: { wanted: NoteLine[]; /** The notes as the app last saw them. */ was: string; indent: string };
}

/** Rewrites several task lines (and their notes) in one transaction. */
export function editTasks(vault: VaultPort, edits: TaskEdit[], config: TasksConfig): Promise<FileChange[]> {
	const groups = new Map<string, TaskEdit[]>();
	for (const e of edits) groups.set(e.ref.path, [...(groups.get(e.ref.path) ?? []), e]);
	return runTransaction(
		vault,
		[...groups].map(([path, list]) => ({
			path,
			plan: (lines: string[]) =>
				list.flatMap((edit): Splice[] => {
					verify(lines, edit.ref);
					const at = edit.ref.line;
					const out: Splice[] = edit.line === edit.ref.raw ? [] : [{ start: at, remove: 1, insert: [edit.line] }];
					if (edit.notes) {
						if (notesText(lines, at, config) !== edit.notes.was) {
							throw new ConflictError(path, 'The notes under this task changed since your list was loaded. Nothing was changed.');
						}
						out.push(...noteSplices(lines, at, edit.notes.wanted, edit.notes.indent, config));
					}
					return out;
				}),
		})),
	);
}

/** Where to put a task in relation to another one in its note. */
export interface Position {
	where: 'before' | 'after' | 'under';
	ref: TaskRef;
}

/** The line to insert at and the indentation to use. "After" is after everything under the task; "under" is as its last child. */
function placement(lines: string[], position: Position, indent: string): { at: number; prefix: string } {
	verify(lines, position.ref);
	const own = linePrefix(position.ref.raw);
	const start = position.ref.line;
	if (position.where === 'before') return { at: start, prefix: own };
	const end = blockEnd(lines, start);
	if (position.where === 'after') return { at: end, prefix: own };
	const child = lines.slice(start + 1, end).find((l) => isListItem(l) && indentWidth(l) > indentWidth(position.ref.raw));
	return { at: end, prefix: child === undefined ? own + indent : linePrefix(child) };
}

const prefixed = (block: string[], prefix: string) => block.map((l) => (l === '' ? l : prefix + l));

/** Adds a task with its notes: next to `position`, or where `addTask` would put it. */
export function addTaskBlock(
	vault: VaultPort,
	line: string,
	notes: NoteLine[],
	destination: { projectPath: string | null } | { position: Position },
	layout: VaultLayout,
	config: TasksConfig,
	indent: string,
): Promise<FileChange[]> {
	const block = [line, ...noteLines(notes, '', indent, config)];
	if (!('position' in destination)) return addTask(vault, block.join('\n'), destination.projectPath, layout);
	const { position } = destination;
	return runTransaction(vault, [
		{
			path: position.ref.path,
			plan(lines) {
				const { at, prefix } = placement(lines, position, indent);
				return [{ start: at, remove: 0, insert: prefixed(block, prefix) }];
			},
		},
	]);
}

/** Moves tasks with their children next to another task, in the same note or another one. */
export async function moveTasksTo(vault: VaultPort, tasks: TaskRef[], position: Position, indent: string): Promise<FileChange[]> {
	const blocks = await readBlocks(vault, tasks);
	const path = position.ref.path;
	const inside = blocks.some((b) => b.ref.path === path && position.ref.line >= b.ref.line && position.ref.line < b.ref.line + b.lines.length);
	if (inside) throw new FieldError('position', 'A task can’t be moved next to or under itself.');
	const moved = blocks.flatMap((b) => dedent(b.lines, linePrefix(b.ref.raw)));
	const here = removeBlocks(blocks.filter((b) => b.ref.path === path))[0];
	return runTransaction(vault, [
		{
			path,
			plan(lines) {
				const { at, prefix } = placement(lines, position, indent);
				const splices = [{ start: at, remove: 0, insert: prefixed(moved, prefix) }, ...(here?.plan(lines) ?? [])];
				const after = applySplices(lines, splices).lines;
				return after.length === lines.length && after.every((l, i) => l === lines[i]) ? [] : splices;
			},
		},
		...removeBlocks(blocks.filter((b) => b.ref.path !== path)),
	]);
}

export interface ListHeading {
	level: number;
	title: string;
	line: number;
}

export async function listHeadings(vault: VaultPort, path: string): Promise<ListHeading[] | null> {
	const content = await vault.read(path);
	return content === null ? null : findHeadings(splitDoc(content).lines).map(({ level, title, line }) => ({ level, title, line }));
}

/** Adds plain text to the end of a note, or of a heading's section. In a list, it becomes the next item. */
export function appendToList(vault: VaultPort, path: string, text: string[], heading: ListHeading | null): Promise<FileChange[]> {
	return runTransaction(vault, [
		{
			path,
			plan(lines) {
				let from = 0;
				let to = lines.length;
				if (heading) {
					const all = findHeadings(lines);
					const same = all.filter((h) => h.level === heading.level && h.title === heading.title);
					const target = same.sort((a, b) => Math.abs(a.line - heading.line) - Math.abs(b.line - heading.line))[0];
					if (!target) throw new ConflictError(path, `The heading “${heading.title}” is no longer in that note. Nothing was changed.`);
					from = target.line + 1;
					to = all.find((h) => h.line > target.line && h.level <= target.level)?.line ?? lines.length;
				} else if (lines[0]?.trim() === '---') {
					const close = lines.findIndex((l, n) => n > 0 && l.trim() === '---');
					if (close > 0) from = close + 1;
				}
				let at = to;
				while (at > from && (lines[at - 1] as string).trim() === '') at--;
				// The bullet of the last top-level item, so the line joins the list it follows.
				let bullet = '';
				for (let i = at - 1; i >= from; i--) {
					const line = lines[i] as string;
					if (line.trim() === '' || /^#{1,6}\s/.test(line)) break;
					const m = /^([-*+] )(?:\[.\] )?/.exec(line);
					if (m) bullet = m[1] as string;
					if (m || !/^\s/.test(line)) break;
				}
				const block = text.map((l) => bullet + l);
				// Plain text straight under a paragraph would run on into it.
				const gap = at > from && bullet === '' && (lines[at - 1] as string).trim() !== '' ? [''] : [];
				const trailing = at === lines.length ? [''] : [];
				return [{ start: at, remove: 0, insert: [...gap, ...block, ...trailing] }];
			},
		},
	]);
}

/** Sets properties (YAML text, null to clear) in one or more notes, in one transaction. */
export function propertySteps(edits: Map<string, [key: string, value: string | null][]>): Step[] {
	return [...edits].flatMap(([path, list]) =>
		// One step each: two properties missing from the same block would insert at the same place.
		list.map(([key, value]) => ({
			path,
			plan(lines: string[]) {
				const splice = setFrontmatterValue(lines, key, value);
				return splice ? [splice] : [];
			},
		})),
	);
}

export function setProperties(vault: VaultPort, edits: Map<string, [key: string, value: string | null][]>): Promise<FileChange[]> {
	return runTransaction(vault, propertySteps(edits));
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
 * Moves tasks with their children under the destination's actions heading, or to the end of the Inbox.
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
	const inbox = destination === layout.inboxFile;
	return runTransaction(vault, [
		{
			path: destination,
			createIfMissing: inbox,
			plan: (lines) => [inbox ? appendAtEnd(lines, moved) : appendUnderHeading(lines, layout, 'actions', moved)],
		},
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
	/** Other changes to make with it, before the task is removed. */
	extra: Step[] = [],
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
	steps.push(...extra, ...removeBlocks([block]));
	return runTransaction(vault, steps);
}
