// The API's perspective methods. Perspectives are part of Purist's settings, which also saves them
// to the perspectives note (`data/sharedLists.ts`). Undo does not cover them.

import { ApiError } from '../data/apiTypes';
import {
	cleanInput,
	findForChange,
	newPerspectiveId,
	removePerspective,
	savePerspective,
	withRevision,
} from '../data/perspectives';
import type { PuristSettings } from '../data/settings';
import type { TaskItem } from '../data/types';
import type { WriteQueue } from '../data/writeQueue';

export interface PerspectiveDeps {
	/** The current settings object (it is replaced when settings arrive from another device). */
	settings: () => PuristSettings;
	save: () => Promise<void>;
	queue: WriteQueue;
	/** Waits until Tasks has read the vault (`TaskStore.readFresh`). */
	ready: () => Promise<void>;
	runQuery: (query: string) => { tasks: TaskItem[]; error: string | null };
}

const result = (label: string, perspective: unknown, message: string | null = null) => ({
	changeId: null,
	label,
	task: null,
	message,
	perspective,
});

export class ApiPerspectives {
	constructor(private readonly d: PerspectiveDeps) {}

	async preview(params: unknown): Promise<{ count: number; error: string | null }> {
		const query = (params as { query?: unknown } | null)?.query;
		if (typeof query !== 'string') throw new ApiError('bad_request', 'query is required.');
		await this.d.ready();
		const r = this.d.runQuery(query);
		return { count: r.error === null ? r.tasks.length : 0, error: r.error };
	}

	create(params: unknown): Promise<unknown> {
		const input = cleanInput((params as { perspective?: unknown } | null)?.perspective);
		return this.d.queue.run(async () => {
			await this.checkQuery(input.query);
			const settings = this.d.settings();
			const perspective = { id: this.freshId(), ...input };
			settings.perspectives = savePerspective(settings.perspectives, perspective);
			await this.d.save();
			return result('Create perspective', withRevision(perspective));
		});
	}

	update(params: unknown): Promise<unknown> {
		const { id, ifMatch, input } = this.target(params, true);
		return this.d.queue.run(async () => {
			const settings = this.d.settings();
			const current = findForChange(settings.perspectives, id, ifMatch);
			await this.checkQuery(input!.query);
			const perspective = { id: current.id, ...input! };
			settings.perspectives = savePerspective(settings.perspectives, perspective);
			await this.d.save();
			return result('Edit perspective', withRevision(perspective));
		});
	}

	delete(params: unknown): Promise<unknown> {
		const { id, ifMatch } = this.target(params, false);
		return this.d.queue.run(async () => {
			const settings = this.d.settings();
			findForChange(settings.perspectives, id, ifMatch);
			const next = removePerspective(settings.perspectives, settings.favorites, id);
			settings.perspectives = next.perspectives;
			settings.favorites = next.favorites;
			await this.d.save();
			return result('Delete perspective', null, 'Deleting a perspective can’t be undone.');
		});
	}

	private target(params: unknown, withInput: boolean) {
		const p = (params ?? {}) as { id?: unknown; ifMatch?: unknown; perspective?: unknown };
		if (typeof p.id !== 'string' || !p.id) throw new ApiError('bad_request', 'A perspective id is required.');
		if (typeof p.ifMatch !== 'string' || !p.ifMatch) throw new ApiError('bad_request', 'An If-Match revision is required.');
		return { id: p.id, ifMatch: p.ifMatch, input: withInput ? cleanInput(p.perspective) : null };
	}

	/** A query that returns an error is refused. */
	private async checkQuery(query: string): Promise<void> {
		await this.d.ready();
		const r = this.d.runQuery(query);
		if (r.error !== null) throw new ApiError('invalid_query', `Tasks can’t read this query: ${r.error}`, { error: r.error });
	}

	private freshId(): string {
		const existing = new Set(this.d.settings().perspectives.map((p) => p.id));
		let id = newPerspectiveId();
		while (existing.has(id)) id = newPerspectiveId();
		return id;
	}
}
