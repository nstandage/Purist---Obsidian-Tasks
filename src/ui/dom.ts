import { setIcon } from 'obsidian';
import type { Favorite } from '../data/types';

/** Svelte action: draws an Obsidian (Lucide) icon inside the element. */
export function icon(node: HTMLElement, name: string) {
	setIcon(node, name);
	return {
		update(next: string) {
			setIcon(node, next);
		},
	};
}

/** What the layout asks of its Obsidian host. */
export interface Host {
	readonly isMobile: boolean;
	openLink(target: string, fromPath: string): void;
	processInbox(): void;
	newProject(): void;
	editPerspective(id: string | null): void;
	taskMenu(event: MouseEvent): void;
	toggleShowOnStartDay(): void;
	toggleFavorite(favorite: Favorite): void;
	/** Right-click menu on a sidebar item. */
	favoriteMenu(event: MouseEvent, favorite: Favorite): void;
}
