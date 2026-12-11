// The few line transformations the Tasks API does not offer: cancelling, adding
// the global filter, and turning a description into a note name.

import { parseCheckbox } from './lines';
import type { Day, StatusType, TasksConfig } from './types';

export function statusTypeOf(line: string, config: TasksConfig): StatusType | null {
	const box = parseCheckbox(line);
	return box ? (config.statuses[box.symbol] ?? 'TODO') : null;
}

function symbolFor(type: StatusType, preferred: string, config: TasksConfig): string {
	if (config.statuses[preferred] === type) return preferred;
	return Object.keys(config.statuses).find((s) => config.statuses[s] === type) ?? preferred;
}

const BLOCK_LINK = /[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/;

/** `[-]` plus the cancelled date in the user's Tasks format. */
export function cancelLine(raw: string, config: TasksConfig, today: Day): string {
	const box = parseCheckbox(raw);
	if (!box) throw new Error(`Not a task line: ${raw}`);
	const symbol = symbolFor('CANCELLED', '-', config);
	const blockLink = BLOCK_LINK.exec(box.rest)?.[0] ?? '';
	let body = box.rest.slice(0, box.rest.length - blockLink.length).replace(/[ \t]+$/, '');
	const hasDate = /❌|[[(]cancelled::/.test(body);
	if (config.setCancelledDate && !hasDate) {
		body += config.format === 'dataview' ? `  [cancelled:: ${today}]` : ` ❌ ${today}`;
	}
	return `${box.lead}[${symbol}]${body}${blockLink.trimEnd()}`;
}

function containsFilter(text: string, filter: string): boolean {
	if (!filter.startsWith('#')) return text.includes(filter);
	const escaped = filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(^|\\s)${escaped}(?=$|\\s)`).test(text);
}

/** True for a checkbox line that Tasks treats as a task. */
export function isTaskLine(line: string, config: TasksConfig): boolean {
	const box = parseCheckbox(line);
	return !!box && (config.globalFilter === '' || containsFilter(box.rest, config.globalFilter));
}

export function ensureGlobalFilter(line: string, config: TasksConfig): string {
	const box = parseCheckbox(line);
	if (!box || isTaskLine(line, config)) return line;
	return `${box.lead}[${box.symbol}] ${config.globalFilter} ${box.rest.trimStart()}`.trimEnd();
}

export function removeGlobalFilter(text: string, filter: string): string {
	if (!filter) return text.trim();
	const escaped = filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = filter.startsWith('#')
		? new RegExp(`(^|\\s)${escaped}(?=$|\\s)`, 'g')
		: new RegExp(escaped, 'g');
	return text.replace(pattern, '$1').replace(/ {2,}/g, ' ').trim();
}

/**
 * A note name from a task description. Dates and IDs are already absent from a
 * Tasks description; this drops tags and link syntax and forbidden characters.
 */
export function projectNameFrom(text: string): string {
	return text
		.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/(^|\s)#[^\s#]+/g, '$1')
		.replace(/\s\^[a-zA-Z0-9-]+\s*$/, '')
		.replace(/[\\/:*?"<>|#^[\]]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
		.slice(0, 120)
		.trim();
}
