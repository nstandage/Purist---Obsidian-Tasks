// Structural helpers for Markdown text: line endings, indentation, child blocks
// and headings. Task *fields* are never parsed here; Tasks does that.

export interface Doc {
	lines: string[];
	eol: '\n' | '\r\n';
}

export function splitDoc(content: string): Doc {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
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

function fenceOf(line: string): string | null {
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

/**
 * Appends a block at the end of the section under `headingSetting`, creating the
 * heading at the end of the file if it is missing.
 */
export function appendUnderHeading(lines: string[], headingSetting: string, block: string[]): Splice {
	const wanted = parseHeadingSetting(headingSetting);
	const headings = findHeadings(lines);
	const same = (h: Heading) => h.title.toLowerCase() === wanted.title.toLowerCase();
	const target =
		headings.find((h) => same(h) && h.level === wanted.level) ?? headings.find((h) => same(h));
	if (!target) {
		const heading = `${'#'.repeat(wanted.level)} ${wanted.title}`;
		const at = afterLastContent(lines, 0, lines.length);
		const gap = at > 0 ? [''] : [];
		const trailing = at === lines.length ? [''] : [];
		return { start: at, remove: 0, insert: [...gap, heading, ...block, ...trailing] };
	}
	const next = headings.find((h) => h.line > target.line && h.level <= target.level);
	const sectionEnd = next ? next.line : lines.length;
	const at = afterLastContent(lines, target.line + 1, sectionEnd);
	const trailing = at === lines.length ? [''] : [];
	return { start: at, remove: 0, insert: [...block, ...trailing] };
}
