import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/data/apiTypes';
import { ChangeHistory } from '../src/data/changeHistory';
import { parseCheckbox, splitDoc } from '../src/data/lines';
import { DEFAULT_SETTINGS } from '../src/data/settings';
import type { Project, TaskItem } from '../src/data/types';
import { WriteQueue } from '../src/data/writeQueue';
import { ApiWriter, parseRef, type WriteDeps } from '../src/state/apiWrites';
import { config, FakeVault, fakeToggle, task, TODAY } from './fakes';

const INBOX = '6. Lists/Inbox.md';
const CAR = '4. Projects/Car.md';
const ALBUM = '4. Projects/Album.md';
const OLD = '4. Projects/Old.md';

const project = (path: string, status = 'active'): Project => ({
	path, name: path.split('/')[1]!.replace('.md', ''), status, area: null, parentPath: null,
	sequential: false, ongoing: false, start: null, due: null,
});
const projects = new Map([CAR, ALBUM].map((p) => [p, project(p)]).concat([[OLD, project(OLD, 'done')]]) as [string, Project][]);

const inboxText = [
	'# Inbox',
	'- [ ] #task Parent',
	'\t- [ ] #task Child',
	'\t- a note',
	'- [ ] #task Twin',
	'- [ ] #task Twin',
	'- [ ] #task Water 🔁 every week when done',
	'- [ ] #task Lonely',
	'',
].join('\n');
const projectText = (extra = ''): string => ['---', 'status: active', '---', '## Actions', '', extra, '', '## Ideas & Notes', ''].join('\n');

function setup(files: Record<string, string> = {}) {
	const vault = new FakeVault({ [INBOX]: inboxText, [CAR]: projectText('- [ ] #task Fix tyre'), [ALBUM]: projectText(), ...files });
	const history = new ChangeHistory(50, (() => { let n = 0; return () => `c-${String(++n).padStart(6, '0')}`; })());
	const queue = new WriteQueue();
	// Tasks' view of the vault: every checkbox line that is open.
	const fresh = async () => {
		const tasks: TaskItem[] = [];
		for (const [path, content] of vault.files) {
			splitDoc(content).lines.forEach((raw, line) => {
				const box = parseCheckbox(raw);
				if (box && (box.symbol === ' ' || box.symbol === '/')) {
					tasks.push(task({ path, line, raw, text: box.rest.replace('#task', '').trim(), recurrence: raw.includes('🔁') ? 'every week' : '' }));
				}
			});
		}
		return { tasks, projects, config };
	};
	const deps: WriteDeps = {
		vault, queue, history, fresh, settle: async () => {}, toggle: () => fakeToggle,
		settings: () => DEFAULT_SETTINGS, today: () => TODAY,
	};
	return { vault, history, queue, writer: new ApiWriter(deps), fresh };
}

const refOf = (vault: FakeVault, path: string, raw: string, nth = 0, copies = { fileCopies: 1, vaultCopies: 1 }) => ({
	...vault.ref(path, raw, nth), ...copies,
});

async function failure(promise: Promise<unknown>): Promise<ApiError> {
	try { await promise; } catch (e) { return e as ApiError; }
	throw new Error('expected a failure');
}

describe('complete and cancel', () => {
	it('completes a task and records a change', async () => {
		const { vault, writer, history } = setup();
		const ref = refOf(vault, INBOX, '- [ ] #task Lonely');
		const r = await writer.complete({ ref }, 'iPhone');
		expect(vault.get(INBOX)).toContain(`- [x] #task Lonely ✅ ${TODAY}`);
		expect(r).toMatchObject({ label: 'Complete', task: null, message: null });
		expect(r.changeId).toBe('c-000001');
		expect(history.list()[0]).toMatchObject({ id: 'c-000001', device: 'iPhone', label: 'Complete' });
	});
	it('a repeating task returns its next occurrence', async () => {
		const { vault, writer } = setup();
		const r = await writer.complete({ ref: refOf(vault, INBOX, '- [ ] #task Water 🔁 every week when done') }, 'Mac');
		expect(r.task).toMatchObject({ ref: { raw: '- [ ] #task Water 🔁 every week when done' }, recurrence: 'every week' });
	});
	it('cancels', async () => {
		const { vault, writer } = setup();
		await writer.cancel({ ref: refOf(vault, INBOX, '- [ ] #task Lonely') }, 'iPhone');
		expect(vault.get(INBOX)).toContain(`- [-] #task Lonely ❌ ${TODAY}`);
	});
	it('finds a shifted task by its text, and the closest of twins', async () => {
		const { vault, writer } = setup();
		const stale = refOf(vault, INBOX, '- [ ] #task Lonely');
		vault.files.set(INBOX, `new line\nanother\n${vault.get(INBOX)}`);
		await writer.complete({ ref: stale }, 'iPhone');
		expect(vault.get(INBOX)).toContain('- [x] #task Lonely');
		const twin = refOf(vault, INBOX, '- [ ] #task Twin', 1, { fileCopies: 2, vaultCopies: 2 });
		await writer.complete({ ref: twin }, 'iPhone');
		expect(vault.get(INBOX).match(/- \[x\] #task Twin/g)).toHaveLength(1);
	});
	it('refuses with conflict when the copies changed, and writes nothing', async () => {
		const { vault, writer, history } = setup();
		const before = vault.get(INBOX);
		// The snapshot said two twins; another device already completed one.
		vault.files.set(INBOX, before.replace('- [ ] #task Twin\n- [ ] #task Twin', '- [ ] #task Twin'));
		const afterEdit = vault.get(INBOX);
		const err = await failure(writer.complete({ ref: { path: INBOX, line: 4, raw: '- [ ] #task Twin', fileCopies: 2, vaultCopies: 2 } }, 'iPhone'));
		expect(err).toMatchObject({ code: 'conflict', details: { reason: 'copies_changed' } });
		expect(vault.get(INBOX)).toBe(afterEdit);
		expect(history.list()).toHaveLength(0);
	});
	it('a completed twin in another note never gets completed instead', async () => {
		const { vault, writer } = setup({ [CAR]: projectText('- [ ] #task Lonely') });
		// The snapshot saw "Lonely" open in the inbox AND in Car (vaultCopies 2). It was then completed in the inbox.
		vault.files.set(INBOX, vault.get(INBOX).replace('- [ ] #task Lonely', `- [x] #task Lonely ✅ ${TODAY}`));
		const carBefore = vault.get(CAR);
		const err = await failure(writer.complete({ ref: { path: INBOX, line: 7, raw: '- [ ] #task Lonely', fileCopies: 1, vaultCopies: 2 } }, 'iPhone'));
		expect(err).toMatchObject({ code: 'conflict', details: { reason: 'not_found' } });
		expect(vault.get(CAR)).toBe(carBefore);
	});
	it('follows a task that moved to another note when it was unique', async () => {
		const { vault, writer } = setup();
		const ref = refOf(vault, INBOX, '- [ ] #task Lonely');
		vault.files.set(INBOX, vault.get(INBOX).replace('- [ ] #task Lonely\n', ''));
		vault.files.set(CAR, projectText('- [ ] #task Lonely'));
		await writer.complete({ ref }, 'iPhone');
		expect(vault.get(CAR)).toContain(`- [x] #task Lonely ✅ ${TODAY}`);
	});
	it('rejects a malformed ref', async () => {
		const { writer } = setup();
		expect(() => writer.complete({ ref: { path: 'a' } }, 'x')).toThrow(ApiError);
		expect(() => parseRef({ path: 'a', line: -1, raw: 'r', fileCopies: 1, vaultCopies: 1 })).toThrow();
		expect(() => parseRef({ path: 'a', line: 1.5, raw: 'r', fileCopies: 1, vaultCopies: 1 })).toThrow();
	});
});

describe('move', () => {
	it('moves under the destination with its children and returns the task there', async () => {
		const { vault, writer } = setup();
		const r = await writer.move({ ref: refOf(vault, INBOX, '- [ ] #task Parent'), projectPath: ALBUM }, 'iPhone');
		expect(vault.get(ALBUM)).toContain('- [ ] #task Parent\n\t- [ ] #task Child');
		expect(vault.get(INBOX)).not.toContain('Parent');
		expect(r.task).toMatchObject({ ref: { path: ALBUM }, text: 'Parent' });
	});
	it('refuses unknown and inactive destinations', async () => {
		const { vault, writer } = setup();
		const ref = refOf(vault, INBOX, '- [ ] #task Lonely');
		for (const to of ['4. Projects/Nope.md', OLD]) {
			expect(await failure(writer.move({ ref, projectPath: to }, 'x'))).toMatchObject({ code: 'not_found' });
		}
		expect(vault.get(INBOX)).toContain('Lonely');
	});
	it('says so when the task is already there', async () => {
		const { vault, writer } = setup();
		const r = await writer.move({ ref: refOf(vault, CAR, '- [ ] #task Fix tyre'), projectPath: CAR }, 'x');
		expect(r).toMatchObject({ changeId: null, message: 'This task is already in that project.' });
	});
});

describe('delete', () => {
	it('returns has_children with the count unless includeChildren is set', async () => {
		const { vault, writer } = setup();
		const before = vault.get(INBOX);
		const ref = refOf(vault, INBOX, '- [ ] #task Parent');
		expect(await failure(writer.delete({ ref }, 'x'))).toMatchObject({ code: 'has_children', details: { count: 2 } });
		expect(vault.get(INBOX)).toBe(before);
		await writer.delete({ ref, includeChildren: true }, 'x');
		expect(vault.get(INBOX)).not.toContain('Parent');
		expect(vault.get(INBOX)).not.toContain('Child');
		expect(vault.get(INBOX)).toContain('Twin');
	});
	it('deletes a task with no children without being asked', async () => {
		const { vault, writer } = setup();
		await writer.delete({ ref: refOf(vault, INBOX, '- [ ] #task Lonely') }, 'x');
		expect(vault.get(INBOX)).not.toContain('Lonely');
	});
});

describe('undo', () => {
	it('undoes in any order, and forgets the entry', async () => {
		const { vault, writer, history } = setup();
		const a = await writer.complete({ ref: refOf(vault, INBOX, '- [ ] #task Lonely') }, 'x');
		const b = await writer.cancel({ ref: refOf(vault, INBOX, '- [ ] #task Parent') }, 'x');
		await writer.undo({ id: a.changeId }); // the older one first
		expect(vault.get(INBOX)).toContain('- [ ] #task Lonely');
		expect(vault.get(INBOX)).toContain('- [-] #task Parent');
		expect(history.list().map((e) => e.id)).toEqual([b.changeId]);
		await writer.undo({ id: b.changeId });
		expect(vault.get(INBOX)).toBe(inboxText);
	});
	it('answers undo_expired for an unknown id, and for one already undone', async () => {
		const { vault, writer } = setup();
		expect(await failure(Promise.resolve().then(() => writer.undo({ id: 'c-nope' })))).toMatchObject({ code: 'undo_expired' });
		const a = await writer.complete({ ref: refOf(vault, INBOX, '- [ ] #task Lonely') }, 'x');
		await writer.undo({ id: a.changeId });
		expect(await failure(Promise.resolve().then(() => writer.undo({ id: a.changeId })))).toMatchObject({ code: 'undo_expired' });
	});
	it('returns conflict and changes nothing when the lines have changed', async () => {
		const { vault, writer, history } = setup();
		const a = await writer.complete({ ref: refOf(vault, INBOX, '- [ ] #task Lonely') }, 'x');
		vault.files.set(INBOX, vault.get(INBOX).replace(/- \[x\] #task Lonely.*/, '- [x] #task Lonely edited by hand'));
		const edited = vault.get(INBOX);
		expect(await failure(writer.undo({ id: a.changeId }))).toMatchObject({ code: 'conflict' });
		expect(vault.get(INBOX)).toBe(edited);
		expect(history.get(a.changeId!)).toBeDefined(); // still there to retry
	});
	it('undoing a move puts the task back', async () => {
		const { vault, writer } = setup();
		const m = await writer.move({ ref: refOf(vault, INBOX, '- [ ] #task Lonely'), projectPath: CAR }, 'x');
		await writer.undo({ id: m.changeId });
		expect(vault.get(INBOX)).toBe(inboxText);
		expect(vault.get(CAR)).not.toContain('Lonely');
	});
});

describe('history', () => {
	it('keeps only the last 50, newest first', () => {
		const h = new ChangeHistory(50, (() => { let n = 0; return () => `c${n++}`; })());
		for (let i = 0; i < 60; i++) h.add(`L${i}`, 'd', []);
		const list = h.list();
		expect(list).toHaveLength(50);
		expect(list[0]!.label).toBe('L59');
		expect(h.get('c0')).toBeUndefined();
		expect(h.get('c10')).toBeDefined();
	});
	it('is separate from any other history object', () => {
		const ui = new ChangeHistory();
		const api = new ChangeHistory();
		api.add('x', 'd', []);
		expect(ui.list()).toHaveLength(0);
	});
});

describe('the shared queue', () => {
	it('runs writes one at a time, in order, even if one fails', async () => {
		const { queue } = setup();
		const order: string[] = [];
		const slow = queue.run(async () => { await new Promise((r) => setTimeout(r, 30)); order.push('a'); });
		const bad = queue.run(async () => { order.push('b'); throw new Error('x'); });
		const last = queue.run(async () => { order.push('c'); });
		await expect(bad).rejects.toThrow();
		await Promise.all([slow, last]);
		expect(order).toEqual(['a', 'b', 'c']);
	});
	it('API writes wait for a UI write already in the queue', async () => {
		const { vault, writer, queue } = setup();
		let uiDone = false;
		void queue.run(async () => { await new Promise((r) => setTimeout(r, 40)); uiDone = true; });
		await writer.complete({ ref: refOf(vault, INBOX, '- [ ] #task Lonely') }, 'x');
		expect(uiDone).toBe(true);
	});
});


// ---- add and edit, with a Tasks that ignores rules it cannot read ----

import { descriptionOf, readFields } from '../src/data/taskFields';

const PRI = { highest: 0, high: 1, medium: 2, none: 3, low: 4, lowest: 5 } as const;

/** Like Tasks: reads fields off the line, and drops a recurrence rule it does not understand. */
function tasksLike(vault: FakeVault) {
	return async () => {
		const tasks: TaskItem[] = [];
		for (const [path, content] of vault.files) {
			splitDoc(content).lines.forEach((raw, line) => {
				const box = parseCheckbox(raw);
				if (!box || (box.symbol !== ' ' && box.symbol !== '/') || !raw.includes('#task')) return;
				const f = readFields(raw, config) ?? {};
				const understood = f.recurrence && /^every (day|week|month|year|\d+ (days|weeks|months)|weekday)/i.test(f.recurrence);
				tasks.push(task({
					path, line, raw, text: descriptionOf(raw, config) ?? '',
					due: f.due ?? null, start: f.start ?? null, scheduled: f.scheduled ?? null,
					priority: f.priority ? PRI[f.priority as keyof typeof PRI] : 3,
					recurrence: understood ? (f.recurrence as string) : '',
				}));
			});
		}
		return { tasks, projects, config };
	};
}

function setupFields(files: Record<string, string> = {}) {
	const s = setup(files);
	const fresh = tasksLike(s.vault);
	const writer = new ApiWriter({
		vault: s.vault, queue: s.queue, history: s.history, fresh, settle: async () => {},
		toggle: () => fakeToggle, settings: () => DEFAULT_SETTINGS, today: () => TODAY,
	});
	return { ...s, writer };
}

describe('add', () => {
	it('adds to the inbox with the global filter, and returns the task as Tasks sees it', async () => {
		const { vault, writer } = setupFields();
		const r = await writer.add({ projectPath: null, fields: { text: 'Buy strings', due: '2026-12-20', priority: 'high' } }, 'iPhone');
		expect(vault.get(INBOX)).toContain('- [ ] #task Buy strings ⏫ 📅 2026-12-20');
		expect(r.task).toMatchObject({ text: 'Buy strings', due: '2026-12-20', priority: 'high' });
		expect(r.changeId).toMatch(/^c-/);
	});
	it('adds under a live project’s actions heading, and refuses other destinations', async () => {
		const { vault, writer } = setupFields();
		await writer.add({ projectPath: ALBUM, fields: { text: 'Record drums' } }, 'x');
		expect(vault.get(ALBUM)).toMatch(/## Actions\n[\s\S]*- \[ \] #task Record drums/);
		for (const to of ['4. Projects/Nope.md', OLD]) {
			expect(await failure(writer.add({ projectPath: to, fields: { text: 'x' } }, 'x'))).toMatchObject({ code: 'not_found' });
		}
	});
	it('rejects bad fields with invalid_task and names the field, writing nothing', async () => {
		const { vault, writer, history } = setupFields();
		const before = vault.get(INBOX);
		const bad = [
			[{ text: 'a\nb' }, 'text'], [{ text: ' ' }, 'text'], [{ text: 'x', due: '2026-02-30' }, 'due'],
			[{ text: 'x', priority: 'urgent' }, 'priority'], [{ text: 'x', recurrence: 'every day\n' }, 'recurrence'],
		] as const;
		for (const [fields, field] of bad) {
			expect(await failure(writer.add({ projectPath: null, fields }, 'x'))).toMatchObject({ code: 'invalid_task', details: { field } });
		}
		expect(vault.get(INBOX)).toBe(before);
		expect(history.list()).toHaveLength(0);
	});
	it('an invalid recurrence rule leaves the note unchanged (Tasks ignores it, so the add is reverted)', async () => {
		const { vault, writer, history } = setupFields();
		const before = vault.get(INBOX);
		const err = await failure(writer.add({ projectPath: null, fields: { text: 'Water plants', recurrence: 'whenever I feel like it' } }, 'x'));
		expect(err).toMatchObject({ code: 'invalid_task', details: { field: 'recurrence' } });
		expect(vault.get(INBOX)).toBe(before);
		expect(history.list()).toHaveLength(0);
	});
	it('text that ends in a date is refused, because Tasks would read it as a due date', async () => {
		const { vault, writer } = setupFields();
		const before = vault.get(INBOX);
		const err = await failure(writer.add({ projectPath: null, fields: { text: 'Pay rent 📅 2026-12-01' } }, 'x'));
		expect(err).toMatchObject({ code: 'invalid_task' });
		expect(vault.get(INBOX)).toBe(before);
	});
	it('a valid repeating task is kept', async () => {
		const { vault, writer } = setupFields();
		await writer.add({ projectPath: null, fields: { text: 'Water', recurrence: 'every 6 months when done' } }, 'x');
		expect(vault.get(INBOX)).toContain('🔁 every 6 months when done');
	});
	it('can be undone', async () => {
		const { vault, writer } = setupFields();
		const r = await writer.add({ projectPath: null, fields: { text: 'Temp' } }, 'x');
		await writer.undo({ id: r.changeId });
		expect(vault.get(INBOX)).toBe(inboxText);
	});
	it('reports outcome_unknown if the revert itself fails', async () => {
		const { vault, writer } = setupFields();
		const original = vault.process.bind(vault);
		let calls = 0;
		vault.process = async (path, fn) => {
			// Let the add through, then fail the revert.
			if (++calls > 1) throw new Error('disk full');
			return original(path, fn);
		};
		const err = await failure(writer.add({ projectPath: null, fields: { text: 'x', recurrence: 'not a rule at all' } }, 'x'));
		expect(err).toMatchObject({ code: 'outcome_unknown' });
	});
});

describe('a Tasks that never shows the new line', () => {
	// Real Tasks can stop re-reading a note after a rule it can't parse, so the new line never appears.
	function stalled() {
		const s = setupFields();
		const real = tasksLike(s.vault);
		const original = new Map(Object.entries(Object.fromEntries(s.vault.files)));
		const fresh = async () => {
			const r = await real();
			// Only show lines that existed before this test wrote anything.
			return { ...r, tasks: r.tasks.filter((t) => original.get(t.path)?.split('\n').includes(t.raw)) };
		};
		const writer = new ApiWriter({ vault: s.vault, queue: s.queue, history: s.history, fresh, settle: async () => {},
			toggle: () => fakeToggle, settings: () => DEFAULT_SETTINGS, today: () => TODAY });
		return { ...s, writer };
	}
	it('is reverted and the field most likely at fault is named', async () => {
		const { vault, writer, history } = stalled();
		const before = vault.get(INBOX);
		expect(await failure(writer.add({ projectPath: null, fields: { text: 'New', recurrence: 'every blue moon' } }, 'x')))
			.toMatchObject({ code: 'invalid_task', details: { field: 'recurrence' } });
		expect(await failure(writer.edit({ ref: refOf(vault, INBOX, '- [ ] #task Lonely'), changes: { due: '2026-12-25' } }, 'x')))
			.toMatchObject({ code: 'invalid_task', details: { field: 'due' } });
		expect(vault.get(INBOX)).toBe(before);
		expect(history.list()).toHaveLength(0);
	});
});

describe('edit', () => {
	it('changes only the asked fields and returns the task as it is now', async () => {
		const { vault, writer } = setupFields({ [INBOX]: inboxText.replace('- [ ] #task Lonely', '- [ ] #task Lonely ⏫ 📅 2026-12-18 🆔 abc ^blk') });
		const raw = '- [ ] #task Lonely ⏫ 📅 2026-12-18 🆔 abc ^blk';
		const r = await writer.edit({ ref: refOf(vault, INBOX, raw), changes: { due: '2026-12-25', priority: null } }, 'iPhone');
		expect(vault.get(INBOX)).toContain('- [ ] #task Lonely 📅 2026-12-25 🆔 abc ^blk');
		expect(r.task).toMatchObject({ due: '2026-12-25', priority: 'none' });
	});
	it('edits the text and tags', async () => {
		const { vault, writer } = setupFields();
		await writer.edit({ ref: refOf(vault, INBOX, '- [ ] #task Lonely'), changes: { text: 'Lonely planet', addTags: ['travel'] } }, 'x');
		expect(vault.get(INBOX)).toContain('- [ ] #task Lonely planet #travel');
	});
	it('an invalid recurrence rule is reverted and the note is left as it was', async () => {
		const { vault, writer, history } = setupFields();
		const before = vault.get(INBOX);
		const err = await failure(writer.edit({ ref: refOf(vault, INBOX, '- [ ] #task Lonely'), changes: { recurrence: 'every blue moon' } }, 'x'));
		expect(err).toMatchObject({ code: 'invalid_task', details: { field: 'recurrence' } });
		expect(vault.get(INBOX)).toBe(before);
		expect(history.list()).toHaveLength(0);
	});
	it('an edit that changes nothing writes nothing', async () => {
		const { vault, writer, history } = setupFields();
		const r = await writer.edit({ ref: refOf(vault, INBOX, '- [ ] #task Lonely'), changes: { priority: 'none' } }, 'x');
		expect(r).toMatchObject({ changeId: null, task: null });
		expect(history.list()).toHaveLength(0);
	});
	it('refuses a stale ref with conflict', async () => {
		const { vault, writer } = setupFields();
		const ref = refOf(vault, INBOX, '- [ ] #task Lonely');
		vault.files.set(INBOX, vault.get(INBOX).replace('Lonely', 'Lonelier'));
		expect(await failure(writer.edit({ ref, changes: { due: '2026-12-25' } }, 'x'))).toMatchObject({ code: 'conflict' });
	});
	it('edit can be undone', async () => {
		const { vault, writer } = setupFields();
		const r = await writer.edit({ ref: refOf(vault, INBOX, '- [ ] #task Lonely'), changes: { due: '2026-12-25' } }, 'x');
		await writer.undo({ id: r.changeId });
		expect(vault.get(INBOX)).toBe(inboxText);
	});
});

// ---- task to project ----

import { ProjectAnswers } from '../src/data/projectAnswers';

const NEW = '4. Projects/Plan recital.md';
function setupProject(opts: { problem?: string | null; fail?: 'api' | 'note' | null; files?: Record<string, string> } = {}) {
	const s = setup(opts.files);
	const answers = new ProjectAnswers();
	const made: { name: string; answers: { status: string; area: string } }[] = [];
	const writer = new ApiWriter({
		vault: s.vault, queue: s.queue, history: s.history, fresh: s.fresh, settle: async () => {},
		toggle: () => fakeToggle, settings: () => DEFAULT_SETTINGS, today: () => TODAY,
		projectCreationProblem: () => opts.problem ?? null,
		createProject: async (name, a) => {
			made.push({ name, answers: a });
			answers.put(`4. Projects/${name}.md`, a);
			try {
				if (opts.fail === 'note') {
					s.vault.files.set(`4. Projects/${name}.md`, 'status: null\n');
					throw new ApiError('project_setup_failed', `Setup was not finished. The note “4. Projects/${name}.md” was created and left in place.`, { note: `4. Projects/${name}.md` });
				}
				if (opts.fail === 'api') throw new ApiError('project_setup_failed', 'The template did not finish in time.');
				s.vault.files.set(`4. Projects/${name}.md`, projectText());
				return `4. Projects/${name}.md`;
			} finally {
				answers.clear(`4. Projects/${name}.md`);
			}
		},
	});
	return { ...s, writer, made, answers };
}
const projectParams = (vault: FakeVault, raw: string, over = {}) => ({ ref: refOf(vault, INBOX, raw), name: 'Plan recital', status: 'active', area: 'Personal', allowDependents: false, ...over });

describe('toProject', () => {
	it('creates the note with the answers, moves the task and its children in, and removes the task', async () => {
		const { vault, writer, made } = setupProject();
		const r = await writer.toProject(projectParams(vault, '- [ ] #task Parent'), 'iPhone');
		expect(made).toEqual([{ name: 'Plan recital', answers: { status: 'active', area: 'Personal' } }]);
		expect(vault.get(INBOX)).not.toContain('Parent');
		expect(vault.get(NEW)).toContain('- [ ] #task Child'); // the subtask becomes an action
		expect(vault.get(NEW)).toContain('- a note'); // the note goes under Ideas & Notes
		expect(r).toMatchObject({ label: 'Turn into project', projectPath: NEW });
		expect(r.changeId).toMatch(/^c-/);
	});
	it('uses the active status when none is given', async () => {
		const { vault, writer, made } = setupProject();
		await writer.toProject(projectParams(vault, '- [ ] #task Lonely', { status: undefined, area: undefined }), 'x');
		expect(made[0]!.answers).toEqual({ status: 'active', area: '' });
	});
	it('undo restores the task, leaves the new note, and says so', async () => {
		const { vault, writer } = setupProject();
		const r = await writer.toProject(projectParams(vault, '- [ ] #task Lonely'), 'x');
		const u = await writer.undo({ id: r.changeId });
		expect(vault.get(INBOX)).toBe(inboxText);
		expect(vault.files.has(NEW)).toBe(true);
		expect(u.message).toMatch(/leaves the new note/);
	});
	it('is project_creation_not_ready when the setting is off, and touches nothing', async () => {
		const { vault, writer, made } = setupProject({ problem: 'Turn on the setting' });
		const before = [...vault.files.entries()].join();
		expect(await failure(writer.toProject(projectParams(vault, '- [ ] #task Lonely'), 'x'))).toMatchObject({ code: 'project_creation_not_ready', message: 'Turn on the setting' });
		expect(made).toHaveLength(0);
		expect([...vault.files.entries()].join()).toBe(before);
	});
	it('a task that others depend on needs allowDependents, and lists their titles', async () => {
		const files = { [INBOX]: inboxText.replace('- [ ] #task Lonely', '- [ ] #task Lonely 🆔 abc\n- [ ] #task Waiting ⛔ abc') };
		const { vault, writer, made } = setupProject({ files });
		const params = projectParams(vault, '- [ ] #task Lonely 🆔 abc');
		// The fake Tasks does not read ids, so give the writer a view that does.
		const dep = new ApiWriter({
			vault, queue: new WriteQueue(), history: new ChangeHistory(), settle: async () => {}, toggle: () => fakeToggle,
			settings: () => DEFAULT_SETTINGS, today: () => TODAY, projectCreationProblem: () => null,
			createProject: async () => { made.push({ name: 'x', answers: { status: '', area: '' } }); return NEW; },
			fresh: async () => {
				const base = await setup(files).fresh();
				return { ...base, tasks: base.tasks.map((t) => (t.raw.includes('🆔 abc') ? { ...t, id: 'abc' } : t.raw.includes('⛔ abc') ? { ...t, dependsOn: ['abc'], text: 'Waiting' } : t)) };
			},
		});
		expect(await failure(dep.toProject(params, 'x'))).toMatchObject({ code: 'has_dependents', details: { titles: ['Waiting'] } });
		expect(made).toHaveLength(0);
		expect(vault.get(INBOX)).toContain('Lonely');
		await dep.toProject({ ...params, allowDependents: true }, 'x');
		expect(vault.get(INBOX)).not.toContain('Lonely 🆔');
	});
	it('every failure leaves the task alone', async () => {
		for (const fail of ['api', 'note'] as const) {
			const { vault, writer, history } = setupProject({ fail });
			const err = await failure(writer.toProject(projectParams(vault, '- [ ] #task Lonely'), 'x'));
			expect(err).toMatchObject({ code: 'project_setup_failed' });
			expect(vault.get(INBOX)).toBe(inboxText);
			expect(history.list()).toHaveLength(0);
		}
	});
	it('a half-made note is named and not deleted', async () => {
		const { vault, writer } = setupProject({ fail: 'note' });
		const err = await failure(writer.toProject(projectParams(vault, '- [ ] #task Lonely'), 'x'));
		expect(err.details).toMatchObject({ note: NEW });
		expect(err.message).toContain(NEW);
		expect(vault.files.has(NEW)).toBe(true);
	});
	it('a stale ref is a conflict and no project is made', async () => {
		const { vault, writer, made } = setupProject();
		const params = projectParams(vault, '- [ ] #task Lonely');
		vault.files.set(INBOX, vault.get(INBOX).replace('Lonely', 'Changed'));
		expect(await failure(writer.toProject(params, 'x'))).toMatchObject({ code: 'conflict' });
		expect(made).toHaveLength(0);
	});
	it('rejects an unusable name', async () => {
		const { vault, writer } = setupProject();
		expect(() => writer.toProject(projectParams(vault, '- [ ] #task Lonely', { name: '###' }), 'x')).toThrow(ApiError);
	});
});

describe('ProjectAnswers', () => {
	it('gives the answers once, then null, so the template asks as usual', () => {
		const a = new ProjectAnswers();
		a.put('4. Projects/X.md', { status: 'active', area: 'Home' });
		expect(a.take('4. Projects/Other.md')).toBeNull();
		expect(a.take('4. Projects/X.md')).toEqual({ status: 'active', area: 'Home' });
		expect(a.take('4. Projects/X.md')).toBeNull();
	});
	it('clear removes them whatever happened', () => {
		const a = new ProjectAnswers();
		a.put('p', { status: 's', area: 'a' });
		a.clear('p');
		expect(a.has('p')).toBe(false);
	});
});
