// Data-layer types. Nothing under src/data may import from `obsidian` or `svelte`.

/** A calendar day as YYYY-MM-DD. Comparable with < and >. */
export type Day = string;

export type StatusType = 'TODO' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED' | 'ON_HOLD' | 'NON_TASK' | 'EMPTY';

/** The parts of a task line that writes need in order to find it again. */
export interface TaskRef {
	path: string;
	/** 0-based line number. */
	line: number;
	/** The whole line exactly as Tasks last saw it (`originalMarkdown`). */
	raw: string;
}

export interface TaskItem extends TaskRef {
	key: string;
	/** Description as shown: global filter removed. */
	text: string;
	statusSymbol: string;
	statusType: StatusType;
	due: Day | null;
	start: Day | null;
	scheduled: Day | null;
	/** Tasks priority: 0 highest, 3 none, 5 lowest. */
	priority: number;
	tags: string[];
	id: string;
	dependsOn: string[];
	recurrence: string;
	blocked: boolean;
	/** Paths of project notes this line links to. */
	linkedProjects: string[];
}

export interface Project {
	path: string;
	name: string;
	status: string;
	/** Display name of the area, or null. */
	area: string | null;
	parentPath: string | null;
	sequential: boolean;
	ongoing: boolean;
}

export type GroupBy =
	| 'none'
	| 'dueDate'
	| 'dueStatus'
	| 'project'
	| 'area'
	| 'priority'
	| 'tag'
	| 'folder';

export interface Perspective {
	id: string;
	name: string;
	icon: string;
	query: string;
	groupBy: GroupBy;
	onlyAvailable: boolean;
}

/** Something the sidebar can pin under Favorites. */
export type Favorite =
	| { type: 'project'; path: string }
	| { type: 'tag'; tag: string }
	| { type: 'perspective'; id: string };

/** The settings that selection and writes depend on. */
export interface VaultLayout {
	projectsFolder: string;
	inboxFile: string;
	excludedFolders: string[];
	actionsHeading: string;
	notesHeading: string;
	activeStatus: string;
	onHoldStatus: string;
	/** Status of a project with no end: listed, available, and never stalled. Blank turns it off. */
	ongoingStatus: string;
}

/** What Purist reads from the Tasks plugin's own settings. */
export interface TasksConfig {
	globalFilter: string;
	format: 'emoji' | 'dataview';
	setCancelledDate: boolean;
	/** Status symbol -> type. */
	statuses: Record<string, StatusType>;
}

export const DEFAULT_TASKS_CONFIG: TasksConfig = {
	globalFilter: '',
	format: 'emoji',
	setCancelledDate: true,
	statuses: { ' ': 'TODO', x: 'DONE', '/': 'IN_PROGRESS', '-': 'CANCELLED' },
};

export function isOpen(statusType: StatusType): boolean {
	return statusType === 'TODO' || statusType === 'IN_PROGRESS';
}
