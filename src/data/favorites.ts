// Sidebar favorites: shortcuts to a project, a tag or a perspective.

import { tagName, tasksWithTag } from './selectors';
import type { Favorite, Perspective, Project, TaskItem, VaultLayout } from './types';

export function sameFavorite(a: Favorite, b: Favorite): boolean {
	switch (a.type) {
		case 'project':
			return b.type === 'project' && a.path === b.path;
		case 'perspective':
			return b.type === 'perspective' && a.id === b.id;
		case 'tag':
			// Tags are not case sensitive.
			return b.type === 'tag' && a.tag.toLowerCase() === b.tag.toLowerCase();
	}
}

export function isFavorite(list: Favorite[], favorite: Favorite): boolean {
	return list.some((f) => sameFavorite(f, favorite));
}

/** Adds the favorite at the end, or removes it if it is already there. */
export function toggleFavorite(list: Favorite[], favorite: Favorite): Favorite[] {
	return isFavorite(list, favorite) ? list.filter((f) => !sameFavorite(f, favorite)) : [...list, favorite];
}

/** A project note, or a folder holding it, was renamed or moved: keep pointing at it. */
export function renameFavoriteProject(list: Favorite[], from: string, to: string): Favorite[] {
	return list.map((f) => {
		if (f.type !== 'project') return f;
		if (f.path === from) return { ...f, path: to };
		return f.path.startsWith(`${from}/`) ? { ...f, path: to + f.path.slice(from.length) } : f;
	});
}

/** A stable key for lists. */
export function favoriteKey(f: Favorite): string {
	return f.type === 'project' ? `project:${f.path}` : f.type === 'tag' ? `tag:${f.tag.toLowerCase()}` : `perspective:${f.id}`;
}

export interface FavoriteEntry {
	favorite: Favorite;
	name: string;
	icon: string;
	count: number;
}

/** What the sidebar lists, in the order added. Projects and perspectives that no longer exist are left out. */
export function resolveFavorites(
	list: Favorite[],
	from: {
		projects: Map<string, Project>;
		perspectives: Perspective[];
		tasks: TaskItem[];
		tagsParent: string;
		layout: VaultLayout;
	},
): FavoriteEntry[] {
	const entries: FavoriteEntry[] = [];
	for (const favorite of list) {
		switch (favorite.type) {
			case 'project': {
				const project = from.projects.get(favorite.path);
				if (project) entries.push({ favorite, name: project.name, icon: 'folder', count: 0 });
				break;
			}
			case 'perspective': {
				const perspective = from.perspectives.find((p) => p.id === favorite.id);
				if (perspective) entries.push({ favorite, name: perspective.name, icon: perspective.icon, count: 0 });
				break;
			}
			case 'tag':
				entries.push({
					favorite,
					name: tagName(favorite.tag, from.tagsParent),
					icon: 'tag',
					count: tasksWithTag(from.tasks, favorite.tag, from.layout).length,
				});
				break;
		}
	}
	return entries;
}

/**
 * A new list from an app, which only knows the favorites it was shown. Saved ones that were
 * left out because their project or perspective is missing stay, at the end.
 */
export function replaceFavorites(saved: Favorite[], shown: Favorite[], sent: Favorite[]): Favorite[] {
	return [...sent, ...saved.filter((f) => !isFavorite(shown, f) && !isFavorite(sent, f))];
}

/** Keeps well-formed, distinct entries from saved data. */
export function cleanFavorites(saved: unknown): Favorite[] {
	if (!Array.isArray(saved)) return [];
	const out: Favorite[] = [];
	for (const entry of saved as Record<string, unknown>[]) {
		if (!entry || typeof entry !== 'object') continue;
		let favorite: Favorite | null = null;
		if (entry.type === 'project' && typeof entry.path === 'string' && entry.path) {
			favorite = { type: 'project', path: entry.path };
		} else if (entry.type === 'tag' && typeof entry.tag === 'string' && entry.tag) {
			favorite = { type: 'tag', tag: entry.tag };
		} else if (entry.type === 'perspective' && typeof entry.id === 'string' && entry.id) {
			favorite = { type: 'perspective', id: entry.id };
		}
		if (favorite && !isFavorite(out, favorite)) out.push(favorite);
	}
	return out;
}
