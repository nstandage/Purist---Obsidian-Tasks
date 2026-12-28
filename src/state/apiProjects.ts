// The API's project writes: create, change properties, rename and order. Properties go through
// `runTransaction`; making, renaming and trashing a whole note goes through Obsidian itself, by way of
// the functions passed in. No UI and no Obsidian here, so it can be tested with a fake vault.

import { ApiError } from '../data/apiTypes';
import { yamlText } from '../data/lines';
import { propertySteps, setProperties } from '../data/operations';
import { compareProjects, placeInOrder, projectDescendants } from '../data/projectOrder';
import { isLive } from '../data/selectors';
import type { PropertyNames, PuristSettings } from '../data/settings';
import { projectNameFrom } from '../data/taskLine';
import { validDay } from '../data/taskFields';
import { revert, type FileChange, type Step, type VaultPort } from '../data/transaction';
import type { Project } from '../data/types';
import type { ChangeHistory, HistoryEntry } from '../data/changeHistory';
import type { WriteQueue } from '../data/writeQueue';
import type { FreshData, WriteResult } from './apiWrites';
import { projectJson } from './apiSnapshot';

export interface ProjectDeps {
	vault: VaultPort;
	queue: WriteQueue;
	history: ChangeHistory;
	fresh: () => Promise<FreshData>;
	settle: (paths: string[]) => Promise<void>;
	settings: () => PuristSettings;
	projectCreationProblem: () => string | null;
	/** Creates the project note and returns its path. */
	createProject: (name: string, answers: { status: string; area: string }) => Promise<string>;
	/** Renames a note and updates every link to it, without asking. */
	rename: (from: string, to: string) => Promise<void>;
	/** Moves a note to the trash. */
	trash: (path: string) => Promise<void>;
	/** A note already at this path, whatever its capitals, or null. */
	existing: (path: string) => string | null;
	/** The text of a link to `path`, as Obsidian would write it in the note `from`. */
	linkText: (path: string, from: string) => string;
	pause?: (ms: number) => Promise<void>;
}

type Field = Exclude<keyof PropertyNames, 'ongoing'>;

export interface ProjectChanges {
	status?: string;
	start?: string | null;
	due?: string | null;
	sequential?: boolean;
	/** The area's name, or null for none. */
	area?: string | null;
	/** The parent project's path, or null for none. */
	parent?: string | null;
	order?: number | null;
}

/** Where to put a project among its siblings: next to one of them, or last. */
export type Place = { before: string } | { after: string } | { last: true };

const FIELDS: Field[] = ['status', 'start', 'due', 'sequential', 'area', 'parent', 'order'];

export function parseProjectChanges(value: unknown): ProjectChanges {
	if (value === undefined || value === null) return {};
	if (typeof value !== 'object') throw new ApiError('bad_request', 'changes must be an object.');
	const v = value as Record<string, unknown>;
	const bad = (field: string, why: string) => new ApiError('invalid_project', `${field} ${why}`, { field });
	for (const key of Object.keys(v)) if (!(FIELDS as string[]).includes(key)) throw bad(key, 'is not a project property.');
	if (v.status !== undefined && (typeof v.status !== 'string' || !v.status.trim())) throw bad('status', 'must be text.');
	for (const f of ['start', 'due'] as const) {
		if (v[f] !== undefined && v[f] !== null && (typeof v[f] !== 'string' || !validDay(v[f]))) throw bad(f, 'must be a real date as YYYY-MM-DD.');
	}
	if (v.sequential !== undefined && typeof v.sequential !== 'boolean') throw bad('sequential', 'must be true or false.');
	for (const f of ['area', 'parent'] as const) {
		if (v[f] !== undefined && v[f] !== null && (typeof v[f] !== 'string' || /[\r\n]/.test(v[f]))) throw bad(f, 'must be text or null.');
	}
	if (v.order !== undefined && v.order !== null && !Number.isFinite(v.order)) throw bad('order', 'must be a number or null.');
	const out = { ...v } as ProjectChanges;
	if (typeof out.status === 'string') out.status = out.status.trim();
	for (const f of ['area', 'parent'] as const) if (typeof out[f] === 'string') out[f] = (out[f] as string).trim() || null;
	return out;
}

function parsePlace(value: unknown): Place | null {
	if (value === undefined || value === null) return null;
	const v = value as { before?: unknown; after?: unknown; last?: unknown };
	if (typeof v.before === 'string') return { before: v.before };
	if (typeof v.after === 'string') return { after: v.after };
	if (v.last === true) return { last: true };
	throw new ApiError('bad_request', 'place needs before, after or last.');
}

type Edits = Map<string, [key: string, value: string | null][]>;

export class ApiProjects {
	constructor(private readonly d: ProjectDeps) {}

	/** Creates a project from the template, with the template's questions already answered. Never asks anything. */
	create(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { name?: unknown; place?: unknown } & Record<string, unknown>;
		const name = this.name(p.name);
		const { name: _name, place: rawPlace, ...rest } = p;
		const place = parsePlace(rawPlace);
		const changes = parseProjectChanges(rest);
		return this.d.queue.run(async () => {
			const problem = this.d.projectCreationProblem();
			if (problem) throw new ApiError('project_creation_not_ready', problem);
			const settings = this.d.settings();
			const fresh = await this.d.fresh();
			const parent = changes.parent ? this.project(changes.parent, fresh, 'The parent project no longer exists.') : null;
			const area = changes.area === undefined ? (parent?.area ?? null) : changes.area;
			this.checkPlace(place, fresh, area, parent?.path ?? null, null);
			const status = changes.status ?? settings.activeStatus;
			const path = await this.d.createProject(name, { status, area: area ?? '' });

			let written: FileChange[];
			try {
				const made: Project = { path, name, status, area, parentPath: parent?.path ?? null, sequential: false, ongoing: false, start: null, due: null, order: null };
				const edits: Edits = new Map();
				const { status: _status, area: _area, ...own } = changes;
				this.addEdits(edits, path, own, fresh);
				// A template writes an empty link when there is no area.
				if (area === null) this.edit(edits, path, 'area', null);
				this.addOrder(edits, made, place, fresh);
				written = await setProperties(this.d.vault, edits);
			} catch (error) {
				throw new ApiError('project_setup_failed', `The project note “${path}” was created, but its properties could not all be set. It was left in place.`, {
					note: path,
					cause: error instanceof Error ? error.message : String(error),
				});
			}
			await this.settled([path, ...written.map((c) => c.path)], path, { status });
			const content = (await this.d.vault.read(path)) ?? '';
			const others = written.filter((c) => c.path !== path);
			const entry = this.d.history.add('New project', device, others, null, { type: 'created', path, content });
			return this.result(entry.id, 'New project', path, null);
		});
	}

	/** Changes a project's properties, and its place among its siblings. */
	update(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { path?: unknown; changes?: unknown; place?: unknown };
		const path = this.path(p.path);
		const asked = parseProjectChanges(p.changes);
		const place = parsePlace(p.place);
		if (!Object.keys(asked).length && !place) throw new ApiError('bad_request', 'changes is required.');
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			const project = this.project(path, fresh);
			const changes = { ...asked };
			const below = projectDescendants(path, fresh.projects.values());
			if (changes.parent) {
				const parent = this.project(changes.parent, fresh, 'The parent project no longer exists.');
				if (parent.path === path || below.some((d) => d.path === parent.path)) {
					throw new ApiError('invalid_project', 'A project can’t be put under itself or one of its own sub-projects. Nothing was changed.', { field: 'parent' });
				}
				// A sub-project belongs to its parent's area.
				if (changes.area === undefined) changes.area = parent.area;
			}
			const edits: Edits = new Map();
			this.addEdits(edits, path, changes, fresh, project);
			if (changes.area !== undefined && changes.area !== project.area) {
				for (const d of below) if (d.area !== changes.area) this.addEdits(edits, d.path, { area: changes.area }, fresh, d);
			}
			const moved: Project = {
				...project,
				area: changes.area === undefined ? project.area : changes.area,
				parentPath: changes.parent === undefined ? project.parentPath : changes.parent,
			};
			this.checkPlace(place, fresh, moved.area, moved.parentPath, path);
			this.addOrder(edits, moved, place, fresh);
			const label = this.label(asked, place);
			const changed = await setProperties(this.d.vault, edits);
			if (!changed.length) return { changeId: null, label, task: null, message: 'Nothing needed to change.', project: projectJson(project, this.d.settings()) };
			await this.settled(changed.map((c) => c.path), path, changes);
			const entry = this.d.history.add(label, device, changed);
			return this.result(entry.id, label, path, null);
		});
	}

	/** Renames a project's note. Obsidian updates the links to it, including other projects' `parent`. */
	rename(params: unknown, device: string): Promise<WriteResult> {
		const p = (params ?? {}) as { path?: unknown; name?: unknown };
		const path = this.path(p.path);
		const name = this.name(p.name);
		return this.d.queue.run(async () => {
			const fresh = await this.d.fresh();
			this.project(path, fresh);
			const to = `${path.slice(0, path.lastIndexOf('/') + 1)}${name}.md`;
			if (to === path) return { changeId: null, label: 'Rename project', task: null, message: 'Nothing needed to change.', projectPath: path };
			await this.renameNote(path, to);
			const entry = this.d.history.add('Rename project', device, [], null, { type: 'renamed', from: path, to });
			return this.result(entry.id, 'Rename project', to, null);
		});
	}

	/** Undoes what `HistoryEntry.note` records. The lines of the entry are put back too. */
	async undoNote(entry: HistoryEntry): Promise<string[]> {
		const note = entry.note;
		if (!note) return [];
		if (note.type === 'created') {
			const now = await this.d.vault.read(note.path);
			if (now === null) throw new ApiError('conflict', `“${note.path}” no longer exists, so there is nothing to undo.`, { reason: 'not_found', candidates: [] });
			if (now !== note.content) {
				throw new ApiError('conflict', `“${note.path}” has been changed since it was created, so it was left alone. Delete it in Obsidian if you don’t want it.`, { reason: 'copies_changed', candidates: [] });
			}
			await revert(this.d.vault, entry.changes);
			await this.d.trash(note.path);
			return entry.changes.map((c) => c.path);
		}
		if ((await this.d.vault.read(note.to)) === null) {
			throw new ApiError('conflict', `“${note.to}” no longer exists, so it can’t be renamed back.`, { reason: 'not_found', candidates: [] });
		}
		await this.renameNote(note.to, note.from);
		return [note.from];
	}

	/** Steps that set a new project's properties, for `tasks.toProject`. */
	newProjectSteps(path: string, changes: ProjectChanges, fresh: FreshData): Step[] {
		const edits: Edits = new Map();
		this.addEdits(edits, path, changes, fresh);
		return propertySteps(edits);
	}

	// ---- shared steps ----

	private async renameNote(from: string, to: string): Promise<void> {
		const clash = this.d.existing(to);
		// The same note under new capitals is not a clash.
		if (clash !== null && clash !== from) throw new ApiError('project_exists', `“${clash}” already exists. Nothing was changed.`, { note: clash });
		await this.d.rename(from, to);
		if ((await this.d.vault.read(to)) === null) throw new ApiError('outcome_unknown', `Obsidian did not finish renaming “${from}”. Check the note before trying again.`);
		this.d.history.renamed(from, to);
		await this.settled([to], to, {});
	}

	private name(value: unknown): string {
		const name = typeof value === 'string' ? projectNameFrom(value) : '';
		if (!name) throw new ApiError('bad_request', 'A project needs a name.');
		return name;
	}

	private path(value: unknown): string {
		if (typeof value !== 'string' || !value) throw new ApiError('bad_request', 'path is required.');
		return value;
	}

	private project(path: string, fresh: FreshData, message = 'That project no longer exists.'): Project {
		const found = fresh.projects.get(path);
		if (!found) throw new ApiError('not_found', message);
		return found;
	}

	private label(changes: ProjectChanges, place: Place | null): string {
		const fields = Object.keys(changes);
		if (place) return 'Move project';
		return fields.length === 1 ? `Change ${fields[0]}` : 'Change project';
	}

	private edit(edits: Edits, path: string, field: Field, value: string | null): void {
		const key = this.d.settings().properties[field].trim();
		if (!key) throw new ApiError('invalid_project', `The ${field} property has no name in Purist’s settings, so it can’t be changed.`, { field });
		edits.set(path, [...(edits.get(path) ?? []).filter(([k]) => k !== key), [key, value]]);
	}

	/** Adds the properties that differ from what the note has. */
	private addEdits(edits: Edits, path: string, c: ProjectChanges, fresh: FreshData, now?: Project): void {
		if (c.status !== undefined && c.status !== now?.status) this.edit(edits, path, 'status', yamlText(c.status));
		for (const f of ['start', 'due'] as const) {
			const value = c[f];
			if (value !== undefined && (value === null || !now || value !== now[f])) this.edit(edits, path, f, value);
		}
		if (c.sequential !== undefined && c.sequential !== now?.sequential) this.edit(edits, path, 'sequential', String(c.sequential));
		if (c.area !== undefined && (!now || c.area !== now.area)) this.edit(edits, path, 'area', c.area === null ? null : yamlText(this.areaText(c.area, fresh)));
		if (c.parent !== undefined && (!now || c.parent !== now.parentPath)) {
			if (c.parent !== null) this.project(c.parent, fresh, 'The parent project no longer exists.');
			this.edit(edits, path, 'parent', c.parent === null ? null : yamlText(`[[${this.d.linkText(c.parent, path)}]]`));
		}
		if (c.order !== undefined && (!now || c.order !== (now.order ?? null))) this.edit(edits, path, 'order', c.order === null ? null : String(c.order));
	}

	/** The area as other projects write it, so a link stays the same link. */
	private areaText(area: string, fresh: FreshData): string {
		const all = [...fresh.projects.values()].filter((p) => p.areaRaw && p.area);
		const same = all.find((p) => p.area === area);
		if (same) return same.areaRaw as string;
		const plain = all.length > 0 && all.every((p) => !(p.areaRaw as string).startsWith('[['));
		return plain ? area : `[[${area}]]`;
	}

	/** The listed projects that share an area and a parent, in order, without `path` itself. */
	private siblings(area: string | null, parent: string | null, path: string | null, fresh: FreshData): Project[] {
		const settings = this.d.settings();
		const inArea = [...fresh.projects.values()].filter((p) => isLive(p, settings) && p.area === area);
		const paths = new Set(inArea.map((p) => p.path));
		// A parent in another area, or not listed, does not count: the sidebar shows such a project at the top.
		const level = (p: string | null) => (p !== null && paths.has(p) ? p : null);
		return inArea.filter((p) => p.path !== path && level(p.parentPath) === level(parent)).sort(compareProjects);
	}

	private checkPlace(place: Place | null, fresh: FreshData, area: string | null, parent: string | null, path: string | null): void {
		if (!place || 'last' in place) return;
		const beside = 'before' in place ? place.before : place.after;
		if (!this.siblings(area, parent, path, fresh).some((p) => p.path === beside)) {
			throw new ApiError('invalid_project', 'The project to put this one next to is not in the same place any more. Nothing was changed.', { field: 'place' });
		}
	}

	private addOrder(edits: Edits, project: Project, place: Place | null, fresh: FreshData): void {
		if (!place) return;
		const siblings = this.siblings(project.area, project.parentPath, project.path, fresh);
		const index =
			'last' in place
				? siblings.length
				: 'before' in place
					? siblings.findIndex((p) => p.path === place.before)
					: siblings.findIndex((p) => p.path === place.after) + 1;
		for (const [path, order] of placeInOrder(siblings, project.path, index)) this.edit(edits, path, 'order', String(order));
	}

	/** Waits (briefly) until Obsidian has re-read the note, so the next change starts from what was written. */
	private async settled(paths: string[], path: string, wanted: ProjectChanges): Promise<void> {
		const pause = this.d.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
		await this.d.settle(paths);
		const { order: _order, ...fields } = wanted;
		for (let attempt = 0; attempt < 5; attempt++) {
			const now = (await this.d.fresh()).projects.get(path);
			const { parent, ...rest } = fields;
			const agrees = now && (parent === undefined || now.parentPath === parent) && Object.entries(rest).every(([k, v]) => now[k as 'status'] === v);
			if (agrees) return;
			await pause(200);
		}
	}

	private async result(changeId: string, label: string, path: string, message: string | null): Promise<WriteResult> {
		const now = (await this.d.fresh()).projects.get(path);
		return { changeId, label, task: null, message, projectPath: path, project: now ? projectJson(now, this.d.settings()) : null };
	}
}
