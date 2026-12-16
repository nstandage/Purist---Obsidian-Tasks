// PuristApi: every operation the server can ask for, with no UI. Milestone 0
// has only the reads needed to prove the connection.

import type { App } from 'obsidian';
import { ApiError } from '../data/apiTypes';
import { buildContent } from '../state/content';
import type { PuristSettings } from '../data/settings';
import type { TaskStore } from './store';
import { pluginById, TASKS_ID, tasksStatus } from './tasksPlugin';

const READ_WAIT_MS = 10_000;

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

	call(method: string, params: unknown): Promise<unknown> | unknown {
		switch (method) {
			case 'status':
				return this.status();
			case 'snapshot':
				return this.snapshot();
			case 'probe.big':
				return this.big(params);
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

	/** Milestone 0: the Inbox view only. Replaced by the full snapshot in milestone 1. */
	async snapshot(): Promise<unknown> {
		// With no Purist tab open nothing else refreshes the store, so read afresh.
		// (Milestone 1's readFresh also waits for nested lines.)
		this.store.refresh();
		await this.ready();
		const snap = this.store.snapshot;
		const content = buildContent({
			route: { type: 'inbox' },
			tasks: snap.tasks,
			projects: snap.projects,
			config: snap.config,
			settings: this.settings(),
			today: localToday(),
			runQuery: (query) => this.store.runQuery(query),
		});
		return {
			schema: 0,
			today: localToday(),
			views: {
				inbox: {
					title: content.title,
					empty: content.empty,
					error: content.error,
					sections: content.sections.map((s) => ({
						key: s.key,
						title: s.title,
						rows: s.rows.map((r) => ({ path: r.path, line: r.line, raw: r.raw, text: r.task.text, depth: r.depth })),
					})),
				},
			},
		};
	}

	/** Milestone 0 only: a large answer with emoji, to check big responses survive. Remove in milestone 1. */
	big(params: unknown): unknown {
		const kb = Math.min(Number((params as { kb?: unknown } | null)?.kb ?? 1100), 8000);
		return { text: '😀é ünï '.repeat(Math.ceil((kb * 1024) / 12)) };
	}

	/** Waits until Tasks has read the vault. An empty vault must not look like one still indexing. */
	private async ready(): Promise<void> {
		const end = Date.now() + READ_WAIT_MS;
		for (;;) {
			const status = tasksStatus(this.app);
			if (!status.ok) throw new ApiError('obsidian_unavailable', status.problem);
			if (!this.store.snapshot.indexing) return;
			if (Date.now() > end) throw new ApiError('obsidian_unavailable', 'Tasks is still reading the vault. Try again shortly.');
			await new Promise((resolve) => window.setTimeout(resolve, 100));
		}
	}
}
