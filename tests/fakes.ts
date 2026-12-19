import { DEFAULT_SETTINGS } from '../src/data/settings';
import type { VaultPort } from '../src/data/transaction';
import { DEFAULT_TASKS_CONFIG, type TaskItem, type TaskRef, type TasksConfig, type VaultLayout } from '../src/data/types';

export class FakeVault implements VaultPort {
	files = new Map<string, string>();
	writes: string[] = [];
	/** Runs just before a `process` call, to simulate an outside change. */
	beforeProcess: ((path: string) => void) | null = null;

	constructor(files: Record<string, string> = {}) {
		for (const [path, content] of Object.entries(files)) this.files.set(path, content);
	}

	async read(path: string): Promise<string | null> {
		return this.files.get(path) ?? null;
	}

	async process(path: string, fn: (content: string) => string): Promise<void> {
		this.beforeProcess?.(path);
		const before = this.files.get(path);
		if (before === undefined) throw new Error(`missing ${path}`);
		const after = fn(before);
		if (after !== before) {
			this.files.set(path, after);
			this.writes.push(path);
		}
	}

	async create(path: string, content: string): Promise<void> {
		this.files.set(path, content);
	}

	get(path: string): string {
		return this.files.get(path) as string;
	}

	/** The ref for the nth line equal to `raw`. */
	ref(path: string, raw: string, nth = 0): TaskRef {
		const lines = this.get(path).split(/\r?\n/);
		let seen = 0;
		for (let line = 0; line < lines.length; line++) {
			if (lines[line] === raw && seen++ === nth) return { path, line, raw };
		}
		throw new Error(`no line ${raw} in ${path}`);
	}
}

export const config: TasksConfig = { ...DEFAULT_TASKS_CONFIG, globalFilter: '#task' };
export const layout: VaultLayout = DEFAULT_SETTINGS;
export const TODAY = '2026-12-10';

/** Behaves like `executeToggleTaskDoneCommand`, including recurrence. */
export function fakeToggle(line: string): string {
	if (line.includes('🏁 delete')) return '';
	const done = `${line.replace(/\[[ /]\]/, '[x]')} ✅ ${TODAY}`;
	return line.includes('🔁') ? `${line}\n${done}` : done;
}

export function task(overrides: Partial<TaskItem> & { path?: string; line?: number } = {}): TaskItem {
	const path = overrides.path ?? '6. Lists/Inbox.md';
	const line = overrides.line ?? 0;
	const base: TaskItem = {
		key: `${path}:${line}`,
		path,
		line,
		raw: '- [ ] #task thing',
		text: 'thing',
		statusSymbol: ' ',
		statusType: 'TODO',
		due: null,
		start: null,
		scheduled: null,
		priority: 3,
		tags: [],
		id: '',
		dependsOn: [],
		recurrence: '',
		blocked: false,
		linkedProjects: [],
		children: [],
		parentKey: null,
		effectiveDue: null,
		effectiveStart: null,
		dueConflict: false,
		...overrides,
	};
	// Without a parent, the effective dates are the task's own.
	return {
		...base,
		effectiveDue: overrides.effectiveDue === undefined ? base.due : overrides.effectiveDue,
		effectiveStart: overrides.effectiveStart === undefined ? base.start : overrides.effectiveStart,
	};
}
