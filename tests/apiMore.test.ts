// The API calls the Mac app needs: several tasks at once, notes, positions, reopening, lists and projects.
import { describe, expect, it } from 'vitest';
import { ApiError, checkRequest, READ_METHODS } from '../src/data/apiTypes';
import { ChangeHistory, HISTORY_LIMIT } from '../src/data/changeHistory';
import { childrenOf } from '../src/data/children';
import { isOpenTaskLine } from '../src/data/cascade';
import { parseCheckbox, splitDoc } from '../src/data/lines';
import { linkName } from '../src/data/properties';
import { compareProjects, placeInOrder } from '../src/data/projectOrder';
import { DEFAULT_SETTINGS } from '../src/data/settings';
import { noteSplices, notesText, parseNotes } from '../src/data/taskNotes';
import { applySplices } from '../src/data/transaction';
import type { Project, TaskItem } from '../src/data/types';
import { WriteQueue } from '../src/data/writeQueue';
import { ApiProjects } from '../src/state/apiProjects';
import { ApiWriter } from '../src/state/apiWrites';
import { config, FakeVault, fakeToggle, task, TODAY } from './fakes';

const INBOX = '6. Lists/Inbox.md';
const P = (name: string) => `4. Projects/${name}.md`;
const T = (s: string) => `- [ ] #task ${s}`;

const inbox = ['# Inbox', T('Parent'), `\t${T('Child')}`, '\t- a note', '\t- another', T('Water 🔁 every week'), T('Lonely'), T('Last'), ''].join('\n');
const note = (props: string[], ...tasks: string[]) => ['---', ...props, '---', '## Actions', ...tasks, '', '## Ideas & Notes', ''].join('\n');

function setup(extra: Record<string, string> = {}) {
	const vault = new FakeVault({
		[INBOX]: inbox,
		[P('Car')]: note(['status: active', 'area: "[[Hubs/Home|Home]]"'], T('Fix tyre'), T('Wash')),
		[P('Trip')]: note(['status: someday', 'area: "[[Travel]]"'], T('Pack')),
		[P('Old')]: note(['status: completed'], T('Leftover')),
		...extra,
	});
	const history = new ChangeHistory(HISTORY_LIMIT, (() => { let n = 0; return () => `c-${++n}`; })());
	const queue = new WriteQueue();
	const calls: string[] = [];
	const fresh = async () => {
		const tasks: TaskItem[] = [];
		const projects = new Map<string, Project>();
		for (const [path, content] of vault.files) {
			const lines = splitDoc(content).lines;
			const here = new Map<number, TaskItem>();
			lines.forEach((raw, line) => {
				if (!isOpenTaskLine(raw, config)) return;
				const rest = parseCheckbox(raw)!.rest;
				const t = task({ path, line, raw, text: rest.replace('#task', '').replace(/\s*[🔁📅⏫].*$/u, '').trim(), recurrence: /🔁 (every \w+)/u.exec(raw)?.[1] ?? '', due: /📅 (\S+)/u.exec(raw)?.[1] ?? null, priority: raw.includes('⏫') ? 1 : 3 });
				here.set(line, t);
				tasks.push(t);
			});
			for (const t of here.values()) t.children = childrenOf(lines, t.line, (l) => here.get(l), config);
			if (!path.startsWith('4. Projects/')) continue;
			const get = (key: string) => new RegExp(`^${key}: *(.*)$`, 'm').exec(content.split('---')[1] ?? '')?.[1]?.replace(/^"|"$/g, '') ?? '';
			const parent = linkName(get('parent'));
			projects.set(path, {
				path, name: path.split('/')[1]!.replace('.md', ''), status: get('status'), area: linkName(get('area')) || null, areaRaw: get('area') || null,
				parentPath: parent ? P(parent) : null, sequential: get('sequential') === 'true', ongoing: false,
				start: get('start') || null, due: get('due') || null, order: get('order') ? Number(get('order')) : null,
			});
		}
		return { tasks, projects, config };
	};
	const shared = {
		vault, queue, history, fresh, settle: async () => {}, settings: () => DEFAULT_SETTINGS,
		projectCreationProblem: () => null,
		createProject: async (name: string, a: { status: string; area: string }) => {
			calls.push(`create ${name}`);
			if (vault.files.has(P(name))) throw new ApiError('project_exists', 'exists');
			vault.files.set(P(name), note([`status: ${a.status}`, `area: "[[${a.area}]]"`]));
			return P(name);
		},
	};
	const projects = new ApiProjects({
		...shared,
		rename: async (from, to) => {
			vault.files.set(to, vault.get(from));
			vault.files.delete(from);
			const [a, b] = [from, to].map((p) => p.split('/')[1]!.replace('.md', ''));
			for (const [p, c] of vault.files) vault.files.set(p, c.split(`[[${a}]]`).join(`[[${b}]]`));
		},
		trash: async (path) => void vault.files.delete(path),
		existing: (path) => [...vault.files.keys()].find((p) => p.toLowerCase() === path.toLowerCase()) ?? null,
		linkText: (path) => path.split('/')[1]!.replace('.md', ''),
		pause: async () => {},
	});
	const writer = new ApiWriter({ ...shared, toggle: () => fakeToggle, today: () => TODAY }, projects);
	const ref = (path: string, text: string) => {
		const line = splitDoc(vault.get(path)).lines.findIndex((l) => l.trim() === T(text));
		if (line < 0) throw new Error(`no task ${text}`);
		return { path, line, raw: splitDoc(vault.get(path)).lines[line]!, fileCopies: 1, vaultCopies: 1 };
	};
	const all = () => Object.fromEntries([...vault.files].sort());
	return { vault, writer, projects, history, ref, all, calls, fresh };
}

async function failure(promise: Promise<unknown> | (() => Promise<unknown>)): Promise<ApiError> {
	try { await (typeof promise === 'function' ? promise() : promise); } catch (e) { return e as ApiError; }
	throw new Error('expected a failure');
}

describe('several tasks at once', () => {
	it('completes, cancels, moves, deletes and edits with one change id each, and undo restores every byte', async () => {
		const s = setup();
		const before = s.all();
		const refs = () => [s.ref(INBOX, 'Lonely'), s.ref(P('Car'), 'Wash'), s.ref(INBOX, 'Last')];
		const work: (() => Promise<{ changeId: string | null; label: string }>)[] = [
			() => s.writer.complete({ refs: refs() }, 'Mac'),
			() => s.writer.cancel({ refs: refs() }, 'Mac'),
			() => s.writer.move({ refs: refs(), projectPath: P('Trip') }, 'Mac'),
			() => s.writer.delete({ refs: refs() }, 'Mac'),
			() => s.writer.edit({ refs: refs(), changes: { due: '2026-12-31', priority: 'high' } }, 'Mac'),
		];
		for (const run of work) {
			const r = await run();
			expect(r.label).toMatch(/ 3 tasks$/);
			expect(s.history.list()).toHaveLength(1);
			expect(s.all()).not.toEqual(before);
			await s.writer.undo({ id: r.changeId });
			expect(s.all()).toEqual(before);
		}
	});
	it('takes a task and its own subtask together, in either order', async () => {
		const text = ['# Inbox', T('Parent'), `\t${T('Child')}`, `\t\t${T('Deep')}`, '\t- a note', T('Loop 🔁 every week'), `\t${T('Step')}`, T('Last'), ''].join('\n');
		for (const names of [['Parent', 'Child'], ['Child', 'Parent'], ['Deep', 'Parent', 'Child', 'Last'], ['Loop 🔁 every week', 'Step'], ['Step', 'Loop 🔁 every week']]) {
			const s = setup({ [INBOX]: text });
			const before = s.all();
			const refs = () => names.map((n) => s.ref(INBOX, n));
			const back = async (r: { changeId: string | null }, say: string) => {
				expect(s.all(), say).not.toEqual(before);
				await s.writer.undo({ id: r.changeId });
				expect(s.all(), say).toEqual(before);
			};
			for (const [close, open] of [['complete', 'uncomplete'], ['cancel', 'uncancel']] as const) {
				await back(await s.writer[close]({ refs: refs() }, 'Mac'), close);
				const { closed } = await s.writer[close]({ refs: refs() }, 'Mac');
				await s.writer[open]({ closed }, 'Mac');
				expect(s.all(), open).toEqual(before);
			}
			await back(await s.writer.delete({ refs: refs(), includeChildren: true }, 'Mac'), 'delete');
			await back(await s.writer.move({ refs: refs(), projectPath: P('Car') }, 'Mac'), 'move');
			if (!names.includes('Last')) {
				const r = await s.writer.move({ refs: refs(), position: { where: 'under', ref: s.ref(INBOX, 'Last') } }, 'Mac');
				expect(s.vault.get(INBOX).split('\n').filter((l) => l.includes('#task'))).toHaveLength(6);
				await back(r, 'under');
			}
			const edited = await s.writer.edit({ refs: refs(), changes: { due: '2026-12-31' } }, 'Mac');
			expect(edited.tasks).toHaveLength(names.length);
			await back(edited, 'edit');
		}
	});
	it('refuses the same task twice', async () => {
		const s = setup();
		const before = s.all();
		const twice = [s.ref(INBOX, 'Last'), s.ref(INBOX, 'Last')];
		expect((await failure(s.writer.complete({ refs: twice }, 'Mac'))).code).toBe('conflict');
		expect(s.all()).toEqual(before);
	});
	it('one stale ref stops all of it', async () => {
		const s = setup();
		const before = s.all();
		const gone = { ...s.ref(INBOX, 'Last'), raw: T('Never was') };
		for (const call of ['complete', 'cancel', 'delete'] as const) {
			expect((await failure(s.writer[call]({ refs: [s.ref(INBOX, 'Lonely'), gone] }, 'Mac'))).code).toBe('conflict');
		}
		expect((await failure(s.writer.edit({ refs: [s.ref(INBOX, 'Lonely'), gone], changes: { due: null } }, 'Mac'))).code).toBe('conflict');
		expect(s.all()).toEqual(before);
	});
	it('a write that fails part way is rolled back', async () => {
		const s = setup();
		const before = s.all();
		let n = 0;
		s.vault.beforeProcess = (path) => {
			if (++n === 2) s.vault.files.set(path, `changed\n${s.vault.get(path)}`);
		};
		await failure(s.writer.complete({ refs: [s.ref(INBOX, 'Lonely'), s.ref(P('Car'), 'Wash')] }, 'Mac'));
		expect(s.vault.get(INBOX)).toBe(before[INBOX]);
		expect(s.vault.get(P('Car'))).toBe(`changed\n${before[P('Car')]}`);
	});
	it('edits return every task, and the title needs a single one', async () => {
		const s = setup();
		const r = await s.writer.edit({ refs: [s.ref(INBOX, 'Lonely'), s.ref(INBOX, 'Last')], changes: { due: '2026-12-31' } }, 'Mac');
		expect(r.tasks?.map((t) => t.text)).toEqual(['Lonely', 'Last']);
		expect((await failure(() => s.writer.edit({ refs: [s.ref(INBOX, 'Parent'), s.ref(P('Car'), 'Wash')], changes: { text: 'x' } }, 'Mac'))).code).toBe('bad_request');
	});
});

describe('moving and adding by position', () => {
	const lines = (s: ReturnType<typeof setup>, path = INBOX) => s.vault.get(path).split('\n');
	it('moves to the Inbox, to a someday project, and never to a finished one', async () => {
		const s = setup();
		await s.writer.move({ ref: s.ref(P('Car'), 'Wash'), projectPath: null }, 'Mac');
		expect(lines(s).slice(-2)).toEqual([T('Wash'), '']);
		await s.writer.move({ ref: s.ref(INBOX, 'Wash'), projectPath: P('Trip') }, 'Mac');
		expect(s.vault.get(P('Trip'))).toContain(T('Wash'));
		expect((await failure(s.writer.move({ ref: s.ref(INBOX, 'Last'), projectPath: P('Old') }, 'Mac'))).code).toBe('not_found');
	});
	it('reorders, nests and lifts out within a note, and undo restores it', async () => {
		const s = setup();
		const before = s.vault.get(INBOX);
		const move = (text: string, where: string, to: string) => s.writer.move({ ref: s.ref(INBOX, text), position: { where, ref: s.ref(INBOX, to) } }, 'Mac');
		const undo = async (r: { changeId: string | null }) => { await s.writer.undo({ id: r.changeId }); expect(s.vault.get(INBOX)).toBe(before); };

		let r = await move('Last', 'before', 'Parent');
		expect(lines(s).slice(0, 3)).toEqual(['# Inbox', T('Last'), T('Parent')]);
		await undo(r);
		r = await move('Last', 'after', 'Parent');
		expect(lines(s).slice(4, 7)).toEqual(['\t- another', T('Last'), T('Water 🔁 every week')]);
		await undo(r);
		r = await move('Parent', 'under', 'Lonely');
		expect(lines(s).slice(2, 7)).toEqual([T('Lonely'), `\t${T('Parent')}`, `\t\t${T('Child')}`, '\t\t- a note', '\t\t- another']);
		await undo(r);
		r = await move('Child', 'after', 'Parent');
		expect(lines(s).slice(1, 5)).toEqual([T('Parent'), '\t- a note', '\t- another', T('Child')]);
		await undo(r);
	});
	it('moves several tasks from different notes in the order given', async () => {
		const s = setup();
		const before = s.all();
		const r = await s.writer.move({ refs: [s.ref(P('Car'), 'Wash'), s.ref(INBOX, 'Last')], position: { where: 'before', ref: s.ref(INBOX, 'Lonely') } }, 'Mac');
		expect(lines(s).slice(-4)).toEqual([T('Wash'), T('Last'), T('Lonely'), '']);
		await s.writer.undo({ id: r.changeId });
		expect(s.all()).toEqual(before);
	});
	it('refuses to move a task into itself, and does nothing when it is already there', async () => {
		const s = setup();
		const before = s.all();
		const e = await failure(s.writer.move({ ref: s.ref(INBOX, 'Parent'), position: { where: 'under', ref: s.ref(INBOX, 'Child') } }, 'Mac'));
		expect(e.code).toBe('invalid_task');
		const r = await s.writer.move({ ref: s.ref(INBOX, 'Last'), position: { where: 'after', ref: s.ref(INBOX, 'Lonely') } }, 'Mac');
		expect(r).toMatchObject({ changeId: null });
		expect(s.all()).toEqual(before);
	});
	it('adds beside a task, indented like it, with notes', async () => {
		const s = setup();
		const r = await s.writer.add({ fields: { text: 'New' }, notes: 'one\n\n  two\n- [ ] #task three', position: { where: 'before', ref: s.ref(INBOX, 'Child') } }, 'Mac');
		expect(lines(s).slice(1, 7)).toEqual([T('Parent'), `\t${T('New')}`, '\t\t- one', '\t\t\t- two', '\t\t- \\[ ] #task three', `\t${T('Child')}`]);
		expect(r.task).toMatchObject({ text: 'New' });
		await s.writer.undo({ id: r.changeId });
		expect(s.vault.get(INBOX)).toBe(inbox);
	});
	it('adds to a someday project with notes under the actions heading', async () => {
		const s = setup();
		await s.writer.add({ fields: { text: 'Visa' }, projectPath: P('Trip'), notes: 'ask Sam' }, 'Mac');
		expect(s.vault.get(P('Trip'))).toContain(`${T('Pack')}\n${T('Visa')}\n\t- ask Sam\n`);
	});
});

describe('notes', () => {
	const apply = (lines: string[], text: string) => applySplices(lines, noteSplices(lines, 0, parseNotes(text), '\t', config)).lines;
	const block = [T('A'), '\t- one', `\t${T('Sub')}`, '\t\t- under sub', '\t* two', '\t\t1. deep', `\t- [x] #task Done`, '\t\t- under done', '\tplain', T('B')];
	it('reads a task’s own notes, without those of its subtasks', () => {
		expect(notesText(block, 0, config)).toBe('one\ntwo\n\tdeep\nplain');
	});
	it('changes nothing when the text is the same', () => {
		expect(apply(block, notesText(block, 0, config))).toEqual(block);
	});
	it('rewords, adds and removes notes and leaves every subtask alone', () => {
		expect(apply(block, 'one\nTWO\n\tdeep\nplain')).toEqual(block.map((l) => (l === '\t* two' ? '\t* TWO' : l)));
		expect(apply(block, 'one\ntwo\n\tdeep\nplain\nlast')).toEqual([...block.slice(0, 9), '\t- last', T('B')]);
		expect(apply(block, 'zero\none\ntwo\n\tdeep\nplain')[1]).toBe('\t- zero');
		const none = apply(block, '');
		expect(none).toEqual([T('A'), `\t${T('Sub')}`, '\t\t- under sub', `\t- [x] #task Done`, '\t\t- under done', T('B')]);
		expect(apply([T('A'), T('B')], 'x\ny')).toEqual([T('A'), '\t- x', '\t- y', T('B')]);
	});
	it('every edit gives back the text that was asked for, with the subtasks untouched', () => {
		const texts = ['', 'one', 'plain\none', 'a\nb\nc\nd\ne\nf', 'two\n\tdeep\n\tdeeper', 'one\n\tx\nplain', 'deep\ntwo'];
		const keep = (l: string[]) => l.filter((x) => x.includes('#task') || x.includes('under'));
		for (const t of texts) {
			const out = apply(block, t);
			expect(notesText(out, 0, config), t).toBe(t);
			expect(keep(out), t).toEqual(keep(block));
		}
	});
	it('holds for every small arrangement of notes and subtasks', () => {
		let seed = 7;
		const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const outline = (n: number) => {
			let depth = 0;
			return Array.from({ length: n }, (_, i) => {
				depth = i === 0 ? 0 : pick(Math.min(depth + 2, 3));
				return { depth, text: 'abcd'[pick(4)]! };
			});
		};
		for (let run = 0; run < 4000; run++) {
			const before = [T('A'), ...outline(pick(6)).flatMap((n) => [
				...(pick(3) === 0 ? [`${'\t'.repeat(1 + pick(2))}${pick(2) ? T('sub') : '- [x] #task sub'}`] : []),
				`${'\t'.repeat(n.depth + 1)}- ${n.text}`,
			]), T('B')];
			const wanted = outline(pick(6)).map((n) => '\t'.repeat(n.depth) + n.text).join('\n');
			const out = apply(before, wanted);
			const say = JSON.stringify({ before, wanted, out });
			expect(notesText(out, 0, config), say).toBe(wanted);
			expect(out.filter((l) => l.includes('#task')), say).toEqual(before.filter((l) => l.includes('#task')));
		}
	});
	it('a note can never become a task', () => {
		expect(apply([T('A')], '[ ] #task x')).toEqual([T('A'), '\t- \\[ ] #task x']);
	});
	it('edits notes through the API, and refuses if they changed meanwhile', async () => {
		const s = setup();
		const r = await s.writer.edit({ ref: s.ref(INBOX, 'Parent'), changes: { due: '2026-12-31' }, notes: 'a note\nnew', notesWere: 'a note\nanother' }, 'Mac');
		expect(s.vault.get(INBOX)).toContain(`${T('Parent')} 📅 2026-12-31\n\t${T('Child')}\n\t- a note\n\t- new\n`);
		await s.writer.undo({ id: r.changeId });
		expect(s.vault.get(INBOX)).toBe(inbox);
		const e = await failure(s.writer.edit({ ref: s.ref(INBOX, 'Parent'), notes: 'x', notesWere: 'something else' }, 'Mac'));
		expect(e.code).toBe('conflict');
		expect(s.vault.get(INBOX)).toBe(inbox);
	});
});

describe('uncomplete and uncancel', () => {
	it('restores a task with its subtasks, byte for byte', async () => {
		for (const [close, open] of [['complete', 'uncomplete'], ['cancel', 'uncancel']] as const) {
			const s = setup();
			const done = await s.writer[close]({ refs: [s.ref(INBOX, 'Parent'), s.ref(INBOX, 'Lonely')] }, 'Mac');
			expect(s.vault.get(INBOX)).not.toContain(T('Child'));
			const r = await s.writer[open]({ closed: done.closed }, 'Mac');
			expect(s.vault.get(INBOX)).toBe(inbox);
			expect(r.tasks).toHaveLength(2);
			expect(r.message).toBeNull();
		}
	});
	it('works after the lines around it changed, where undo refuses', async () => {
		const s = setup();
		const done = await s.writer.complete({ ref: s.ref(INBOX, 'Parent') }, 'Mac');
		const edited = s.vault.get(INBOX).replace('# Inbox', '# Inbox\nintro').replace('\t- a note', '\t- a changed note').replace(T('Water 🔁 every week'), T('Something else'));
		s.vault.files.set(INBOX, edited);
		expect((await failure(s.writer.undo({ id: done.changeId }))).code).toBe('conflict');
		await s.writer.uncomplete({ closed: done.closed }, 'Mac');
		expect(s.vault.get(INBOX)).toBe(['# Inbox', 'intro', T('Parent'), `\t${T('Child')}`, '\t- a changed note', '\t- another', T('Something else'), T('Lonely'), T('Last'), ''].join('\n'));
	});
	it('removes an untouched next occurrence, and keeps a changed one and says so', async () => {
		const s = setup();
		const water = T('Water 🔁 every week');
		let done = await s.writer.complete({ ref: s.ref(INBOX, 'Water 🔁 every week') }, 'Mac');
		expect(s.vault.get(INBOX)).toContain('- [x] #task Water');
		await s.writer.uncomplete({ closed: done.closed }, 'Mac');
		expect(s.vault.get(INBOX)).toBe(inbox);

		done = await s.writer.complete({ ref: s.ref(INBOX, 'Water 🔁 every week') }, 'Mac');
		s.vault.files.set(INBOX, s.vault.get(INBOX).replace(water, `${water}\n\t- added since`));
		const r = await s.writer.uncomplete({ closed: done.closed }, 'Mac');
		expect(r.message).toMatch(/left alone/);
		expect(s.vault.get(INBOX)).toContain(`${water}\n\t- added since\n${water}\n`);
	});
	it('restores a repeating task that had subtasks', async () => {
		const text = [T('Trip 🔁 every week'), `\t${T('Pack')}`, '\t- list', T('After'), ''].join('\n');
		const s = setup({ [INBOX]: text });
		const done = await s.writer.complete({ ref: s.ref(INBOX, 'Trip 🔁 every week') }, 'Mac');
		expect(s.vault.get(INBOX).split('\n')).toHaveLength(8);
		s.vault.files.set(INBOX, s.vault.get(INBOX).replace(T('After'), T('Changed')));
		await s.writer.uncomplete({ closed: done.closed }, 'Mac');
		expect(s.vault.get(INBOX)).toBe(text.replace(T('After'), T('Changed')));
	});
	it('refuses when the closed line is gone, and refuses anything that is not a closed task', async () => {
		const s = setup();
		const done = await s.writer.complete({ ref: s.ref(INBOX, 'Lonely') }, 'Mac');
		s.vault.files.set(INBOX, s.vault.get(INBOX).replace('[x] #task Lonely', '[x] #task Reworded'));
		const now = s.vault.get(INBOX);
		expect((await failure(s.writer.uncomplete({ closed: done.closed }, 'Mac'))).code).toBe('conflict');
		const forged = { ...done.closed![0]!, now: '# Inbox', after: ['# Inbox'] };
		expect((await failure(s.writer.uncomplete({ closed: [forged] }, 'Mac'))).code).toBe('bad_request');
		expect((await failure(s.writer.uncancel({ closed: done.closed }, 'Mac'))).code).toBe('bad_request');
		expect(s.vault.get(INBOX)).toBe(now);
	});
	it('undoing an uncomplete completes the task again', async () => {
		const s = setup();
		const done = await s.writer.complete({ ref: s.ref(INBOX, 'Parent') }, 'Mac');
		const closed = s.vault.get(INBOX);
		const r = await s.writer.uncomplete({ closed: done.closed }, 'Mac');
		await s.writer.undo({ id: r.changeId });
		expect(s.vault.get(INBOX)).toBe(closed);
	});
});

describe('lists', () => {
	const LIST = '6. Lists/Films.md';
	const text = ['Intro', '', '## Watch', '* Alien', '* Heat', '', '## Seen', 'Prose.', ''].join('\n');
	it('appends under a heading and at the end, joining the list it follows, and can be undone', async () => {
		const s = setup({ [LIST]: text });
		const { headings } = await s.writer.headings({ path: LIST });
		expect(headings).toEqual([{ level: 2, title: 'Watch', line: 2 }, { level: 2, title: 'Seen', line: 6 }]);
		const r = await s.writer.append({ path: LIST, text: ' Ran \n', heading: headings[0] }, 'Mac');
		expect(s.vault.get(LIST)).toBe(text.replace('* Heat\n', '* Heat\n* Ran\n'));
		await s.writer.undo({ id: r.changeId });
		expect(s.vault.get(LIST)).toBe(text);
		await s.writer.append({ path: LIST, text: 'More' }, 'Mac');
		expect(s.vault.get(LIST)).toBe(`${text.trimEnd()}\n\nMore\n`);
	});
	it('refuses a missing note or heading, and reading headings is a read', async () => {
		const s = setup({ [LIST]: text });
		expect((await failure(s.writer.append({ path: '6. Lists/None.md', text: 'x' }, 'Mac'))).code).toBe('not_found');
		expect((await failure(s.writer.append({ path: LIST, text: 'x', heading: { title: 'Gone', level: 2 } }, 'Mac'))).code).toBe('conflict');
		expect(s.vault.get(LIST)).toBe(text);
		for (const method of ['lists.headings', 'ui.open']) expect(READ_METHODS.has(method)).toBe(true);
		const request = { protocol: 1, id: 'a'.repeat(32), vaultPath: '/v', startBy: new Date(5000).toISOString(), readOnly: true, method: 'lists.append', params: {} };
		expect(checkRequest(request, { vaultPath: '/v', now: 0, seen: () => false })).toMatchObject({ ok: false, error: { code: 'read_only' } });
	});
});

describe('project order', () => {
	const make = (name: string, order: number | null): Project => ({ path: name, name, status: 'active', area: null, parentPath: null, sequential: false, ongoing: false, start: null, due: null, order });
	it('sorts numbered projects first, then the rest by name', () => {
		expect([make('b', null), make('a', null), make('z', 5), make('y', 5)].sort(compareProjects).map((p) => p.name)).toEqual(['y', 'z', 'a', 'b']);
	});
	it('puts a project exactly where asked, whatever the numbers were', () => {
		const sets = [[null, null, null], [10, 20, 30], [1, 2, 3], [10, null, null], [5, 5, null], [-3, 0, 1]];
		for (const orders of sets) {
			for (let index = 0; index <= orders.length; index++) {
				const siblings = orders.map((o, i) => make(`p${i}`, o)).sort(compareProjects);
				const wanted = siblings.map((p) => p.path);
				wanted.splice(index, 0, 'aa');
				const edits = placeInOrder(siblings, 'aa', index);
				const after = [...siblings, make('aa', null)].map((p) => ({ ...p, order: edits.get(p.path) ?? p.order ?? null })).sort(compareProjects);
				expect(after.map((p) => p.path), `${orders} at ${index}`).toEqual(wanted);
			}
		}
	});
	it('writes one number when there is room', () => {
		expect([...placeInOrder([make('a', 10), make('b', 20)], 'x', 1)]).toEqual([['x', 15]]);
	});
});

describe('projects', () => {
	const tree = {
		[P('House')]: note(['status: active', 'area: "[[Hubs/Home|Home]]"', 'due: ']),
		[P('Kitchen')]: note(['status: active', 'area: "[[Hubs/Home|Home]]"', 'parent: "[[House]]"'], T('Paint')),
		[P('Tiles')]: note(['status: completed', 'area: "[[Hubs/Home|Home]]"', 'parent: "[[Kitchen]]"']),
	};
	const one = async (s: ReturnType<typeof setup>, name: string) => (await s.fresh()).projects.get(P(name))!;
	it('sets properties, and one undo restores every byte', async () => {
		const s = setup(tree);
		const before = s.all();
		const r = await s.projects.update({ path: P('House'), changes: { status: 'on-hold', start: '2027-01-01', due: '2027-02-01', sequential: true, order: 30 } }, 'Mac');
		expect(await one(s, 'House')).toMatchObject({ status: 'on-hold', start: '2027-01-01', due: '2027-02-01', sequential: true, order: 30 });
		expect(r.project).toMatchObject({ status: 'on-hold', kind: 'onHold' });
		await s.writer.undo({ id: r.changeId });
		expect(s.all()).toEqual(before);
	});
	it('changing the area takes every sub-project along, finished ones too, and keeps the link as written', async () => {
		const s = setup(tree);
		const before = s.all();
		const r = await s.projects.update({ path: P('House'), changes: { area: 'Travel' } }, 'Mac');
		for (const name of ['House', 'Kitchen', 'Tiles']) expect((await one(s, name)).area).toBe('Travel');
		await s.writer.undo({ id: r.changeId });
		expect(s.all()).toEqual(before);
		await s.projects.update({ path: P('Trip'), changes: { area: 'Home' } }, 'Mac');
		expect(s.vault.get(P('Trip'))).toContain('area: "[[Hubs/Home|Home]]"');
	});
	it('moving under a parent takes on its area, and a loop is refused', async () => {
		const s = setup(tree);
		await s.projects.update({ path: P('Trip'), changes: { parent: P('House') } }, 'Mac');
		expect(await one(s, 'Trip')).toMatchObject({ parentPath: P('House'), area: 'Home' });
		const before = s.all();
		for (const parent of [P('House'), P('Tiles')]) {
			expect((await failure(s.projects.update({ path: P('House'), changes: { parent } }, 'Mac'))).code).toBe('invalid_project');
		}
		expect((await failure(s.projects.update({ path: P('House'), changes: { parent: P('Nope') } }, 'Mac'))).code).toBe('not_found');
		expect(s.all()).toEqual(before);
	});
	it('places a project among its siblings with one undo', async () => {
		const s = setup(tree);
		const before = s.all();
		const r = await s.projects.update({ path: P('House'), place: { before: P('Car') } }, 'Mac');
		const names = [...(await s.fresh()).projects.values()].filter((p) => p.area === 'Home' && !p.parentPath).sort(compareProjects).map((p) => p.name);
		expect(names).toEqual(['House', 'Car']);
		await s.writer.undo({ id: r.changeId });
		expect(s.all()).toEqual(before);
	});
	it('creates a sibling, and undo trashes it only while it is unchanged', async () => {
		const s = setup(tree);
		const before = s.all();
		const add = () => s.projects.create({ name: 'Garden: new', parent: P('House'), sequential: true, place: { after: P('Kitchen') } }, 'Mac');
		let r = await add();
		expect(r.projectPath).toBe(P('Garden new'));
		expect(await one(s, 'Garden new')).toMatchObject({ status: 'active', area: 'Home', parentPath: P('House'), sequential: true });
		await s.writer.undo({ id: r.changeId });
		expect(s.all()).toEqual(before);
		r = await add();
		s.vault.files.set(P('Garden new'), `${s.vault.get(P('Garden new'))}typed since`);
		const kept = s.all();
		expect((await failure(s.writer.undo({ id: r.changeId }))).code).toBe('conflict');
		expect(s.all()).toEqual(kept);
	});
	it('a project without an area gets no empty link, and nothing is created for a bad request', async () => {
		const s = setup();
		await s.projects.create({ name: 'Loose' }, 'Mac');
		expect(s.vault.get(P('Loose'))).toContain('\narea:\n');
		for (const bad of [{ name: 'X', parent: P('Nope') }, { name: 'X', place: { after: P('Nope') } }]) await failure(s.projects.create(bad, 'Mac'));
		await failure(() => s.projects.create({ name: 'X', due: 'soon' }, 'Mac'));
		expect(s.calls).toEqual(['create Loose']);
	});
	it('renames with its links, refuses a clash, and undoes both the name and earlier changes', async () => {
		const s = setup(tree);
		const before = s.all();
		const done = await s.writer.complete({ ref: s.ref(P('Kitchen'), 'Paint') }, 'Mac');
		const r = await s.projects.rename({ path: P('Kitchen'), name: 'Cookhouse' }, 'Mac');
		expect(await one(s, 'Tiles')).toMatchObject({ parentPath: P('Cookhouse') });
		expect((await failure(s.projects.rename({ path: P('Cookhouse'), name: 'house' }, 'Mac'))).code).toBe('project_exists');
		await s.writer.undo({ id: r.changeId });
		await s.writer.undo({ id: done.changeId });
		expect(s.all()).toEqual(before);
	});
	it('a rename can’t be undone over a note that has taken the old name', async () => {
		const s = setup(tree);
		const r = await s.projects.rename({ path: P('Kitchen'), name: 'Cookhouse' }, 'Mac');
		s.vault.files.set(P('Kitchen'), 'new');
		expect((await failure(s.writer.undo({ id: r.changeId }))).code).toBe('project_exists');
		expect(s.vault.get(P('Kitchen'))).toBe('new');
	});
	it('turns a task into a sub-project', async () => {
		const s = setup(tree);
		await s.writer.toProject({ ref: s.ref(INBOX, 'Lonely'), name: 'Lonely', parent: P('House'), sequential: false }, 'Mac');
		expect(await one(s, 'Lonely')).toMatchObject({ parentPath: P('House'), area: 'Home', sequential: false });
		expect(s.vault.get(INBOX)).not.toContain('Lonely');
	});
});

describe('history', () => {
	it('keeps at least 200 changes', () => {
		expect(HISTORY_LIMIT).toBeGreaterThanOrEqual(200);
	});
});
