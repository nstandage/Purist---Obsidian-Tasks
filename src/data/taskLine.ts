// The few line transformations the Tasks API does not offer: cancelling, adding
// the global filter, and turning a description into a note name.

import { parseCheckbox } from './lines';
import { isOpen, type Day, type StatusType, type TasksConfig } from './types';

export function statusTypeOf(line: string, config: TasksConfig): StatusType | null {
	const box = parseCheckbox(line);
	return box ? (config.statuses[box.symbol] ?? 'TODO') : null;
}

/** Index of the first open task line in `lines` (a recurring task comes back as two lines, in either order), or 0. */
export function openLineOffset(lines: string[], config: TasksConfig): number {
	const at = lines.findIndex((l) => {
		const type = statusTypeOf(l, config);
		return type !== null && isOpen(type);
	});
	return Math.max(0, at);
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

/** True for a checkbox line that Tasks treats as a task: its text includes the global filter anywhere. */
export function isTaskLine(line: string, config: TasksConfig): boolean {
	const box = parseCheckbox(line);
	return !!box && (config.globalFilter === '' || box.rest.includes(config.globalFilter));
}

export function ensureGlobalFilter(line: string, config: TasksConfig): string {
	const box = parseCheckbox(line);
	if (!box || isTaskLine(line, config)) return line;
	return `${box.lead}[${box.symbol}] ${config.globalFilter} ${box.rest.trimStart()}`.trimEnd();
}

/** The text without the global filter, which Tasks removes as a whole word. */
export function removeGlobalFilter(text: string, filter: string): string {
	if (!filter) return text.trim();
	const escaped = filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`(^|\\s)${escaped}(?=$|\\s)`, 'g');
	return text.replace(pattern, (_, before: string) => before).replace(/ {2,}/g, ' ').trim();
}

/**
 * Swaps a task's title in its line, leaving dates, priority and the rest alone.
 * `oldText` is the title as shown (global filter removed), so the global filter
 * is allowed between its words and put back if the new title replaced it.
 * Null if the title cannot be found in the line.
 */
export function retitleLine(raw: string, oldText: string, newText: string, config: TasksConfig): string | null {
	const box = parseCheckbox(raw);
	const words = oldText.split(/\s+/).filter(Boolean);
	const title = newText.replace(/\s+/g, ' ').trim();
	if (!box || !words.length || !title) return null;
	const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const filter = config.globalFilter ? `(?:${escape(config.globalFilter)}[ \\t]+)?` : '';
	// The title starts after whitespace and does not run on into a longer word, so
	// `Pay` is not found inside `Paypal` and `task` is not found inside `#task`.
	const pattern = new RegExp(`(?<=^|\\s)${words.map(escape).join(`[ \\t]+${filter}`)}(?![\\p{L}\\p{N}_])`, 'u');
	const start = raw.length - box.rest.length;
	const found = pattern.exec(raw.slice(start));
	if (!found) return null;
	const from = start + found.index;
	const line = raw.slice(0, from) + title + raw.slice(from + found[0].length);
	return ensureGlobalFilter(line, config);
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
		// Obsidian drops trailing dots and spaces from a file name, so the note path (which the project
		// template is asked about) must not have them either.
		.replace(/[. ]+$/, '');
}
