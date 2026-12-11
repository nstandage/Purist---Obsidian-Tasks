// List selection as pure data, so keyboard and mouse behaviour can be tested.

export interface Selection {
	keys: string[];
	anchor: string | null;
	cursor: string | null;
}

export const EMPTY_SELECTION: Selection = { keys: [], anchor: null, cursor: null };

export function only(key: string | null): Selection {
	return key === null ? EMPTY_SELECTION : { keys: [key], anchor: key, cursor: key };
}

function range(order: string[], from: string, to: string): string[] {
	const a = order.indexOf(from);
	const b = order.indexOf(to);
	if (a < 0 || b < 0) return [to];
	return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Arrow keys. With `extend`, grows from the anchor. */
export function step(selection: Selection, order: string[], delta: 1 | -1, extend: boolean): Selection {
	if (order.length === 0) return EMPTY_SELECTION;
	const at = selection.cursor ? order.indexOf(selection.cursor) : -1;
	if (at < 0) return only(order[delta > 0 ? 0 : order.length - 1] as string);
	const next = order[Math.max(0, Math.min(order.length - 1, at + delta))] as string;
	if (!extend) return only(next);
	const anchor = selection.anchor ?? (selection.cursor as string);
	return { keys: range(order, anchor, next), anchor, cursor: next };
}

/** Plain, ⌘ (toggle) and ⇧ (range) clicks. */
export function click(
	selection: Selection,
	order: string[],
	key: string,
	toggle: boolean,
	extend: boolean,
): Selection {
	if (extend && selection.anchor) {
		return { keys: range(order, selection.anchor, key), anchor: selection.anchor, cursor: key };
	}
	if (!toggle) return only(key);
	if (!selection.keys.includes(key)) {
		return { keys: [...selection.keys, key], anchor: key, cursor: key };
	}
	const keys = selection.keys.filter((k) => k !== key);
	const last = keys[keys.length - 1] ?? null;
	return { keys, anchor: last, cursor: last };
}

export interface Identified {
	key: string;
	path: string;
	line: number;
	raw: string;
}

/**
 * Keeps the selection on the same tasks after a refresh, when line numbers (and
 * so keys) may have shifted. If they are all gone, selects whatever now sits
 * where the cursor was.
 */
export function reselect(selection: Selection, before: Identified[], after: Identified[]): Selection {
	if (selection.keys.length === 0) return selection;
	const taken = new Set<string>();
	const follow = (key: string | null): string | null => {
		const old = before.find((t) => t.key === key);
		if (!old) return null;
		const matches = after.filter((t) => t.path === old.path && t.raw === old.raw && !taken.has(t.key));
		matches.sort((a, b) => Math.abs(a.line - old.line) - Math.abs(b.line - old.line));
		return matches[0]?.key ?? null;
	};
	const mapping = new Map<string, string>();
	for (const key of selection.keys) {
		const next = follow(key);
		if (next) {
			mapping.set(key, next);
			taken.add(next);
		}
	}
	if (mapping.size > 0) {
		const keys = [...new Set(mapping.values())];
		const pick = (k: string | null) => (k && mapping.get(k)) || (keys[keys.length - 1] as string);
		return { keys, anchor: pick(selection.anchor), cursor: pick(selection.cursor) };
	}
	const oldIndex = before.findIndex((t) => t.key === selection.cursor);
	if (oldIndex < 0 || after.length === 0) return EMPTY_SELECTION;
	return only((after[Math.min(oldIndex, after.length - 1)] as Identified).key);
}
