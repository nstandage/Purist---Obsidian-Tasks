// How a task description and its dates read in a list.

import { addDays } from './selectors';
import type { Day } from './types';

export type Segment =
	| { kind: 'text' | 'tag'; value: string }
	| { kind: 'link'; value: string; target: string }
	| { kind: 'url'; value: string; target: string };

const PATTERN =
	/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]*)\]\(([^)\s]+)\)|(https?:\/\/[^\s)]*[^\s).,;:!?'"])|(?<=^|\s)(#[^\s#]+)/g;

/** `decodeURI`, but a stray `%` leaves the text as written instead of throwing. */
function safeDecode(href: string): string {
	try {
		return decodeURI(href);
	} catch {
		return href;
	}
}

export function segments(text: string): Segment[] {
	const out: Segment[] = [];
	let from = 0;
	for (const m of text.matchAll(PATTERN)) {
		if (m.index > from) out.push({ kind: 'text', value: text.slice(from, m.index) });
		const [all, wiki, alias, label, href, url, tag] = m;
		if (wiki) out.push({ kind: 'link', value: alias ?? wiki, target: wiki });
		else if (href !== undefined) {
			const external = /^[a-z][a-z0-9+.-]*:/i.test(href);
			out.push({
				kind: external ? 'url' : 'link',
				value: label || href,
				target: external ? href : safeDecode(href),
			});
		} else if (url) out.push({ kind: 'url', value: url, target: url });
		else out.push({ kind: 'tag', value: tag as string });
		from = m.index + all.length;
	}
	if (from < text.length) out.push({ kind: 'text', value: text.slice(from) });
	return out;
}

export function relativeDay(day: Day, today: Day): string {
	if (day === today) return 'Today';
	if (day === addDays(today, 1)) return 'Tomorrow';
	if (day === addDays(today, -1)) return 'Yesterday';
	const [y, m, d] = day.split('-').map(Number) as [number, number, number];
	return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
		timeZone: 'UTC',
	});
}

export function noteName(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');
}
