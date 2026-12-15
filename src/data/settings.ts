// Stored settings. Everything vault-specific lives here, never in code.

import { DEFAULT_BINDINGS, type Bindings } from './keys';
import { cleanFavorites } from './favorites';
import type { Favorite, GroupBy, Perspective, VaultLayout } from './types';

export const SCHEMA_VERSION = 1;

export interface PropertyNames {
	status: string;
	area: string;
	parent: string;
	sequential: string;
	ongoing: string;
}

export interface PuristSettings extends VaultLayout {
	schemaVersion: number;
	properties: PropertyNames;
	/** QuickAdd choice that creates a project. Blank disables creation. */
	newProjectChoice: string;
	showOnStartDay: boolean;
	/** Tags nested under this one are listed in the sidebar. Blank hides the section. */
	tagsParent: string;
	keys: Bindings;
	perspectives: Perspective[];
	/** Pinned to the sidebar's Favorites section, in the order they were added. */
	favorites: Favorite[];
}

export const DEFAULT_SETTINGS: PuristSettings = {
	schemaVersion: SCHEMA_VERSION,
	projectsFolder: '4. Projects',
	inboxFile: '6. Lists/Inbox.md',
	excludedFolders: ['Templates', 'Weekly Plans'],
	actionsHeading: '## Actions',
	notesHeading: '## Ideas & Notes',
	properties: { status: 'status', area: 'area', parent: 'parent', sequential: 'sequential', ongoing: 'ongoing' },
	activeStatus: 'active',
	onHoldStatus: 'on-hold',
	ongoingStatus: 'ongoing',
	newProjectChoice: 'New Project template',
	showOnStartDay: false,
	tagsParent: 'context',
	keys: DEFAULT_BINDINGS,
	perspectives: [],
	favorites: [],
};

export const GROUP_BY_OPTIONS: Record<GroupBy, string> = {
	none: 'None',
	dueDate: 'Due date',
	dueStatus: 'Due status',
	project: 'Project',
	area: 'Area',
	priority: 'Priority',
	tag: 'Tag',
	folder: 'Folder',
};

function toPerspective(value: Partial<Perspective>, index: number): Perspective {
	return {
		id: value.id || `perspective-${index}`,
		name: value.name || 'Untitled',
		icon: value.icon || 'layers',
		query: value.query ?? '',
		groupBy: value.groupBy && value.groupBy in GROUP_BY_OPTIONS ? value.groupBy : 'none',
		onlyAvailable: value.onlyAvailable === true,
	};
}

/** Vault paths as Obsidian writes them: no leading or trailing slashes. */
export function cleanPath(path: string): string {
	return path.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '');
}

/** A tag as written in a setting: no leading `#`, no stray slashes. */
export function cleanTag(tag: string): string {
	return tag.trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '');
}

/** Merges saved data over the defaults. Future schema changes migrate here. */
export function loadSettings(saved: unknown): PuristSettings {
	const data = (saved && typeof saved === 'object' ? saved : {}) as Partial<PuristSettings>;
	return {
		...DEFAULT_SETTINGS,
		...data,
		schemaVersion: SCHEMA_VERSION,
		projectsFolder: cleanPath(data.projectsFolder ?? DEFAULT_SETTINGS.projectsFolder),
		inboxFile: cleanPath(data.inboxFile ?? DEFAULT_SETTINGS.inboxFile),
		tagsParent: cleanTag(data.tagsParent ?? DEFAULT_SETTINGS.tagsParent),
		excludedFolders: (data.excludedFolders ?? DEFAULT_SETTINGS.excludedFolders).map(cleanPath).filter(Boolean),
		properties: { ...DEFAULT_SETTINGS.properties, ...data.properties },
		keys: { ...DEFAULT_BINDINGS, ...data.keys },
		perspectives: (data.perspectives ?? []).map(toPerspective),
		favorites: cleanFavorites(data.favorites),
	};
}
