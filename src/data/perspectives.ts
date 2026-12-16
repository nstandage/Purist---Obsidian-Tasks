// Creating, replacing and deleting perspectives. Shared by the modal and the API
// so both follow the same rules. Pure.

import { ApiError } from './apiTypes';
import { sameFavorite } from './favorites';
import { GROUP_BY_OPTIONS } from './settings';
import type { Favorite, GroupBy, Perspective } from './types';

export interface PerspectiveInput {
	name: string;
	icon?: string;
	query: string;
	groupBy?: string;
	onlyAvailable?: boolean;
}

/** A short hash of a perspective's contents (cyrb53). Apps send it back as If-Match. */
export function revisionOf(p: Omit<Perspective, 'id'> & { id?: string }): string {
	const text = JSON.stringify([p.name, p.icon, p.query, p.groupBy, p.onlyAvailable]);
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export const withRevision = (p: Perspective) => ({ ...p, revision: revisionOf(p) });

/** Checks the shape of an API request. Query errors are checked separately, against Tasks. */
export function cleanInput(value: unknown): Omit<Perspective, 'id'> {
	const v = value as Partial<PerspectiveInput> | null;
	if (!v || typeof v !== 'object') throw new ApiError('bad_request', 'The perspective is missing.');
	if (typeof v.name !== 'string' || !v.name.trim()) throw new ApiError('bad_request', 'A perspective needs a name.');
	if (typeof v.query !== 'string') throw new ApiError('bad_request', 'A perspective needs a query.');
	const groupBy = v.groupBy === undefined || v.groupBy === '' ? 'none' : v.groupBy;
	if (typeof groupBy !== 'string' || !(groupBy in GROUP_BY_OPTIONS)) {
		throw new ApiError('bad_request', `groupBy must be one of ${Object.keys(GROUP_BY_OPTIONS).join(', ')}.`);
	}
	if (v.onlyAvailable !== undefined && typeof v.onlyAvailable !== 'boolean') {
		throw new ApiError('bad_request', 'onlyAvailable must be true or false.');
	}
	if (v.icon !== undefined && typeof v.icon !== 'string') throw new ApiError('bad_request', 'icon must be text.');
	return {
		name: v.name.trim(),
		icon: v.icon?.trim() || 'layers',
		query: v.query,
		groupBy: groupBy as GroupBy,
		onlyAvailable: v.onlyAvailable === true,
	};
}

/** Adds or replaces one perspective by id, keeping its place in the list. */
export function savePerspective(list: Perspective[], saved: Perspective): Perspective[] {
	const at = list.findIndex((p) => p.id === saved.id);
	if (at < 0) return [...list, { ...saved }];
	return list.map((p, i) => (i === at ? { ...saved } : p));
}

/** Removes a perspective, and its entry under Favorites. */
export function removePerspective(
	list: Perspective[],
	favorites: Favorite[],
	id: string,
): { perspectives: Perspective[]; favorites: Favorite[] } {
	const gone: Favorite = { type: 'perspective', id };
	return {
		perspectives: list.filter((p) => p.id !== id),
		favorites: favorites.filter((f) => !sameFavorite(f, gone)),
	};
}

/**
 * The perspective to change, checked against the revision the app last saw.
 * Throws `not_found`, or `perspective_changed` with the current version.
 */
export function findForChange(list: Perspective[], id: string, ifMatch: string): Perspective {
	const found = list.find((p) => p.id === id);
	if (!found) throw new ApiError('not_found', 'That perspective no longer exists.');
	if (revisionOf(found) !== ifMatch) {
		throw new ApiError('perspective_changed', 'This perspective was changed somewhere else. Nothing was changed.', {
			current: withRevision(found),
		});
	}
	return found;
}

export function newPerspectiveId(now = Date.now(), random = Math.random()): string {
	return `p-${now.toString(36)}${Math.floor(random * 1296).toString(36).padStart(2, '0')}`;
}
