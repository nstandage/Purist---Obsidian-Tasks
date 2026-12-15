// Process Inbox: one task at a time, with a project search.

import type { ProcessAction } from '../data/keys';
import { remaining, skip, type Skipped } from '../data/processQueue';
import { inboxTasks } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import type { TaskItem } from '../data/types';
import type { Actions } from '../obsidian/actions';
import type { ProjectChoice } from '../obsidian/modals';
import type { Snapshot, TaskStore } from '../obsidian/store';

const identity = (task: TaskItem) => `${task.key}\n${task.raw}`;

export class ProcessState {
	snapshot: Snapshot = $state.raw() as Snapshot;
	skipped: Skipped = $state.raw(new Map());
	query = $state('');
	/** The row the user moved to. It can point past the end after the list shrinks; `highlighted` is the usable index. */
	private cursor = $state(0);
	busy = $state(false);
	private draft: { id: string; value: string } | null = $state.raw(null);

	queue: TaskItem[] = $derived.by(() =>
		remaining(inboxTasks(this.snapshot.tasks, this.settings()), this.skipped),
	);
	current: TaskItem | null = $derived(this.queue[0] ?? null);

	/** Matching projects, the one the task links to first, then "new". */
	choices: ProjectChoice[] = $derived.by(() => {
		const found = this.search(this.actions.pickableProjects(), this.query);
		const linked = this.current?.linkedProjects[0];
		if (!this.query.trim() && linked) {
			const project = this.snapshot.projects.get(linked);
			if (project) {
				const rest = found.filter((p) => p.path !== linked);
				found.splice(0, found.length, project, ...rest);
			}
		}
		return this.actions.canCreateProjects ? [...found, 'new' as const] : found;
	});

	get highlighted(): number {
		return Math.min(this.cursor, Math.max(0, this.choices.length - 1));
	}

	set highlighted(index: number) {
		this.cursor = index;
	}

	/** The title in the text box: what the user typed for this task, else its own. */
	get title(): string {
		const task = this.current;
		if (!task) return '';
		return this.draft?.id === identity(task) ? this.draft.value : task.text;
	}

	setTitle(value: string): void {
		if (this.current) this.draft = { id: identity(this.current), value };
	}

	get canCreateProjects(): boolean {
		return this.actions.canCreateProjects;
	}

	private readonly unsubscribe: () => void;

	constructor(
		store: TaskStore,
		private readonly actions: Actions,
		private readonly settings: () => PuristSettings,
		private readonly search: (
			projects: ReturnType<Actions['pickableProjects']>,
			query: string,
		) => ReturnType<Actions['pickableProjects']>,
	) {
		this.snapshot = store.snapshot;
		this.unsubscribe = store.subscribe((snapshot) => (this.snapshot = snapshot));
	}

	dispose(): void {
		this.unsubscribe();
	}

	type(query: string): void {
		this.query = query;
		this.cursor = 0;
	}

	highlight(delta: number): void {
		const last = this.choices.length - 1;
		this.cursor = Math.max(0, Math.min(last, this.highlighted + delta));
	}

	private next(): void {
		this.draft = null;
		this.query = '';
		this.cursor = 0;
	}

	private async guarded(work: () => Promise<boolean>): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			if (await work()) this.next();
		} finally {
			this.busy = false;
		}
	}

	/** Runs `work` with the inbox locked, like `guarded` but returning its result. */
	private async locked<T>(work: () => Promise<T>): Promise<T | undefined> {
		if (this.busy) return undefined;
		this.busy = true;
		try {
			return await work();
		} finally {
			this.busy = false;
		}
	}

	async perform(action: ProcessAction): Promise<void> {
		const task = this.current;
		if (!task || this.busy) return;
		const choice = this.choices[this.highlighted];
		const title = this.title;
		/** The title the user typed, or the task's own if blank. */
		const named = { ...task, text: title.trim() || task.text };
		switch (action) {
			case 'processMove':
				if (!choice) return;
				return this.guarded(async () => {
					// A new project is named from the typed title; nothing to rewrite in the line.
					if (choice === 'new') return this.actions.taskToProject(named);
					const renamed = await this.actions.retitle(task, title);
					return renamed ? this.actions.moveTo([renamed], choice.path) : false;
				});
			case 'processEditMove': {
				if (!choice) return;
				const renamed = await this.locked(() => this.actions.retitle(task, title));
				if (!renamed) return;
				const current = { ...task, ...renamed, text: named.text };
				// Not guarded while the modal is open: Esc there never answers.
				const edited = await this.actions.edit(current);
				if (!edited) return;
				// The project is named from the title as edited, not as typed before.
				const text = choice === 'new' ? ((await this.actions.titleAt(edited)) ?? current.text) : current.text;
				return this.guarded(() =>
					choice === 'new'
						? this.actions.taskToProject({ ...current, ...edited, text })
						: this.actions.moveTo([edited], choice.path),
				);
			}
			case 'processNewProject':
				return this.guarded(() => this.actions.taskToProject(named));
			case 'processAddToNewProject':
				return this.guarded(() =>
					this.actions.addToNewProject([task], async () => {
						const renamed = await this.actions.retitle(task, title);
						return renamed ? [renamed] : null;
					}),
				);
			case 'processSkip':
				this.skipped = skip(this.skipped, task);
				return this.next();
			case 'processComplete':
				return this.guarded(() => this.actions.complete([task]));
			case 'processCancel':
				return this.guarded(() => this.actions.cancel([task]));
			case 'processDelete':
				return this.guarded(() => this.actions.delete([task]));
		}
	}
}
