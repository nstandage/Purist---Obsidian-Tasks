// The order of projects among their siblings, kept in a note property. Projects with an order come
// first, by number; the rest follow alphabetically.

import type { Project } from './types';

export const ORDER_GAP = 10;

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function compareProjects(a: Project, b: Project): number {
	const x = a.order ?? null;
	const y = b.order ?? null;
	if (x !== null && y !== null && x !== y) return x - y;
	if ((x === null) !== (y === null)) return x === null ? 1 : -1;
	return byName(a.name, b.name);
}

/** A project and everything under it, at any depth, whatever its status. */
export function projectDescendants(path: string, projects: Iterable<Project>): Project[] {
	const all = [...projects];
	const found = new Map<string, Project>();
	const visit = (parent: string) => {
		for (const p of all) {
			if (p.parentPath !== parent || p.path === path || found.has(p.path)) continue;
			found.set(p.path, p);
			visit(p.path);
		}
	};
	visit(path);
	return [...found.values()];
}

/**
 * The order numbers to write so that `path` stands at `index` among `siblings` (already sorted,
 * without `path`). Usually only its own; the others are renumbered, with gaps, when there is no room.
 */
export function placeInOrder(siblings: Project[], path: string, index: number): Map<string, number> {
	const at = Math.max(0, Math.min(index, siblings.length));
	const before = siblings[at - 1];
	const after = siblings[at];
	const low = before ? (before.order ?? null) : null;
	const high = after?.order ?? null;
	if (!before || low !== null) {
		const from = before ? (low as number) : null;
		if (high === null) return new Map([[path, from === null ? ORDER_GAP : Math.floor(from) + ORDER_GAP]]);
		const room = from === null ? high - ORDER_GAP : Math.floor((from + high) / 2);
		if (room < high && (from === null || room > from)) return new Map([[path, room]]);
	}
	// No room, or the project before has no number yet: number everything up to here, and all that had one.
	const lineup = [...siblings.slice(0, at).map((p) => p.path), path, ...siblings.slice(at).filter((p) => (p.order ?? null) !== null).map((p) => p.path)];
	const now = new Map(siblings.map((p) => [p.path, p.order ?? null]));
	const out = new Map<string, number>();
	lineup.forEach((p, i) => {
		const order = (i + 1) * ORDER_GAP;
		if (now.get(p) !== order) out.set(p, order);
	});
	return out;
}
