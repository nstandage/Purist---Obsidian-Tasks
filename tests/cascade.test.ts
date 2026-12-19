import { describe, expect, it } from 'vitest';
import { openDescendantLines, subtasksOf } from '../src/data/cascade';
import { cancelTasks, completeTasks } from '../src/data/operations';
import { copyForRecurrence, recurrenceShift } from '../src/data/taskFields';
import { linkTasks } from '../src/data/tree';
import { revert } from '../src/data/transaction';
import { config, FakeVault, fakeToggle, task, TODAY } from './fakes';

const NOTE = '4. Projects/P.md';

const note = [
	'## Actions',
	'- [ ] #task Parent',
	'\t- a note',
	'\t- [ ] #task Child one',
	'\t\t- [ ] #task Grandchild',
	'\t- [x] #task Done child ✅ 2026-12-01',
	'\t\t- [ ] #task Open under done',
	'\t- [ ] plain checkbox, not a task',
	'\t\t- [ ] #task Under the plain checkbox',
	'\t- [ ] #task Child two',
	'- [ ] #task Sibling',
	'',
].join('\n');

const lines = (text: string) => text.split('\n');

describe('openDescendantLines', () => {
	it('finds open tasks at every depth, skipping finished tasks and what is under them', () => {
		expect(openDescendantLines(lines(note), 1, config)).toEqual([3, 4, 8, 9]);
	});

	it('is empty for a task with nothing under it', () => {
		expect(openDescendantLines(lines(note), 10, config)).toEqual([]);
	});

	it('does not read a checkbox in a code fence as a task', () => {
		const text = ['- [ ] #task A', '\t```', '\t- [ ] #task fake', '\t```', '\t- [ ] #task real'];
		expect(openDescendantLines(text, 0, config)).toEqual([4]);
	});
});

describe('complete with subtasks', () => {
	it('completes the parent and every open descendant in one transaction that one undo restores', async () => {
		const vault = new FakeVault({ [NOTE]: note });
		const changes = await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Parent')], fakeToggle, config);
		const after = lines(vault.get(NOTE));
		expect(after).toContain(`- [x] #task Parent ✅ ${TODAY}`);
		expect(after).toContain(`\t- [x] #task Child one ✅ ${TODAY}`);
		expect(after).toContain(`\t\t- [x] #task Grandchild ✅ ${TODAY}`);
		expect(after).toContain(`\t\t- [x] #task Under the plain checkbox ✅ ${TODAY}`);
		expect(after).toContain(`\t- [x] #task Child two ✅ ${TODAY}`);
		// Under a finished task, a plain checkbox, and the next sibling are left alone.
		expect(after).toContain('\t\t- [ ] #task Open under done');
		expect(after).toContain('\t- [ ] plain checkbox, not a task');
		expect(after).toContain('- [ ] #task Sibling');
		expect(vault.writes).toHaveLength(1);
		await revert(vault, changes);
		expect(vault.get(NOTE)).toBe(note);
	});

	it('leaves the subtasks alone when cascade is off', async () => {
		const vault = new FakeVault({ [NOTE]: note });
		await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Parent')], fakeToggle, config, { cascade: false });
		expect(vault.get(NOTE)).toContain('\t- [ ] #task Child one');
	});

	it('writes each line once when a parent and its child are both selected', async () => {
		const vault = new FakeVault({ [NOTE]: note });
		const changes = await completeTasks(
			vault,
			[vault.ref(NOTE, '\t- [ ] #task Child one'), vault.ref(NOTE, '- [ ] #task Parent'), vault.ref(NOTE, '\t\t- [ ] #task Grandchild')],
			fakeToggle,
			config,
		);
		const after = vault.get(NOTE);
		expect(after.match(/Child one/g)).toHaveLength(1);
		expect(after).toContain(`\t\t- [x] #task Grandchild ✅ ${TODAY}`);
		await revert(vault, changes);
		expect(vault.get(NOTE)).toBe(note);
	});

	it('completes the subtasks of several selected tasks at once', async () => {
		const vault = new FakeVault({ [NOTE]: note });
		await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Parent'), vault.ref(NOTE, '- [ ] #task Sibling')], fakeToggle, config);
		expect(vault.get(NOTE)).not.toContain('- [ ] #task Child');
		expect(vault.get(NOTE)).toContain(`- [x] #task Sibling ✅ ${TODAY}`);
	});

	it('refuses everything if a task under the parent changed since it was read', async () => {
		const vault = new FakeVault({ [NOTE]: note });
		const ref = vault.ref(NOTE, '- [ ] #task Parent');
		vault.files.set(NOTE, note.replace('Parent', 'Parent!'));
		await expect(completeTasks(vault, [ref], fakeToggle, config)).rejects.toThrow();
		expect(vault.writes).toEqual([]);
	});

	it('does not leave a next occurrence of a recurring subtask under a completed parent', async () => {
		const text = ['- [ ] #task Parent', '\t- [ ] #task Weekly 🔁 every week 📅 2026-12-10', ''].join('\n');
		const vault = new FakeVault({ [NOTE]: text });
		await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Parent')], fakeToggle, config);
		expect(vault.get(NOTE)).not.toMatch(/\[ \]/);
	});
});

describe('cancel with subtasks', () => {
	it('cancels the parent and its open descendants, and one undo restores all', async () => {
		const vault = new FakeVault({ [NOTE]: note });
		const changes = await cancelTasks(vault, [vault.ref(NOTE, '- [ ] #task Parent')], config, TODAY);
		const after = lines(vault.get(NOTE));
		expect(after).toContain(`- [-] #task Parent ❌ ${TODAY}`);
		expect(after).toContain(`\t- [-] #task Child one ❌ ${TODAY}`);
		expect(after).toContain(`\t\t- [-] #task Grandchild ❌ ${TODAY}`);
		expect(after).toContain('\t\t- [ ] #task Open under done');
		await revert(vault, changes);
		expect(vault.get(NOTE)).toBe(note);
	});
});

describe('recurring parent', () => {
	const week = [
		'- [ ] #task Review 🔁 every week 📅 2026-12-10',
		'\t- a note about it',
		'\t- [ ] #task Inbox zero 🛫 2026-12-08 ⏳ 2026-12-09 📅 2026-12-10 🆔 abc123',
		'\t\t- [ ] #task Deeper',
		'\t- [x] #task Already done ✅ 2026-12-09',
		'- [ ] #task After',
		'',
	].join('\n');

	// The Tasks setting "new occurrence above/below" decides the order of the two lines.
	const recurring = (order: 'below' | 'above') => (line: string) => {
		if (!line.includes('🔁')) return fakeToggle(line);
		const done = `${line.replace('[ ]', '[x]')} ✅ ${TODAY}`;
		const fresh = line.replace('2026-12-10', '2026-12-17');
		return order === 'below' ? `${done}\n${fresh}` : `${fresh}\n${done}`;
	};
	const toggleBelow = recurring('below');
	const toggleAbove = recurring('above');

	it('with the new occurrence below: done block first, then the occurrence with unchecked copies shifted by the same days', async () => {
		const vault = new FakeVault({ [NOTE]: week });
		const changes = await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Review 🔁 every week 📅 2026-12-10')], toggleBelow, config);
		expect(lines(vault.get(NOTE))).toEqual([
			'- [x] #task Review 🔁 every week 📅 2026-12-10 ✅ 2026-12-10',
			'\t- a note about it',
			`\t- [x] #task Inbox zero 🛫 2026-12-08 ⏳ 2026-12-09 📅 2026-12-10 🆔 abc123 ✅ ${TODAY}`,
			`\t\t- [x] #task Deeper ✅ ${TODAY}`,
			'\t- [x] #task Already done ✅ 2026-12-09',
			'- [ ] #task Review 🔁 every week 📅 2026-12-17',
			'\t- a note about it',
			'\t- [ ] #task Inbox zero 🛫 2026-12-15 ⏳ 2026-12-16 📅 2026-12-17',
			'\t\t- [ ] #task Deeper',
			'\t- [ ] #task Already done',
			'- [ ] #task After',
			'',
		]);
		await revert(vault, changes);
		expect(vault.get(NOTE)).toBe(week);
	});

	it('with the new occurrence above: occurrence and its copies first, then the done block', async () => {
		const vault = new FakeVault({ [NOTE]: week });
		await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Review 🔁 every week 📅 2026-12-10')], toggleAbove, config);
		const out = lines(vault.get(NOTE));
		expect(out.slice(0, 5)).toEqual([
			'- [ ] #task Review 🔁 every week 📅 2026-12-17',
			'\t- a note about it',
			'\t- [ ] #task Inbox zero 🛫 2026-12-15 ⏳ 2026-12-16 📅 2026-12-17',
			'\t\t- [ ] #task Deeper',
			'\t- [ ] #task Already done',
		]);
		expect(out[5]).toBe('- [x] #task Review 🔁 every week 📅 2026-12-10 ✅ 2026-12-10');
		expect(out[7]).toContain('[x] #task Inbox zero');
		expect(out[8]).toBe(`\t\t- [x] #task Deeper ✅ ${TODAY}`);
		expect(out[out.length - 2]).toBe('- [ ] #task After');
	});

	describe('with every subtask already done', () => {
		const ticked = [
			'- [ ] #task Review 🔁 every week 📅 2026-12-10',
			'\t- a note about it',
			'\t- [x] #task One ✅ 2026-12-08 📅 2026-12-09',
			'\t- [x] #task Two ✅ 2026-12-09',
			'- [ ] #task After',
			'',
		].join('\n');
		const RAW = '- [ ] #task Review 🔁 every week 📅 2026-12-10';
		const copies = ['\t- a note about it', '\t- [ ] #task One 📅 2026-12-16', '\t- [ ] #task Two'];
		const kept = ['\t- a note about it', '\t- [x] #task One ✅ 2026-12-08 📅 2026-12-09', '\t- [x] #task Two ✅ 2026-12-09'];

		it('new occurrence below: the ticked subtasks stay under the done line and the new one gets fresh copies', async () => {
			const vault = new FakeVault({ [NOTE]: ticked });
			const changes = await completeTasks(vault, [vault.ref(NOTE, RAW)], toggleBelow, config);
			expect(lines(vault.get(NOTE))).toEqual([
				`- [x] #task Review 🔁 every week 📅 2026-12-10 ✅ ${TODAY}`,
				...kept,
				'- [ ] #task Review 🔁 every week 📅 2026-12-17',
				...copies,
				'- [ ] #task After',
				'',
			]);
			await revert(vault, changes);
			expect(vault.get(NOTE)).toBe(ticked);
		});

		it('new occurrence above: the new one first with its copies, then the done line with its subtasks', async () => {
			const vault = new FakeVault({ [NOTE]: ticked });
			await completeTasks(vault, [vault.ref(NOTE, RAW)], toggleAbove, config);
			expect(lines(vault.get(NOTE))).toEqual([
				'- [ ] #task Review 🔁 every week 📅 2026-12-17',
				...copies,
				`- [x] #task Review 🔁 every week 📅 2026-12-10 ✅ ${TODAY}`,
				...kept,
				'- [ ] #task After',
				'',
			]);
		});

		it('a recurring parent with only a note under it keeps the note with the done line and copies it', async () => {
			const vault = new FakeVault({ [NOTE]: `${RAW}\n\t- just a note\n` });
			await completeTasks(vault, [vault.ref(NOTE, RAW)], toggleBelow, config);
			expect(lines(vault.get(NOTE)).filter(Boolean)).toEqual([
				`- [x] #task Review 🔁 every week 📅 2026-12-10 ✅ ${TODAY}`,
				'\t- just a note',
				'- [ ] #task Review 🔁 every week 📅 2026-12-17',
				'\t- just a note',
			]);
		});

		it('asks for nothing: there are no open subtasks to count', () => {
			expect(openDescendantLines(lines(ticked), 0, config)).toEqual([]);
		});
	});

	it('a recurring parent with nothing under it completes as before', async () => {
		const vault = new FakeVault({ [NOTE]: '- [ ] #task Water 🔁 every week 📅 2026-12-10\n' });
		await completeTasks(vault, [vault.ref(NOTE, '- [ ] #task Water 🔁 every week 📅 2026-12-10')], toggleBelow, config);
		expect(lines(vault.get(NOTE)).filter(Boolean)).toHaveLength(2);
	});
});

describe('copies for a new occurrence', () => {
	it('reset the box, drop done and cancelled dates, ids and block links, and shift only the dates', () => {
		expect(copyForRecurrence(`\t- [x] #task A 🛫 2026-12-01 📅 2026-12-05 ✅ ${TODAY} 🆔 x1 ^blk`, 7, config)).toBe(
			'\t- [ ] #task A 🛫 2026-12-08 📅 2026-12-12',
		);
		expect(copyForRecurrence('- [-] #task B ❌ 2026-12-01', 3, config)).toBe('- [ ] #task B');
		expect(copyForRecurrence('- [/] #task C ⏳ 2026-12-31', 1, config)).toBe('- [ ] #task C ⏳ 2027-01-01');
		expect(copyForRecurrence('- [ ] #task D 📅 2026-12-05', 0, config)).toBe('- [ ] #task D 📅 2026-12-05');
	});

	it('read the shift from the parent: due, else scheduled, else start', () => {
		expect(recurrenceShift('- [ ] #task r 🔁 every week 📅 2026-12-10', '- [ ] #task r 🔁 every week 📅 2026-12-17', config)).toBe(7);
		expect(recurrenceShift('- [ ] #task r ⏳ 2026-12-10', '- [ ] #task r ⏳ 2026-12-12', config)).toBe(2);
		expect(recurrenceShift('- [ ] #task r', '- [ ] #task r', config)).toBe(0);
	});
});

describe('subtasksOf', () => {
	it('counts open tasks under the chosen ones, not the chosen ones themselves', () => {
		const grand = task({ path: NOTE, line: 2, raw: '\t\t- [ ] g' });
		const child = task({ path: NOTE, line: 1, raw: '\t- [ ] c', children: [{ kind: 'task', line: 2, depth: 0, task: grand }] });
		const parent = task({
			path: NOTE,
			line: 0,
			raw: '- [ ] p',
			children: [
				{ kind: 'task', line: 1, depth: 0, task: child },
				{ kind: 'task', line: 2, depth: 1, task: grand },
			],
		});
		const all = [parent, child, grand];
		linkTasks(all, new Map());
		expect(subtasksOf(all, [parent]).map((t) => t.line)).toEqual([1, 2]);
		expect(subtasksOf(all, [parent, child]).map((t) => t.line)).toEqual([2]);
		expect(subtasksOf(all, [grand])).toEqual([]);
	});
});
