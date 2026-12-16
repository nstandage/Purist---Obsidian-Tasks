// PuristApi: every operation the server can ask for, with no UI. Milestone 0
// has only the reads needed to prove the connection.

import type { App } from 'obsidian';
import { ApiError } from '../data/apiTypes';
import { buildSnapshot } from '../state/apiSnapshot';
import type { PuristSettings } from '../data/settings';
import type { TaskStore } from './store';
import { pluginById, TASKS_ID, tasksStatus } from './tasksPlugin';

function localToday(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class PuristApi {
	constructor(
		private readonly app: App,
		private readonly store: TaskStore,
		private readonly settings: () => PuristSettings,
		private readonly version: string,
	) {}

	call(method: string, _params: unknown): Promise<unknown> | unknown {
		switch (method) {
			case 'status':
				return this.status();
			case 'snapshot':
				return this.snapshot();
		}
		throw new ApiError('internal', `Unknown method ${method}.`);
	}

	status(): unknown {
		const tasks = tasksStatus(this.app);
		const plugin = pluginById(this.app, TASKS_ID);
		return {
			purist: { version: this.version },
			tasks: { version: plugin?.manifest.version ?? null, ok: tasks.ok, problem: tasks.ok ? null : tasks.problem },
			indexing: this.store.snapshot.indexing,
			today: localToday(),
		};
	}

	/** Everything the apps show, from one fresh read. */
	async snapshot(): Promise<unknown> {
		const snap = await this.store.readFresh();
		return buildSnapshot({
			tasks: snap.tasks,
			projects: snap.projects,
			config: snap.config,
			settings: this.settings(),
			today: localToday(),
			runQuery: (query) => this.store.runQuery(query),
		});
	}
}
