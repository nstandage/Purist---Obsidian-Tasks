// Structural helpers for Markdown text: line endings, indentation, child blocks
// and headings. Task *fields* are never parsed here; Tasks does that.

export interface Doc {
	lines: string[];
	eol: '\n' | '\r\n';
}

export function splitDoc(content: string): Doc {
	// The majority wins, so one stray CRLF does not turn a whole LF file into CRLF.
	const crlf = content.split('\r\n').length - 1;
	const lf = content.split('\n').length - 1 - crlf;
	const eol = crlf > lf ? '\r\n' : '\n';
	return { lines: content.split(/\r?\n/), eol };
}

export function joinDoc(doc: Doc): string {
	return doc.lines.join(doc.eol);
}

/** Leading whitespace and blockquote markers. */
export function linePrefix(line: string): string {
	return /^(?:[ \t]*>)*[ \t]*/.exec(line)?.[0] ?? '';
}

function quoteDepth(prefix: string): number {
	return prefix.split('>').length - 1;
}

/** Column width of the indentation after the last blockquote marker. */
export function indentWidth(line: string): number {
	const prefix = linePrefix(line);
	let tail = prefix.slice(prefix.lastIndexOf('>') + 1);
	// The single space after ">" belongs to the marker.
	if (prefix.includes('>') && tail.startsWith(' ')) tail = tail.slice(1);
	let width = 0;
	for (const ch of tail) width += ch === '\t' ? 4 - (width % 4) : 1;
	return width;
}

function isBlank(line: string): boolean {
	return line.slice(linePrefix(line).length).trim() === '';
}

const FENCE = /^(`{3,}|~{3,})/;

export function fenceOf(line: string): string | null {
	return FENCE.exec(line.slice(linePrefix(line).length))?.[1] ?? null;
}

/**
 * End (exclusive) of the block made of the list item at `start` and everything
 * indented under it.
 */
export function blockEnd(lines: string[], start: number): number {
	const first = lines[start] ?? '';
	const depth = quoteDepth(linePrefix(first));
	const width = indentWidth(first);
	let end = start + 1;
	let fence: string | null = null;
	for (let i = start + 1; i < lines.length; i++) {
		const line = lines[i] as string;
		if (fence) {
			if (fenceOf(line)?.startsWith(fence)) fence = null;
			end = i + 1;
			continue;
		}
		if (isBlank(line)) continue;
		if (quoteDepth(linePrefix(line)) !== depth || indentWidth(line) <= width) break;
		fence = fenceOf(line);
		end = i + 1;
	}
	return end;
}

/** Removes `prefix` from every line, so a nested block can be re-homed at top level. */
export function dedent(block: string[], prefix: string): string[] {
	const width = indentWidth(prefix + 'x');
	return block.map((line) => {
		if (line.startsWith(prefix)) return line.slice(prefix.length);
		if (isBlank(line)) return '';
		// Mixed tabs and spaces: remove the same number of columns instead.
		let rest = prefix.includes('>') ? line.replace(/^(?:[ \t]*>)+ ?/, '') : line;
		let removed = 0;
		while (removed < width && (rest.startsWith(' ') || rest.startsWith('\t'))) {
			removed += rest.startsWith('\t') ? 4 - (removed % 4) : 1;
			rest = rest.slice(1);
		}
		return rest;
	});
}

const CHECKBOX = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+)\[(.)\](.*)$/u;

export interface Checkbox {
	/** Indentation, list marker and the space before "[". */
	lead: string;
	symbol: string;
	/** Everything after "]". */
	rest: string;
}

export function parseCheckbox(line: string): Checkbox | null {
	const m = CHECKBOX.exec(line);
	return m ? { lead: m[1] as string, symbol: m[2] as string, rest: m[3] as string } : null;
}

export function isListItem(line: string): boolean {
	return /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d+[.)])([ \t]|$)/.test(line);
}

export interface Heading {
	level: number;
	title: string;
}

/** Parses the heading setting, e.g. "## Actions". A bare title means level 2. */
export function parseHeadingSetting(setting: string): Heading {
	const m = /^\s*(#{1,6})\s+(.*?)\s*$/.exec(setting);
	return m
		? { level: (m[1] as string).length, title: m[2] as string }
		: { level: 2, title: setting.trim() };
}

/** Headings outside frontmatter and fenced code. */
export function findHeadings(lines: string[]): (Heading & { line: number })[] {
	const found: (Heading & { line: number })[] = [];
	let i = 0;
	if (lines[0]?.trim() === '---') {
		const close = lines.findIndex((l, n) => n > 0 && l.trim() === '---');
		if (close > 0) i = close + 1;
	}
	let fence: string | null = null;
	for (; i < lines.length; i++) {
		const line = lines[i] as string;
		const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
		if (fence) {
			if (marker?.startsWith(fence)) fence = null;
			continue;
		}
		if (marker) {
			fence = marker;
			continue;
		}
		const m = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
		if (m) found.push({ line: i, level: (m[1] as string).length, title: m[2] as string });
	}
	return found;
}

/** An insertion of `insert` at index `start`, replacing `remove` lines. */
export interface Splice {
	start: number;
	remove: number;
	insert: string[];
}

/** Index just after the last non-blank line in [from, to). */
function afterLastContent(lines: string[], from: number, to: number): number {
	let i = to;
	while (i > from && (lines[i - 1] as string).trim() === '') i--;
	return i;
}

/** Appends a block at the end of the file, before any trailing blank lines. */
export function appendAtEnd(lines: string[], block: string[]): Splice {
	if (lines.every((l) => l.trim() === '')) {
		return { start: 0, remove: lines.length, insert: [...block, ''] };
	}
	const at = afterLastContent(lines, 0, lines.length);
	const last = lines[at - 1] as string;
	const gap = isListItem(last) || /^[ \t]+\S/.test(last) ? [] : [''];
	const trailing = at === lines.length ? [''] : [];
	return { start: at, remove: 0, insert: [...gap, ...block, ...trailing] };
}

/** Index of the first line after the frontmatter, or 0 if there is none. */
export function frontmatterEnd(lines: string[]): number {
	if (lines[0]?.trim() !== '---') return 0;
	const close = lines.findIndex((l, n) => n > 0 && l.trim() === '---');
	return close > 0 ? close + 1 : 0;
}

function headingLine(setting: string): string {
	const wanted = parseHeadingSetting(setting);
	return `${'#'.repeat(wanted.level)} ${wanted.title}`;
}

function findHeading(lines: string[], setting: string): (Heading & { line: number }) | undefined {
	const wanted = parseHeadingSetting(setting);
	const headings = findHeadings(lines);
	const same = (h: Heading) => h.title.toLowerCase() === wanted.title.toLowerCase();
	return headings.find((h) => same(h) && h.level === wanted.level) ?? headings.find((h) => same(h));
}

/** Inserts `block` straight after the frontmatter, keeping one blank line before whatever follows. */
function insertAtTop(lines: string[], block: string[]): Splice {
	const at = frontmatterEnd(lines);
	const rest = lines.slice(at);
	if (rest.every((l) => l.trim() === '')) return { start: at, remove: rest.length, insert: [...block, ''] };
	return { start: at, remove: 0, insert: [...block, ...(lines[at]?.trim() === '' ? [] : [''])] };
}

export interface NoteHeadings {
	actionsHeading: string;
	notesHeading: string;
}

/**
 * Appends a block at the end of a note's actions or notes section.
 *
 * A note is laid out as actions, then notes, then everything else. A missing
 * actions heading is created at the top of the note (after any frontmatter), with
 * the notes heading below it if that is missing too. A missing notes heading is
 * created straight after the actions section.
 */
export function appendUnderHeading(
	lines: string[],
	headings: NoteHeadings,
	kind: 'actions' | 'notes',
	block: string[],
): Splice {
	const actions = findHeading(lines, headings.actionsHeading);
	const notes = findHeading(lines, headings.notesHeading);
	const target = kind === 'actions' ? actions : notes;
	if (!target) {
		const actionsLine = headingLine(headings.actionsHeading);
		const notesLine = headingLine(headings.notesHeading);
		if (kind === 'actions') return insertAtTop(lines, [actionsLine, ...block, ...(notes ? [] : ['', notesLine])]);
		if (!actions) return insertAtTop(lines, [actionsLine, '', notesLine, ...block]);
		const end = sectionEnd(lines, actions);
		const at = afterLastContent(lines, actions.line + 1, end);
		// Whatever follows must stay a blank line away from the new section.
		const next = lines[at];
		const after = at === lines.length ? [''] : next !== undefined && next.trim() !== '' ? [''] : [];
		return { start: at, remove: 0, insert: ['', notesLine, ...block, ...after] };
	}
	const at = afterLastContent(lines, target.line + 1, sectionEnd(lines, target));
	const trailing = at === lines.length ? [''] : [];
	return { start: at, remove: 0, insert: [...block, ...trailing] };
}

function sectionEnd(lines: string[], heading: Heading & { line: number }): number {
	const next = findHeadings(lines).find((h) => h.line > heading.line && h.level <= heading.level);
	return next ? next.line : lines.length;
}

const YAML_PLAIN = /^[A-Za-z0-9_][\w .\/-]*$/;
const YAML_RESERVED = /^(true|false|null|yes|no|on|off|~)$/i;

/** A string as a YAML value, quoted only if it has to be. */
export function yamlText(value: string): string {
	const text = value.trim();
	if (text === '') return '';
	if (YAML_PLAIN.test(text) && !YAML_RESERVED.test(text) && !/^[\d.+-]+$/.test(text) && !/ $/.test(text)) {
		return text;
	}
	return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Sets one top-level frontmatter property, creating the property (or the whole
 * frontmatter block) if needed. `value` is YAML text; null or blank clears it
 * but keeps the key, so a template's empty property stays where it is.
 * Returns null when nothing would change.
 */
export function setFrontmatterValue(lines: string[], key: string, value: string | null): Splice | null {
	const text = value?.trim() ?? '';
	const entry = text === '' ? `${key}:` : `${key}: ${text}`;
	const end = frontmatterEnd(lines);
	if (end === 0) {
		return text === '' ? null : { start: 0, remove: 0, insert: ['---', entry, '---'] };
	}
	const close = end - 1;
	const keyLine = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*:`);
	const at = lines.findIndex((l, n) => n > 0 && n < close && keyLine.test(l));
	if (at < 0) return text === '' ? null : { start: close, remove: 0, insert: [entry] };
	// A list value continues on the following indented or "- " lines.
	let last = at + 1;
	while (last < close && /^([ \t]+\S|- |-$)/.test(lines[last] as string)) last++;
	const old = lines.slice(at, last);
	if (old.length === 1 && old[0] === entry) return null;
	return { start: at, remove: last - at, insert: [entry] };
}
