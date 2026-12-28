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
	/** Open subtasks and notes under this line, read from the note. Empty until the note has been read. */
	children: ChildItem[];
	/** Key of the nearest open task this one is nested under, or null. Set by `linkTasks`. */
	parentKey: string | null;
	/** The earlier of the task's own due date and its parent's effective due date. Computed, never written. */
	effectiveDue: Day | null;
	/** The later of the task's own start date and its parent's effective start date. Computed, never written. */
	effectiveStart: Day | null;
	/** The task's own due date is later than its parent's effective due date. */
	dueConflict: boolean;
}

/** Something nested under a task. `depth` counts from the task's own children (0). */
export type ChildItem =
	| { kind: 'task'; line: number; depth: number; task: TaskItem }
	| { kind: 'note'; line: number; depth: number; text: string };

export interface Project {
	path: string;
	name: string;
	status: string;
	/** Display name of the area, or null. */
	area: string | null;
	parentPath: string | null;
	sequential: boolean;
	ongoing: boolean;
	/** Start and due dates from the note's properties. Tasks cannot see these, so Purist reads them itself. */
	start: Day | null;
	due: Day | null;
	/** Place among its siblings, or null. */
	order?: number | null;
	/** The area property as written, such as `[[Hubs/Work|Work]]`. */
	areaRaw?: string | null;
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
	/** Statuses of projects kept for later: not listed, but tasks can be added or moved to them through the API. */
	somedayStatuses: string[];
}

/** What Purist reads from the Tasks plugin's own settings. */
export interface TasksConfig {
	globalFilter: string;
	format: 'emoji' | 'dataview';
	setCancelledDate: boolean;
	/** Tasks adds today's date as the created date to every task it adds. */
	setCreatedDate: boolean;
	/** Status symbol -> type. */
	statuses: Record<string, StatusType>;
}

export const DEFAULT_TASKS_CONFIG: TasksConfig = {
	globalFilter: '',
	format: 'emoji',
	setCancelledDate: true,
	setCreatedDate: false,
	statuses: { ' ': 'TODO', x: 'DONE', '/': 'IN_PROGRESS', '-': 'CANCELLED' },
};

export function isOpen(statusType: StatusType): boolean {
	return statusType === 'TODO' || statusType === 'IN_PROGRESS';
}
