// Process Inbox: one task at a time, with a project search.

import type { ProcessAction } from '../data/keys';
import { remaining, skip, type Skipped } from '../data/processQueue';
import { inboxTasks } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import type { TaskItem } from '../data/types';
import type { Actions } from '../obsidian/actions';
import type { ProjectChoice } from '../obsidian/modals';
import type { Snapshot, TaskStore } from '../obsidian/store';

export class ProcessState {
	snapshot: Snapshot = $state.raw() as Snapshot;
	skipped: Skipped = $state.raw(new Map());
	query = $state('');
	highlighted = $state(0);
	busy = $state(false);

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
		this.highlighted = 0;
	}

	highlight(delta: number): void {
		const last = this.choices.length - 1;
		this.highlighted = Math.max(0, Math.min(last, this.highlighted + delta));
	}

	private next(): void {
		this.query = '';
		this.highlighted = 0;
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

	async perform(action: ProcessAction): Promise<void> {
		const task = this.current;
		if (!task || this.busy) return;
		const choice = this.choices[this.highlighted];
		switch (action) {
			case 'processMove':
				if (!choice) return;
				return this.guarded(() =>
					choice === 'new' ? this.actions.taskToProject(task) : this.actions.moveTo([task], choice.path),
				);
			case 'processEditMove': {
				if (!choice) return;
				// Not guarded while the modal is open: Esc there never answers.
				const edited = await this.actions.edit(task);
				if (!edited) return;
				return this.guarded(() =>
					choice === 'new'
						? this.actions.taskToProject({ ...task, ...edited })
						: this.actions.moveTo([edited], choice.path),
				);
			}
			case 'processNewProject':
				return this.guarded(() => this.actions.taskToProject(task));
			case 'processSkip':
				this.skipped = skip(this.skipped, task);
				return this.next();
			case 'processComplete':
				return this.guarded(() => this.actions.complete([task]));
			case 'processCancel':
				return this.guarded(() => this.actions.cancel([task]));
		}
	}
}
