// Perspectives and favorites, kept in an ordinary note so that any sync that carries notes carries
// them too. Plugin settings (data.json) live in a hidden folder, which some syncs leave out.
//
// data.json keeps a copy, which is used until the note exists or while it can't be read. The note is
// only created by a change, never at startup: a device that has not synced yet must not make a rival.

import { cleanFavorites, favoriteKey } from './favorites';
import { cleanPerspectives, type PuristSettings } from './settings';
import type { Favorite, Perspective } from './types';

export interface Lists {
	perspectives: Perspective[];
	favorites: Favorite[];
}

const VERSION = 1;
const BLOCK = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/m;
const INTRO = `# Purist perspectives

Purist keeps your perspectives and favorites here so they sync like any other note. Change them in Purist, and leave this note where it is.
`;

/** The lists in a note, or null if it isn't one of Purist's or has been damaged. */
export function parseLists(text: string): Lists | null {
	try {
		const data = JSON.parse(BLOCK.exec(text)?.[1] ?? '') as Record<string, unknown> | null;
		if (data?.purist !== VERSION || !Array.isArray(data.perspectives) || !Array.isArray(data.favorites)) return null;
		if (data.perspectives.some((p) => !p || typeof p !== 'object' || typeof (p as Perspective).id !== 'string')) return null;
		return { perspectives: unique(cleanPerspectives(data.perspectives), (p) => p.id), favorites: cleanFavorites(data.favorites) };
	} catch {
		return null;
	}
}

/** The note with these lists in it. Anything written around them is kept. */
export function renderLists(text: string | null, lists: Lists): string {
	const json = JSON.stringify({ purist: VERSION, perspectives: lists.perspectives, favorites: lists.favorites }, null, 2);
	const block = `\`\`\`json\n${json}\n\`\`\``;
	return text === null ? `${INTRO}\n${block}\n` : text.replace(BLOCK, () => block);
}

function unique<T>(list: T[], key: (item: T) => string): T[] {
	const seen = new Set<string>();
	return list.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
}

const copy = (lists: Lists): Lists => JSON.parse(JSON.stringify(lists)) as Lists;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Applies what changed from `base` to `mine` onto `theirs`. My edit beats their edit or removal of the same item. */
function mergeList<T>(base: T[], mine: T[], theirs: T[], key: (item: T) => string): T[] {
	if (same(base, theirs)) return mine;
	if (same(base, mine)) return theirs;
	const was = new Map(base.map((i) => [key(i), i]));
	const now = new Map(mine.map((i) => [key(i), i]));
	const edited = (item: T) => !same(was.get(key(item)), item);
	const out = theirs
		.filter((i) => now.has(key(i)) || !was.has(key(i)))
		.map((i) => {
			const own = now.get(key(i));
			return own !== undefined && edited(own) ? own : i;
		});
	const listed = new Set(out.map(key));
	return [...out, ...mine.filter((i) => !listed.has(key(i)) && edited(i))];
}

export function mergeLists(base: Lists, mine: Lists, theirs: Lists): Lists {
	return {
		perspectives: mergeList(base.perspectives, mine.perspectives, theirs.perspectives, (p) => p.id),
		favorites: mergeList(base.favorites, mine.favorites, theirs.favorites, favoriteKey),
	};
}

/** Where the note is kept, or null when it is turned off. */
export function sharedNotePath(settings: PuristSettings): string | null {
	const path = settings.perspectivesFile;
	return path ? (path.toLowerCase().endsWith('.md') ? path : `${path}.md`) : null;
}

export interface SharedPort {
	/** The note's text, or null when there is no such note. */
	read(path: string): Promise<string | null>;
	/**
	 * Rewrites the note in one step, creating it if needed. `change` gets its text, blank for a new note,
	 * and returns null to leave it alone. It can be called more than once; the last call is the one written.
	 */
	update(path: string, change: (text: string) => string | null): Promise<void>;
}

export class SharedLists {
	/** The lists as last read or written, which `mine` is compared with to find what changed here. */
	private base: Lists = { perspectives: [], favorites: [] };
	private path: string | null = null;
	/** The note was there and readable, so it outranks data.json. */
	private live = false;
	private warned = false;
	private tail: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly port: SharedPort,
		private readonly settings: () => PuristSettings,
		private readonly warn: (message: string) => void,
	) {}

	/** A copy, so a list changed in place still differs from the one remembered. */
	private mine(): Lists {
		const { perspectives, favorites } = this.settings();
		return copy({ perspectives, favorites });
	}

	/**
	 * Settings were read from data.json. Keeps the lists in `before` if they came from the note,
	 * since data.json may be older.
	 */
	settingsLoaded(before?: Lists): void {
		if (before && this.live) Object.assign(this.settings(), { perspectives: before.perspectives, favorites: before.favorites });
		else this.base = this.mine();
	}

	/** Takes in the note's lists, keeping any change made here that is still to be saved. Resolves to whether anything changed. */
	load(): Promise<boolean> {
		return this.run(() => this.read(true));
	}

	/** Writes the note if perspectives or favorites changed. Throws if it can't be written. */
	save(): Promise<void> {
		return this.run(async () => {
			const path = sharedNotePath(this.settings());
			if (path !== this.path) await this.read(false);
			if (path === null) {
				this.base = this.mine();
				return;
			}
			if (same(this.mine(), this.base)) return;
			let sent: Lists | null = null;
			let written: Lists | null = null;
			await this.port.update(path, (text) => {
				sent = written = null;
				const blank = text.trim() === '';
				const theirs = parseLists(text);
				if (!blank && !theirs) return null;
				sent = this.mine();
				written = theirs ? mergeLists(this.base, sent, theirs) : sent;
				return renderLists(blank ? null : text, written);
			});
			if (!sent || !written) {
				this.live = false;
				this.complain(path);
				return;
			}
			// Something may have changed while the note was being written.
			this.accept(sent, written);
		});
	}

	private async read(warn: boolean): Promise<boolean> {
		this.path = sharedNotePath(this.settings());
		const text = this.path === null ? null : await this.port.read(this.path);
		const theirs = text === null ? null : parseLists(text);
		if (!theirs) {
			this.live = false;
			if (text?.trim() && warn) this.complain(this.path!);
			return false;
		}
		const before = this.mine();
		this.accept(this.base, theirs);
		return !same(before, this.mine());
	}

	private accept(base: Lists, theirs: Lists): void {
		Object.assign(this.settings(), mergeLists(base, this.mine(), theirs));
		this.base = copy(theirs);
		this.live = true;
		this.warned = false;
	}

	private complain(path: string): void {
		if (this.warned) return;
		this.warned = true;
		this.warn(`“${path}” can’t be read as Purist’s perspectives, so they aren’t syncing. Fix or delete the note, or choose another in Purist’s settings.`);
	}

	/** One at a time, so a read never lands in the middle of a write. */
	private run<T>(work: () => Promise<T>): Promise<T> {
		const next = this.tail.then(work, work);
		this.tail = next.catch(() => undefined);
		return next;
	}
}
