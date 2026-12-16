// Access to the Tasks plugin. Only its public apiV1 and saved settings are used.

import type { App, Plugin } from 'obsidian';
import { DEFAULT_TASKS_CONFIG, type StatusType, type TasksConfig } from '../data/types';

export const TASKS_ID = 'obsidian-tasks-plugin';
export const MINIMUM_TASKS_VERSION = '8.7.0';

interface TasksDate {
	moment: { isValid(): boolean; format(pattern: string): string } | null;
}

export interface TasksApiTask {
	path: string;
	lineNumber: number;
	originalMarkdown: string;
	description: string;
	status: { symbol: string; type: StatusType };
	start: TasksDate | null;
	scheduled: TasksDate | null;
	due: TasksDate | null;
	priority: string;
	recurrenceRule: string;
	id: string;
	dependsOn: readonly string[];
	tags: readonly string[];
}

export interface TasksApiV1 {
	createTaskLineModal(): Promise<string>;
	editTaskLineModal(taskLine: string): Promise<string>;
	executeToggleTaskDoneCommand(line: string, path: string): string;
	queryTasks(query: string, queryPath?: string): TasksApiTask[];
}

type TasksPlugin = Plugin & { apiV1?: TasksApiV1 };

interface PluginRegistry {
	plugins: Record<string, Plugin | undefined>;
}

export function pluginById<T extends Plugin = Plugin>(app: App, id: string): T | undefined {
	return (app as unknown as { plugins: PluginRegistry }).plugins.plugins[id] as T | undefined;
}

function atLeast(version: string, minimum: string): boolean {
	return version.localeCompare(minimum, undefined, { numeric: true }) >= 0;
}

export type TasksStatus = { ok: true; api: TasksApiV1 } | { ok: false; problem: string };

export function tasksStatus(app: App): TasksStatus {
	const plugin = pluginById<TasksPlugin>(app, TASKS_ID);
	if (!plugin) {
		return {
			ok: false,
			problem: `Purist needs the Tasks plugin (${MINIMUM_TASKS_VERSION} or newer). Install and enable it under Community plugins.`,
		};
	}
	const api = plugin.apiV1;
	if (!atLeast(plugin.manifest.version, MINIMUM_TASKS_VERSION) || typeof api?.queryTasks !== 'function') {
		return {
			ok: false,
			problem: `Purist needs Tasks ${MINIMUM_TASKS_VERSION} or newer. Version ${plugin.manifest.version} is installed: please update it.`,
		};
	}
	return { ok: true, api };
}

interface SavedStatus {
	symbol: string;
	type: StatusType;
}

interface SavedTasksSettings {
	globalFilter?: string;
	taskFormat?: string;
	setCancelledDate?: boolean;
	setCreatedDate?: boolean;
	statusSettings?: { coreStatuses?: SavedStatus[]; customStatuses?: SavedStatus[] };
}

export async function loadTasksConfig(app: App): Promise<TasksConfig> {
	const plugin = pluginById(app, TASKS_ID);
	const data = ((await plugin?.loadData()) ?? {}) as SavedTasksSettings;
	const statuses = [
		...(data.statusSettings?.coreStatuses ?? []),
		...(data.statusSettings?.customStatuses ?? []),
	];
	return {
		globalFilter: data.globalFilter ?? '',
		format: data.taskFormat === 'dataview' ? 'dataview' : 'emoji',
		setCancelledDate: data.setCancelledDate ?? true,
		setCreatedDate: data.setCreatedDate ?? false,
		statuses: {
			...DEFAULT_TASKS_CONFIG.statuses,
			...Object.fromEntries(statuses.map((s) => [s.symbol, s.type])),
		},
	};
}
