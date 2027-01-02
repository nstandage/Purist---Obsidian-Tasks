// Building and editing task lines. The Tasks plugin offers adding and editing
// only through a pop-up, so this writes the line itself. It mirrors how Tasks
// reads a line (fields are taken off the END of the line, in any order) and
// changes only what was asked: every other byte of the line stays as it was.
//
// Pure: no Obsidian here. The caller checks the result against what Tasks
// reports after the write, because Tasks ignores a rule or date it can't read.

import { isOpenTaskLine } from './cascade';
import { parseCheckbox } from './lines';
import { ensureGlobalFilter, removeGlobalFilter, retitleLine } from './taskLine';
import { addDays } from './selectors';
import type { Day, TaskItem, TasksConfig } from './types';

export const PRIORITIES = ['highest', 'high', 'medium', 'none', 'low', 'lowest'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** The fields of a task line that the API can set. */
export interface Fields {
	text?: string;
	due?: Day | null;
	start?: Day | null;
	scheduled?: Day | null;
	priority?: Priority | null;
	recurrence?: string | null;
	addTags?: string[];
	removeTags?: string[];
}

/** A problem with a requested value. `field` names it for the app. */
export class FieldError extends Error {
	constructor(
		readonly field: string,
		message: string,
	) {
		super(message);
	}
}

type Kind = 'priority' | 'recurrence' | 'onCompletion' | 'created' | 'start' | 'scheduled' | 'due' | 'cancelled' | 'done' | 'id' | 'dependsOn';

/** The order Tasks writes fields in. New fields are placed to match. */
const ORDER: Kind[] = ['priority', 'recurrence', 'onCompletion', 'created', 'start', 'scheduled', 'due', 'cancelled', 'done', 'id', 'dependsOn'];

const DATE = String.raw`(\d{4}-\d{2}-\d{2})`;
const RULE = String.raw`([a-zA-Z0-9, !]+)`;
const WORD = String.raw`([a-zA-Z]+)`;
const IDS = String.raw`[a-zA-Z0-9-_]+`;
const IDLIST = String.raw`(${IDS}(?: *, *${IDS} *)*)`;

const EMOJI: Record<Kind, RegExp> = {
	priority: /(🔺|⏫|🔼|🔽|⏬)️?$/u,
	recurrence: new RegExp(String.raw`🔁️? *${RULE}$`, 'u'),
	onCompletion: new RegExp(String.raw`🏁️? *${WORD}$`, 'u'),
	created: new RegExp(String.raw`➕️? *${DATE}$`, 'u'),
	start: new RegExp(String.raw`🛫️? *${DATE}$`, 'u'),
	scheduled: new RegExp(String.raw`(?:⏳|⌛)️? *${DATE}$`, 'u'),
	due: new RegExp(String.raw`(?:📅|📆|🗓)️? *${DATE}$`, 'u'),
	cancelled: new RegExp(String.raw`❌️? *${DATE}$`, 'u'),
	done: new RegExp(String.raw`✅️? *${DATE}$`, 'u'),
	id: new RegExp(String.raw`🆔️? *(${IDS})$`, 'u'),
	dependsOn: new RegExp(String.raw`⛔️? *${IDLIST}$`, 'u'),
};

const dataview = (key: string, value: string) =>
	new RegExp(String.raw`(?:\[|\()\s*${key}:: *${value} *[)\]](?: *,)?$`);
const DATAVIEW: Record<Kind, RegExp> = {
	priority: dataview('priority', '(highest|high|medium|low|lowest)'),
	recurrence: dataview('repeat', RULE),
	onCompletion: dataview('onCompletion', WORD),
	created: dataview('created', DATE),
	start: dataview('start', DATE),
	scheduled: dataview('scheduled', DATE),
	due: dataview('due', DATE),
	cancelled: dataview('cancelled', DATE),
	done: dataview('completion', DATE),
	id: dataview('id', `(${IDS})`),
	dependsOn: dataview('dependsOn', IDLIST),
};

const PRIORITY_EMOJI: Record<Priority, string> = { highest: '🔺', high: '⏫', medium: '🔼', none: '', low: '🔽', lowest: '⏬' };
const EMOJI_PRIORITY = new Map<string, Priority>(Object.entries(PRIORITY_EMOJI).map(([k, v]) => [v, k as Priority]));
const EMOJI_SYMBOL: Partial<Record<Kind, string>> = { recurrence: '🔁', created: '➕', start: '🛫', scheduled: '⏳', due: '📅' };
const DATAVIEW_KEY: Partial<Record<Kind, string>> = { recurrence: 'repeat', created: 'created', start: 'start', scheduled: 'scheduled', due: 'due', priority: 'priority' };

interface Token {
	kind: Kind;
	/** Offsets in the body (the line after the checkbox, without a block link). */
	start: number;
	end: number;
	/** The captured value (a date, a rule, a priority emoji or word). */
	value: string;
}

interface Parsed {
	lead: string;
	box: string;
	/** Description text, with its trailing spaces removed. */
	head: string;
	/** Whitespace before each token, then the token as written. */
	tokens: { token: Token; gap: string; text: string }[];
	/** Whitespace after the last token. */
	trailing: string;
	/** A block link and the spaces before it, or ''. */
	blockLink: string;
}

const BLOCK_LINK = /[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/;

/** Reads fields off the end of the line, as Tasks does. */
function parse(raw: string, config: TasksConfig): Parsed | null {
	const checkbox = parseCheckbox(raw);
	if (!checkbox) return null;
	const blockLink = BLOCK_LINK.exec(checkbox.rest)?.[0] ?? '';
	const body = checkbox.rest.slice(0, checkbox.rest.length - blockLink.length);
	const patterns = config.format === 'dataview' ? DATAVIEW : EMOJI;

	const found: Token[] = [];
	let end = body.replace(/\s+$/, '').length;
	for (let guard = 0; guard < 30; guard++) {
		const text = body.slice(0, end);
		let hit: Token | null = null;
		for (const kind of Object.keys(patterns) as Kind[]) {
			// A kind that already matched is not read twice: the later one is the one Tasks uses.
			const m = patterns[kind].exec(text);
			if (m) {
				hit = { kind, start: m.index, end, value: m[1] ?? '' };
				break;
			}
		}
		if (!hit) break;
		found.unshift(hit);
		end = body.slice(0, hit.start).replace(/\s+$/, '').length;
	}
	const firstStart = found[0]?.start ?? body.replace(/\s+$/, '').length;
	const headEnd = body.slice(0, firstStart).replace(/\s+$/, '').length;
	let cursor = headEnd;
	const tokens = found.map((token) => {
		const gap = body.slice(cursor, token.start);
		const text = body.slice(token.start, token.end);
		cursor = token.end;
		return { token, gap, text };
	});
	return {
		lead: checkbox.lead,
		box: raw.slice(checkbox.lead.length, raw.length - checkbox.rest.length),
		head: body.slice(0, headEnd),
		tokens,
		trailing: body.slice(cursor),
		blockLink,
	};
}

function serialize(p: Parsed): string {
	return p.lead + p.box + p.head + p.tokens.map((t) => t.gap + t.text).join('') + p.trailing + p.blockLink;
}

function tokenText(kind: Kind, value: string, config: TasksConfig): string {
	if (config.format === 'dataview') return `[${DATAVIEW_KEY[kind]}:: ${value}]`;
	if (kind === 'priority') return PRIORITY_EMOJI[value as Priority];
	return `${EMOJI_SYMBOL[kind]} ${value}`;
}

/** Replaces only the value inside an existing token, so its emoji variant, spacing and brackets stay. */
function replaceValue(text: string, kind: Kind, value: string, config: TasksConfig): string {
	const pattern = (config.format === 'dataview' ? DATAVIEW : EMOJI)[kind];
	const m = pattern.exec(text);
	if (!m || m[1] === undefined) return tokenText(kind, value, config);
	const at = m.index + m[0].lastIndexOf(m[1]);
	const replacement = kind === 'priority' && config.format !== 'dataview' ? PRIORITY_EMOJI[value as Priority] : value;
	return text.slice(0, at) + replacement + text.slice(at + m[1].length);
}

/** Sets (value) or clears (null) one field in a parsed line. */
function setField(p: Parsed, kind: Kind, value: string | null, config: TasksConfig): void {
	const at = p.tokens.findIndex((t) => t.token.kind === kind);
	if (value === null) {
		if (at >= 0) {
			const [removed] = p.tokens.splice(at, 1);
			// The next token inherits the gap so spacing stays natural.
			if (removed && at === 0 && p.tokens[0]) p.tokens[0].gap = removed.gap;
		}
		return;
	}
	if (at >= 0) {
		const t = p.tokens[at] as Parsed['tokens'][number];
		t.text = replaceValue(t.text, kind, value, config);
		return;
	}
	// A new field goes after the last field that Tasks writes before it.
	const rank = ORDER.indexOf(kind);
	let insertAt = 0;
	p.tokens.forEach((t, i) => {
		if (ORDER.indexOf(t.token.kind) < rank) insertAt = i + 1;
	});
	const fresh = {
		token: { kind, start: 0, end: 0, value },
		gap: ' ',
		text: tokenText(kind, value, config),
	};
	p.tokens.splice(insertAt, 0, fresh);
}

// ---- validation ----

export function validDay(value: string): boolean {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!m) return false;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const date = new Date(Date.UTC(y, mo - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

const LINE_BREAK = new RegExp('[\\r\\n\\u2028\\u2029]');

function checkText(value: unknown, field: string): string {
	if (typeof value !== 'string') throw new FieldError(field, `${field} must be text.`);
	if (LINE_BREAK.test(value)) throw new FieldError(field, `${field} can't contain a line break.`);
	return value;
}

function checkTitle(value: unknown): string {
	const text = checkText(value, 'text').replace(/\s+/g, ' ').trim();
	if (!text) throw new FieldError('text', 'The task needs some text.');
	return text;
}

function checkDay(value: unknown, field: string): Day | null {
	if (value === null) return null;
	if (typeof value !== 'string' || !validDay(value)) throw new FieldError(field, `${field} must be a real date as YYYY-MM-DD.`);
	return value;
}

function checkPriority(value: unknown): Priority | null {
	if (value === null) return null;
	if (typeof value !== 'string' || !(PRIORITIES as readonly string[]).includes(value)) {
		throw new FieldError('priority', `priority must be one of ${PRIORITIES.join(', ')}.`);
	}
	return value as Priority;
}

function checkRecurrence(value: unknown): string | null {
	if (value === null) return null;
	const text = checkText(value, 'recurrence').replace(/\s+/g, ' ').trim();
	if (!text) throw new FieldError('recurrence', 'recurrence can’t be blank. Use null to clear it.');
	// Tasks reads only these characters; anything else would leave the rule unread.
	if (!/^[a-zA-Z0-9, !]+$/.test(text)) throw new FieldError('recurrence', 'recurrence uses characters Tasks can’t read.');
	return text;
}

/** `#tag` from `tag` or `#tag`. Tags can't contain spaces or the punctuation Tasks stops a tag at. */
export function normalizeTag(tag: unknown): string {
	if (typeof tag !== 'string') throw new FieldError('tags', 'tags must be text.');
	const t = tag.trim().replace(/^#+/, '');
	if (!t || /[\s!@#$%^&*(),.?":{}|<>]/.test(t)) throw new FieldError('tags', `"${tag}" is not a valid tag.`);
	return `#${t}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function withTags(text: string, add: string[], remove: string[]): string {
	let out = text;
	for (const tag of remove) {
		out = out.replace(new RegExp(`(^|\\s)${escapeRe(tag)}(?=\\s|$)`, 'giu'), '$1');
	}
	out = out.replace(/\s+/g, ' ').trim();
	for (const tag of add) {
		if (!new RegExp(`(^|\\s)${escapeRe(tag)}(?=\\s|$)`, 'iu').test(out)) out = `${out} ${tag}`.trim();
	}
	return out;
}

// ---- building and editing ----

function checked(fields: Fields): {
	text?: string;
	dates: Partial<Record<'due' | 'start' | 'scheduled', Day | null>>;
	priority?: Priority | null;
	recurrence?: string | null;
	add: string[];
	remove: string[];
} {
	const known = new Set(['text', 'due', 'start', 'scheduled', 'priority', 'recurrence', 'addTags', 'removeTags']);
	for (const key of Object.keys(fields)) if (!known.has(key)) throw new FieldError(key, `Unknown field ${key}.`);
	const dates: Partial<Record<'due' | 'start' | 'scheduled', Day | null>> = {};
	for (const f of ['due', 'start', 'scheduled'] as const) if (fields[f] !== undefined) dates[f] = checkDay(fields[f], f);
	return {
		...(fields.text !== undefined ? { text: checkTitle(fields.text) } : {}),
		dates,
		...(fields.priority !== undefined ? { priority: checkPriority(fields.priority) } : {}),
		...(fields.recurrence !== undefined ? { recurrence: checkRecurrence(fields.recurrence) } : {}),
		add: (fields.addTags ?? []).map(normalizeTag),
		remove: (fields.removeTags ?? []).map(normalizeTag),
	};
}

function applyFields(p: Parsed, c: ReturnType<typeof checked>, config: TasksConfig): void {
	for (const [kind, value] of Object.entries(c.dates)) setField(p, kind as Kind, value ?? null, config);
	if (c.priority !== undefined) {
		// "none" is written as no priority at all.
		setField(p, 'priority', c.priority === null || c.priority === 'none' ? null : c.priority, config);
	}
	if (c.recurrence !== undefined) setField(p, 'recurrence', c.recurrence, config);
}

/** What Tasks should report for the fields that were requested. Only requested fields are present. */
export interface Expected {
	text?: string;
	due?: Day | null;
	start?: Day | null;
	scheduled?: Day | null;
	priority?: Priority;
	recurrence?: string | null;
}

export interface Plan {
	line: string;
	expected: Expected;
}

function expectedOf(c: ReturnType<typeof checked>, title: string | undefined): Expected {
	const e: Expected = { ...c.dates };
	if (title !== undefined) e.text = title;
	if (c.priority !== undefined) e.priority = c.priority ?? 'none';
	if (c.recurrence !== undefined) e.recurrence = c.recurrence;
	return e;
}

/** A new task line. The global filter is included, and today's date if Tasks is set to add one. */
export function buildLine(fields: Fields, config: TasksConfig, today: Day): string {
	return planAdd(fields, config, today).line;
}

export function planAdd(fields: Fields, config: TasksConfig, today: Day): Plan {
	if (fields.text === undefined) throw new FieldError('text', 'The task needs some text.');
	const c = checked(fields);
	const title = withTags(c.text as string, c.add, c.remove);
	const p = parse(ensureGlobalFilter(`- [ ] ${title}`, config), config);
	if (!p) throw new FieldError('text', 'The line could not be built.');
	// Ignore anything the text itself looked like (a trailing date, say): the check
	// against Tasks after the write catches that and refuses it.
	if (config.setCreatedDate) setField(p, 'created', today, config);
	applyFields(p, c, config);
	return { line: serialize(p), expected: expectedOf(c, title) };
}

/**
 * Changes only the requested fields of an existing line. `currentText` is the
 * title as Purist shows it (global filter removed). Returns the new line, which
 * equals `raw` when nothing needs to change.
 */
export function editLine(raw: string, currentText: string, changes: Fields, config: TasksConfig): string {
	return planEdit(raw, currentText, changes, config).line;
}

export function planEdit(raw: string, currentText: string, changes: Fields, config: TasksConfig): Plan {
	const c = checked(changes);
	let line = raw;
	let title = currentText;
	let newTitle: string | undefined;
	const retag = c.add.length > 0 || c.remove.length > 0;
	if (c.text !== undefined || retag) {
		title = withTags(c.text ?? currentText, c.add, c.remove);
		if (!title) throw new FieldError('text', 'The task needs some text.');
		newTitle = title;
		if (title !== currentText.replace(/\s+/g, ' ').trim()) {
			const next = retitleLine(raw, currentText, title, config);
			if (next === null) throw new FieldError('text', 'The title could not be found in the line, so it was not changed.');
			line = next;
		}
	}
	const p = parse(line, config);
	if (!p) throw new FieldError('text', 'This line is not a task.');
	applyFields(p, c, config);
	return { line: serialize(p), expected: expectedOf(c, newTitle) };
}

const PRIORITY_NAMES: Priority[] = ['highest', 'high', 'medium', 'none', 'low', 'lowest'];
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The first requested field that Tasks reads differently from what was asked,
 * or null if all agree. Tasks ignores a rule or date it can't read without
 * saying so, and it may reword a recurrence rule, so that is compared by meaning:
 * a rule must be understood (not empty), with "when done" kept as asked.
 */
export function firstMismatch(expected: Expected, task: Pick<TaskItem, 'text' | 'due' | 'start' | 'scheduled' | 'priority' | 'recurrence'>): keyof Expected | null {
	if (expected.text !== undefined && squash(task.text) !== squash(expected.text)) return 'text';
	for (const f of ['due', 'start', 'scheduled'] as const) {
		if (expected[f] !== undefined && task[f] !== expected[f]) return f;
	}
	if (expected.priority !== undefined && PRIORITY_NAMES[task.priority] !== expected.priority) return 'priority';
	if (expected.recurrence !== undefined) {
		if (expected.recurrence === null) {
			if (task.recurrence !== '') return 'recurrence';
		} else {
			const wanted = /when done/i.test(expected.recurrence);
			if (task.recurrence === '' || /when done/i.test(task.recurrence) !== wanted) return 'recurrence';
		}
	}
	return null;
}

/** What a line says its fields are, read the way Tasks reads them. Used in tests and for comparing. */
export function readFields(raw: string, config: TasksConfig): Partial<Record<Kind, string>> | null {
	const p = parse(raw, config);
	if (!p) return null;
	const out: Partial<Record<Kind, string>> = {};
	for (const { token } of p.tokens) {
		out[token.kind] = token.kind === 'priority' && config.format !== 'dataview' ? (EMOJI_PRIORITY.get(token.value) ?? token.value) : token.value;
	}
	return out;
}

/** The title Tasks would report for a line: the text before its fields, without the global filter. */
export function descriptionOf(raw: string, config: TasksConfig): string | null {
	const p = parse(raw, config);
	return p ? removeGlobalFilter(p.head, config.globalFilter) : null;
}

/** Whole days from `from` to `to`. */
export function daysBetween(from: Day, to: Day): number {
	const at = (d: Day) => {
		const [y, m, day] = d.split('-').map(Number) as [number, number, number];
		return Date.UTC(y, m - 1, day);
	};
	return Math.round((at(to) - at(from)) / 86_400_000);
}

/**
 * How far a recurring task's dates moved: the change in its due date, or if it has none
 * its scheduled date, or its start date. Zero when no date is on both lines.
 */
export function recurrenceShift(before: string, after: string, config: TasksConfig): number {
	const a = readFields(before, config);
	const b = readFields(after, config);
	if (!a || !b) return 0;
	for (const kind of ['due', 'scheduled', 'start'] as const) {
		const was = a[kind];
		const now = b[kind];
		if (was && now && validDay(was) && validDay(now)) return daysBetween(was, now);
	}
	return 0;
}

/**
 * A task line as a fresh copy under a new occurrence of its parent: unchecked, with no
 * done or cancelled date, no id and no block link (a second copy of either would be
 * ambiguous), and its start, scheduled and due dates moved by `days`. Everything else is
 * left as written.
 */
export function copyForRecurrence(raw: string, days: number, config: TasksConfig): string {
	return shiftedLine(raw, days, config, false);
}

/** `copyForRecurrence` for a line that is replaced rather than copied, so it keeps its id and block link. */
export function resetForRecurrence(raw: string, days: number, config: TasksConfig): string {
	return shiftedLine(raw, days, config, true);
}

function shiftedLine(raw: string, days: number, config: TasksConfig, keepIdentity: boolean): string {
	const p = parse(raw, config);
	if (!p) return raw;
	p.box = '[ ]';
	setField(p, 'done', null, config);
	setField(p, 'cancelled', null, config);
	if (!keepIdentity) {
		p.blockLink = '';
		setField(p, 'id', null, config);
	}
	if (days !== 0) {
		for (const kind of ['start', 'scheduled', 'due'] as const) {
			const at = p.tokens.find((t) => t.token.kind === kind);
			if (at && validDay(at.token.value)) setField(p, kind, addDays(at.token.value, days), config);
		}
	}
	return serialize(p);
}

const DATE_FIELDS = ['start', 'scheduled', 'due'] as const;
type Dates = Record<(typeof DATE_FIELDS)[number], Day | null>;

/**
 * A repeating task moved on to its next occurrence without being done. `complete` returns the line(s)
 * Tasks would leave after completing a line, and only the dates are taken from it: the rest of the
 * task stays as written. "when done" is left out of what Tasks sees, so it counts from the task's own
 * date and not from today.
 */
export function planSkip(raw: string, complete: (line: string) => string[], config: TasksConfig): { line: string; dates: Dates } {
	const p = parse(raw, config);
	const rule = p?.tokens.find((t) => t.token.kind === 'recurrence')?.token.value;
	if (!p || !rule) throw new FieldError('recurrence', 'This task does not repeat, so it can’t be skipped.');
	const was = readFields(raw, config) ?? {};
	if (!DATE_FIELDS.some((f) => was[f])) throw new FieldError('recurrence', 'This task has no date to move, so it can’t be skipped.');

	const probe = parse(raw, config) as Parsed;
	setField(probe, 'recurrence', rule.replace(/\s+when done\s*$/i, ''), config);
	// "On completion: delete" would hide the done line.
	setField(probe, 'onCompletion', null, config);
	const next = complete(serialize(probe)).find((l) => isOpenTaskLine(l, config));
	const now = next === undefined ? null : readFields(next, config);
	if (!next || !now) throw new FieldError('recurrence', 'This task does not repeat again after this, so it can’t be skipped.');

	const dates: Dates = { start: now.start ?? null, scheduled: now.scheduled ?? null, due: now.due ?? null };
	if (!DATE_FIELDS.some((f) => dates[f] && dates[f] !== was[f])) throw new FieldError('recurrence', 'Tasks found no later date for this task, so it was not skipped.');
	for (const f of DATE_FIELDS) setField(p, f, dates[f], config);
	p.box = `[${parseCheckbox(next)?.symbol ?? ' '}]`;
	return { line: serialize(p), dates };
}
