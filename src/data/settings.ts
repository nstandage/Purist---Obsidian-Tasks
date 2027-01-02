// Stored settings. Everything vault-specific lives here, never in code.

import { DEFAULT_BINDINGS, type Bindings } from './keys';
import { cleanFavorites } from './favorites';
import type { Day, Favorite, GroupBy, Perspective, VaultLayout } from './types';

export const SCHEMA_VERSION = 1;

export interface PropertyNames {
	status: string;
	area: string;
	parent: string;
	sequential: string;
	ongoing: string;
	start: string;
	due: string;
	order: string;
}

export interface PuristSettings extends VaultLayout {
	schemaVersion: number;
	properties: PropertyNames;
	/** QuickAdd choice that creates a project. Blank disables creation. */
	newProjectChoice: string;
	/**
	 * The project template asks `plugin.api.takeProjectAnswers(path)` for its status and area before it
	 * shows a prompt. Off until the template has been changed to do so, so a pop-up can never appear by surprise.
	 */
	projectTemplateAcceptsAnswers: boolean;
	showOnStartDay: boolean;
	/** Ask before completing or cancelling a task that has open subtasks, which are closed with it. */
	confirmSubtasks: boolean;
	/** Tags nested under this one are listed in the sidebar. Blank hides the section. */
	tagsParent: string;
	keys: Bindings;
	/** The note perspectives and favorites are kept in, so they sync like notes do. Blank keeps them only in these settings. */
	perspectivesFile: string;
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
	properties: { status: 'status', area: 'area', parent: 'parent', sequential: 'sequential', ongoing: 'ongoing', start: 'start', due: 'due', order: 'order' },
	activeStatus: 'active',
	onHoldStatus: 'on-hold',
	ongoingStatus: 'ongoing',
	somedayStatuses: ['someday'],
	newProjectChoice: 'New Project template',
	projectTemplateAcceptsAnswers: false,
	showOnStartDay: false,
	confirmSubtasks: true,
	tagsParent: 'context',
	keys: DEFAULT_BINDINGS,
	perspectivesFile: '6. Lists/Purist Perspectives.md',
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

export function cleanPerspectives(saved: unknown): Perspective[] {
	return Array.isArray(saved) ? saved.map(toPerspective) : [];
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
		actionsHeading: data.actionsHeading?.trim() || DEFAULT_SETTINGS.actionsHeading,
		notesHeading: data.notesHeading?.trim() || DEFAULT_SETTINGS.notesHeading,
		tagsParent: cleanTag(data.tagsParent ?? DEFAULT_SETTINGS.tagsParent),
		excludedFolders: (data.excludedFolders ?? DEFAULT_SETTINGS.excludedFolders).map(cleanPath).filter(Boolean),
		somedayStatuses: (Array.isArray(data.somedayStatuses) ? data.somedayStatuses : DEFAULT_SETTINGS.somedayStatuses).map((s) => String(s).trim()).filter(Boolean),
		projectTemplateAcceptsAnswers: data.projectTemplateAcceptsAnswers === true,
		confirmSubtasks: data.confirmSubtasks !== false,
		properties: { ...DEFAULT_SETTINGS.properties, ...data.properties },
		keys: { ...DEFAULT_BINDINGS, ...data.keys },
		perspectivesFile: cleanPath(data.perspectivesFile ?? DEFAULT_SETTINGS.perspectivesFile),
		perspectives: cleanPerspectives(data.perspectives),
		favorites: cleanFavorites(data.favorites),
	};
}

/** A date property as a day. Accepts 2026-12-20, 2026.12.20 and 2026/12/20, with or without a time. */
export function parseDay(value: unknown): Day | null {
	const m = typeof value === 'string' ? /^\s*(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/.exec(value) : null;
	if (!m) return null;
	const [y, mo, d] = [m[1], m[2], m[3]].map(Number) as [number, number, number];
	const date = new Date(Date.UTC(y, mo - 1, d));
	if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
	return date.toISOString().slice(0, 10);
}
