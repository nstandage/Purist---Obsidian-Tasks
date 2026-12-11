import { describe, expect, it } from 'vitest';
import {
	addTask,
	cancelTasks,
	completeTasks,
	moveTaskIntoProject,
	moveTasks,
	readBlocks,
	replaceTask,
} from '../src/data/operations';
import { cancelLine, projectNameFrom } from '../src/data/taskLine';
import { ConflictError, revert } from '../src/data/transaction';
import { config, FakeVault, fakeToggle, layout, TODAY } from './fakes';

const INBOX = '6. Lists/Inbox.md';
const PROJECT = '4. Projects/Car.md';

const inbox = [
	'---',
	'date-created: 2026.12.07',
	'---',
	'',
	'- [ ] #task Parent',
	'\t- [ ] #task Child one',
	'\t- a note',
	'\t\t- deeper note',
	'',
	'\t- [ ] plain child',
	'- [ ] #task Same text',
	'- [ ] #task Same text',
	'- [ ] #task Water plants 🔁 every week when done',
	'',
].join('\n');

const project = [
	'---',
	'status: active',
	'---',
	'## Actions',
	'',
	'- [ ] #task Existing',
	'',
	'## Ideas & Notes',
	'',
	'## Tasks elsewhere linking here',
	'```tasks',
	'not done',
	'```',
	'',
].join('\n');

const vaultWith = () => new FakeVault({ [INBOX]: inbox, [PROJECT]: project });

describe('move', () => {
	it('takes indented children, appends under Actions, writes destination first', async () => {
		const vault = vaultWith();
		const changes = await moveTasks(vault, [vault.ref(INBOX, '- [ ] #task Parent')], PROJECT, layout);
		expect(vault.writes).toEqual([PROJECT, INBOX]);
		expect(vault.get(PROJECT)).toContain(
			[
				'- [ ] #task Existing',
				'- [ ] #task Parent',
				'\t- [ ] #task Child one',
				'\t- a note',
				'\t\t- deeper note',
				'',
				'\t- [ ] plain child',
				'',
				'## Ideas & Notes',
			].join('\n'),
		);
		expect(vault.get(INBOX)).not.toContain('Parent');
		expect(vault.get(INBOX)).not.toContain('deeper note');
		expect(vault.get(INBOX)).toContain('- [ ] #task Same text');
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(inbox);
		expect(vault.get(PROJECT)).toBe(project);
	});

	it('dedents a nested task and creates a missing heading', async () => {
		const vault = vaultWith();
		vault.files.set('4. Projects/Empty.md', 'text\n');
		await moveTasks(vault, [vault.ref(INBOX, '\t- [ ] #task Child one')], '4. Projects/Empty.md', layout);
		expect(vault.get('4. Projects/Empty.md')).toBe('text\n\n## Actions\n- [ ] #task Child one\n');
	});

	it('does not move a selected child twice', async () => {
		const vault = vaultWith();
		await moveTasks(
			vault,
			[vault.ref(INBOX, '- [ ] #task Parent'), vault.ref(INBOX, '\t- [ ] #task Child one')],
			PROJECT,
			layout,
		);
		expect(vault.get(PROJECT).match(/Child one/g)).toHaveLength(1);
	});

	it('moves the chosen one of two identical tasks, and several at once', async () => {
		const vault = vaultWith();
		const second = vault.ref(INBOX, '- [ ] #task Same text', 1);
		await moveTasks(
			vault,
			[second, vault.ref(INBOX, '- [ ] #task Water plants 🔁 every week when done')],
			PROJECT,
			layout,
		);
		expect(vault.get(INBOX).match(/Same text/g)).toHaveLength(1);
		expect(vault.get(PROJECT).indexOf('Same text')).toBeLessThan(vault.get(PROJECT).indexOf('Water plants'));
	});

	it('leaves tasks that are already in the destination', async () => {
		const vault = vaultWith();
		expect(await moveTasks(vault, [vault.ref(PROJECT, '- [ ] #task Existing')], PROJECT, layout)).toEqual([]);
		expect(vault.writes).toEqual([]);
	});

	it('aborts without writing when the source line changed', async () => {
		const vault = vaultWith();
		const ref = vault.ref(INBOX, '- [ ] #task Parent');
		vault.files.set(INBOX, inbox.replace('#task Parent', '#task Parent edited'));
		await expect(moveTasks(vault, [ref], PROJECT, layout)).rejects.toThrow(ConflictError);
		expect(vault.writes).toEqual([]);
	});

	it('rolls the destination back when the source changes mid-move', async () => {
		const vault = vaultWith();
		vault.beforeProcess = (path) => {
			if (path === INBOX) {
				vault.beforeProcess = null;
				vault.files.set(INBOX, inbox.replace('\t- a note', '\t- a note, edited elsewhere'));
			}
		};
		await expect(moveTasks(vault, [vault.ref(INBOX, '- [ ] #task Parent')], PROJECT, layout)).rejects.toThrow(
			ConflictError,
		);
		expect(vault.get(PROJECT)).toBe(project);
		expect(vault.get(INBOX)).toContain('edited elsewhere');
		expect(vault.get(INBOX)).toContain('#task Parent');
	});

	it('keeps CRLF line endings', async () => {
		const vault = new FakeVault({ [INBOX]: '- [ ] #task A\r\n- [ ] #task B\r\n', [PROJECT]: '## Actions\r\n' });
		await moveTasks(vault, [vault.ref(INBOX, '- [ ] #task A')], PROJECT, layout);
		expect(vault.get(PROJECT)).toBe('## Actions\r\n- [ ] #task A\r\n');
		expect(vault.get(INBOX)).toBe('- [ ] #task B\r\n');
	});

	it('ignores headings inside code blocks', async () => {
		const dest = '```\n## Actions\n```\n## Actions\n- [ ] #task x\n';
		const vault = new FakeVault({ [INBOX]: inbox, [PROJECT]: dest });
		await moveTasks(vault, [vault.ref(INBOX, '- [ ] #task Same text')], PROJECT, layout);
		expect(vault.get(PROJECT)).toBe('```\n## Actions\n```\n## Actions\n- [ ] #task x\n- [ ] #task Same text\n');
	});
});

describe('complete', () => {
	it('handles recurrence returning two lines, applied bottom up', async () => {
		const vault = vaultWith();
		const changes = await completeTasks(
			vault,
			[
				vault.ref(INBOX, '- [ ] #task Water plants 🔁 every week when done'),
				vault.ref(INBOX, '- [ ] #task Same text', 1),
				vault.ref(INBOX, '- [ ] #task Parent'),
			],
			fakeToggle,
			config,
		);
		const lines = vault.get(INBOX).split('\n');
		expect(lines).toContain(`- [x] #task Parent ✅ ${TODAY}`);
		expect(lines).toContain('- [ ] #task Same text');
		expect(lines).toContain(`- [x] #task Same text ✅ ${TODAY}`);
		expect(lines).toContain('- [ ] #task Water plants 🔁 every week when done');
		expect(lines).toContain(`- [x] #task Water plants 🔁 every week when done ✅ ${TODAY}`);
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(inbox);
	});

	it('removes the line for on-completion delete, and undo restores it', async () => {
		const original = '- [ ] #task a\n- [ ] #task gone 🏁 delete\n- [ ] #task b\n';
		const vault = new FakeVault({ [INBOX]: original });
		const changes = await completeTasks(vault, [vault.ref(INBOX, '- [ ] #task gone 🏁 delete')], fakeToggle, config);
		expect(vault.get(INBOX)).toBe('- [ ] #task a\n- [ ] #task b\n');
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(original);
	});

	it('toggles through an intermediate status', async () => {
		const vault = new FakeVault({ [INBOX]: '- [ ] #task a\n' });
		const cycle = (l: string) => (l.includes('[ ]') ? l.replace('[ ]', '[/]') : l.replace('[/]', '[x]'));
		await completeTasks(vault, [vault.ref(INBOX, '- [ ] #task a')], cycle, config);
		expect(vault.get(INBOX)).toBe('- [x] #task a\n');
	});

	it('changes nothing in any file if one task is stale', async () => {
		const vault = vaultWith();
		const refs = [
			vault.ref(PROJECT, '- [ ] #task Existing'),
			{ path: INBOX, line: 0, raw: '- [ ] #task not there' },
		];
		await expect(completeTasks(vault, refs, fakeToggle, config)).rejects.toThrow(ConflictError);
		expect(vault.writes).toEqual([]);
	});
});

describe('cancel', () => {
	it.each([
		['- [ ] #task a', `- [-] #task a ❌ ${TODAY}`],
		['\t- [/] #task a 📅 2026-12-24 ^blk-1', `\t- [-] #task a 📅 2026-12-24 ❌ ${TODAY} ^blk-1`],
		['- [ ] #task r 🔁 every week 📅 2026-12-24', `- [-] #task r 🔁 every week 📅 2026-12-24 ❌ ${TODAY}`],
		['> - [ ] #task quoted', `> - [-] #task quoted ❌ ${TODAY}`],
	])('writes %s', (input, output) => {
		expect(cancelLine(input, config, TODAY)).toBe(output);
	});

	it('follows the Tasks format and date settings', () => {
		expect(cancelLine('- [ ] #task a', { ...config, format: 'dataview' }, TODAY)).toBe(
			`- [-] #task a  [cancelled:: ${TODAY}]`,
		);
		expect(cancelLine('- [ ] #task a', { ...config, setCancelledDate: false }, TODAY)).toBe('- [-] #task a');
	});

	it('never creates a next occurrence for a recurring task', async () => {
		const vault = vaultWith();
		await cancelTasks(vault, [vault.ref(INBOX, '- [ ] #task Water plants 🔁 every week when done')], config, TODAY);
		expect(vault.get(INBOX).match(/Water plants/g)).toHaveLength(1);
		expect(vault.get(INBOX).split('\n')).toHaveLength(inbox.split('\n').length);
	});
});

describe('edit and add', () => {
	it('does nothing for an empty edit result', async () => {
		const vault = vaultWith();
		expect(await replaceTask(vault, vault.ref(INBOX, '- [ ] #task Parent'), '')).toEqual([]);
		expect(vault.writes).toEqual([]);
	});

	it('adds under Actions in a project and at the end of the inbox', async () => {
		const vault = vaultWith();
		await addTask(vault, '- [ ] #task New', PROJECT, layout);
		expect(vault.get(PROJECT)).toContain('- [ ] #task Existing\n- [ ] #task New\n\n## Ideas');
		await addTask(vault, '- [ ] #task New', null, layout);
		expect(vault.get(INBOX).endsWith('every week when done\n- [ ] #task New\n')).toBe(true);
	});

	it('creates a missing inbox file', async () => {
		const vault = new FakeVault();
		await addTask(vault, '- [ ] #task New', null, layout);
		expect(vault.get(INBOX)).toBe('- [ ] #task New\n');
	});

	it('puts the first action directly under an empty heading', async () => {
		const vault = new FakeVault({ [PROJECT]: '## Actions\n\n\n\n## Ideas & Notes\n' });
		await addTask(vault, '- [ ] #task New', PROJECT, layout);
		expect(vault.get(PROJECT)).toBe('## Actions\n- [ ] #task New\n\n\n\n## Ideas & Notes\n');
	});
});

describe('undo', () => {
	it('still works after unrelated lines are added above', async () => {
		const vault = vaultWith();
		const changes = await completeTasks(vault, [vault.ref(INBOX, '- [ ] #task Parent')], fakeToggle, config);
		vault.files.set(INBOX, `new first line\n${vault.get(INBOX)}`);
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(`new first line\n${inbox}`);
	});

	it('refuses when an affected line changed, touching no file', async () => {
		const vault = vaultWith();
		const changes = await moveTasks(vault, [vault.ref(INBOX, '- [ ] #task Parent')], PROJECT, layout);
		vault.files.set(PROJECT, vault.get(PROJECT).replace('#task Parent', '#task Parent!'));
		const [before, writes] = [vault.get(INBOX), vault.writes.length];
		await expect(revert(vault, changes)).rejects.toThrow(/Cannot undo/);
		expect(vault.get(INBOX)).toBe(before);
		expect(vault.writes).toHaveLength(writes);
	});

	it('reverts the right one of two identical tasks', async () => {
		const original = '- [ ] #task d\nx\n- [ ] #task d\ny\n';
		const vault = new FakeVault({ [INBOX]: original });
		const changes = await cancelTasks(vault, [vault.ref(INBOX, '- [ ] #task d', 1)], config, TODAY);
		vault.files.set(INBOX, `top\n${vault.get(INBOX)}`);
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(`top\n${original}`);
	});
});

describe('task to project', () => {
	const NEW = '4. Projects/Parent.md';
	const template = '---\nstatus: active\n---\n## Actions\n\n\n\n## Ideas & Notes\n\n\n## Links\n';

	it('sends subtasks to Actions, notes to Notes, and removes the original', async () => {
		const vault = vaultWith();
		vault.files.set(NEW, template);
		const [block] = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Parent')]);
		const changes = await moveTaskIntoProject(vault, block!, NEW, layout, config);
		expect(vault.writes.at(-1)).toBe(INBOX);
		expect(vault.get(NEW)).toBe(
			'---\nstatus: active\n---\n## Actions\n- [ ] #task Child one\n- [ ] #task plain child\n\n\n\n## Ideas & Notes\n- a note\n\t- deeper note\n\n\n## Links\n',
		);
		expect(vault.get(INBOX)).not.toContain('Parent');
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(inbox);
		expect(vault.get(NEW)).toBe(template);
	});

	it('works when both headings are missing', async () => {
		const vault = vaultWith();
		vault.files.set(NEW, '');
		const [block] = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Parent')]);
		const changes = await moveTaskIntoProject(vault, block!, NEW, layout, config);
		expect(vault.get(NEW)).toContain('## Actions\n- [ ] #task Child one');
		expect(vault.get(NEW)).toContain('## Ideas & Notes\n- a note');
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(inbox);
		expect(vault.get(NEW).trim()).toBe('');
	});

	it('leaves the task alone if it changed while the project was being created', async () => {
		const vault = vaultWith();
		vault.files.set(NEW, template);
		const [block] = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Parent')]);
		const edited = inbox.replace('\t- [ ] #task Child one', '\t- [ ] #task Child one!');
		vault.files.set(INBOX, edited);
		await expect(moveTaskIntoProject(vault, block!, NEW, layout, config)).rejects.toThrow(ConflictError);
		expect(vault.get(INBOX)).toBe(edited);
		expect(vault.get(NEW)).toBe(template);
	});

	it('names the project from the description', () => {
		expect(projectNameFrom('Plan [[Trip|the trip]] #context/errand: part 1/2?')).toBe('Plan the trip part 1 2');
		expect(projectNameFrom('See [site](https://example.com) #a ^x1')).toBe('See site');
	});
});
