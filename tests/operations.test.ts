import { describe, expect, it } from 'vitest';
import {
	addTask,
	cancelTasks,
	completeTasks,
	deleteBlocks,
	moveTaskIntoProject,
	moveTasks,
	readBlocks,
	replaceTask,
	setProjectProperty,
} from '../src/data/operations';
import { cancelLine, projectNameFrom, retitleLine } from '../src/data/taskLine';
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
		expect(vault.get('4. Projects/Empty.md')).toBe('## Actions\n- [ ] #task Child one\n\n## Ideas & Notes\n\ntext\n');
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

describe('delete', () => {
	it('removes the line with its children and leaves the rest', async () => {
		const vault = vaultWith();
		const blocks = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Parent')]);
		await deleteBlocks(vault, blocks);
		expect(vault.get(INBOX)).toBe(
			'---\ndate-created: 2026.12.07\n---\n\n- [ ] #task Same text\n- [ ] #task Same text\n- [ ] #task Water plants 🔁 every week when done\n',
		);
		expect(vault.writes).toEqual([INBOX]);
	});

	it('deletes only the selected one of two identical tasks', async () => {
		const vault = vaultWith();
		const blocks = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Same text', 1)]);
		await deleteBlocks(vault, blocks);
		expect(vault.get(INBOX).match(/Same text/g)).toHaveLength(1);
	});

	it('refuses, writing nothing, if the line changed', async () => {
		const vault = vaultWith();
		const blocks = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Water plants 🔁 every week when done')]);
		vault.files.set(INBOX, vault.get(INBOX).replace('Water plants', 'Water the plants'));
		await expect(deleteBlocks(vault, blocks)).rejects.toThrow(ConflictError);
		expect(vault.writes).toEqual([]);
	});

	it('can be undone', async () => {
		const vault = vaultWith();
		const blocks = await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Parent')]);
		const changes = await deleteBlocks(vault, blocks);
		await revert(vault, changes);
		expect(vault.get(INBOX)).toBe(inbox);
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

describe('a note without the headings', () => {
	const add = async (content: string, text = '- [ ] #task New') => {
		const vault = new FakeVault({ [PROJECT]: content });
		const changes = await addTask(vault, text, PROJECT, layout);
		return { vault, changes, result: vault.get(PROJECT) };
	};

	it('gets Actions at the very top, below the properties, then Notes, then the rest', async () => {
		const { result } = await add('---\nstatus: active\n---\nSome text\n\n- a list\n');
		expect(result).toBe(
			'---\nstatus: active\n---\n## Actions\n- [ ] #task New\n\n## Ideas & Notes\n\nSome text\n\n- a list\n',
		);
	});

	it('does not double up blank lines when the note already starts with one', async () => {
		const { result } = await add('---\nstatus: active\n---\n\nSome text\n');
		expect(result).toBe('---\nstatus: active\n---\n## Actions\n- [ ] #task New\n\n## Ideas & Notes\n\nSome text\n');
	});

	it('fills an empty note and one with only properties', async () => {
		expect((await add('')).result).toBe('## Actions\n- [ ] #task New\n\n## Ideas & Notes\n');
		expect((await add('---\nstatus: active\n---\n')).result).toBe(
			'---\nstatus: active\n---\n## Actions\n- [ ] #task New\n\n## Ideas & Notes\n',
		);
	});

	it('only adds Actions when Notes already exists further down', async () => {
		const { result } = await add('Intro\n\n## Ideas & Notes\n- idea\n');
		expect(result).toBe('## Actions\n- [ ] #task New\n\nIntro\n\n## Ideas & Notes\n- idea\n');
	});

	it('leaves Notes alone when adding a task to a note that has Actions', async () => {
		const { result } = await add('## Actions\n- [ ] #task Old\n\n## Links\nbody\n');
		expect(result).toBe('## Actions\n- [ ] #task Old\n- [ ] #task New\n\n## Links\nbody\n');
	});

	it('undoes cleanly', async () => {
		const original = '---\nstatus: active\n---\nSome text\n';
		const { vault, changes } = await add(original);
		await revert(vault, changes);
		expect(vault.get(PROJECT)).toBe(original);
	});

	it('adds Notes right after the Actions section when only Notes is missing', async () => {
		const vault = new FakeVault({ [INBOX]: inbox, [PROJECT]: '## Actions\n- [ ] #task Old\n\n## Links\nx\n' });
		await moveTaskIntoProject(
			vault,
			(await readBlocks(vault, [vault.ref(INBOX, '- [ ] #task Parent')]))[0]!,
			PROJECT,
			layout,
			config,
		);
		expect(vault.get(PROJECT)).toBe(
			'## Actions\n- [ ] #task Old\n- [ ] #task Child one\n- [ ] #task plain child\n\n## Ideas & Notes\n- a note\n\t- deeper note\n\n## Links\nx\n',
		);
	});

	it('respects custom headings', async () => {
		const vault = new FakeVault({ [PROJECT]: 'text\n' });
		await addTask(vault, '- [ ] x', PROJECT, { ...layout, actionsHeading: '### Next', notesHeading: '### Log' });
		expect(vault.get(PROJECT)).toBe('### Next\n- [ ] x\n\n### Log\n\ntext\n');
	});
});

describe('project properties', () => {
	const set = async (content: string, key: string, value: string | null) => {
		const vault = new FakeVault({ [PROJECT]: content });
		const changes = await setProjectProperty(vault, PROJECT, key, value);
		return { vault, changes, result: vault.get(PROJECT) };
	};

	it('replaces an existing value, keeping every other line', async () => {
		expect((await set('---\nstatus: active\ndue: 2026-12-01\n---\nbody\n', 'due', '2026-12-25')).result).toBe(
			'---\nstatus: active\ndue: 2026-12-25\n---\nbody\n',
		);
	});

	it('adds a missing property at the end of the frontmatter', async () => {
		expect((await set('---\nstatus: active\n---\nbody\n', 'start', '2026-12-25')).result).toBe(
			'---\nstatus: active\nstart: 2026-12-25\n---\nbody\n',
		);
	});

	it('creates frontmatter when the note has none', async () => {
		expect((await set('body\n', 'status', 'active')).result).toBe('---\nstatus: active\n---\nbody\n');
	});

	it('clears a value but keeps the key, and does nothing to a key that is not there', async () => {
		expect((await set('---\ndue: 2026-12-01\n---\n', 'due', null)).result).toBe('---\ndue:\n---\n');
		const none = await set('---\nstatus: active\n---\n', 'due', null);
		expect(none.changes).toEqual([]);
		expect(none.vault.writes).toEqual([]);
	});

	it('replaces a list value whole, and does not mistake a longer key for the key', async () => {
		expect((await set('---\nstatus:\n  - a\n  - b\ndue-note: x\n---\n', 'status', 'active')).result).toBe(
			'---\nstatus: active\ndue-note: x\n---\n',
		);
		expect((await set('---\ndue-note: x\n---\n', 'due', '2026-12-25')).result).toBe(
			'---\ndue-note: x\ndue: 2026-12-25\n---\n',
		);
	});

	it('ignores a "due:" line in the body and writes nothing when the value is unchanged', async () => {
		expect((await set('---\nstatus: a\n---\ndue: 2026-01-01\n', 'due', '2026-12-25')).result).toBe(
			'---\nstatus: a\ndue: 2026-12-25\n---\ndue: 2026-01-01\n',
		);
		expect((await set('---\ndue: 2026-12-25\n---\n', 'due', '2026-12-25')).vault.writes).toEqual([]);
	});

	it('undoes', async () => {
		const original = '---\nstatus: active\n---\nbody\n';
		const { vault, changes } = await set(original, 'start', '2026-12-25');
		await revert(vault, changes);
		expect(vault.get(PROJECT)).toBe(original);
	});
});

describe('retitle', () => {
	const filtered = { ...config, globalFilter: '#task' };

	it('changes only the title and keeps dates, priority and block ids', () => {
		expect(retitleLine('- [ ] #task Buy milk 📅 2026-12-20 ⏫ ^abc', 'Buy milk', 'Buy oat milk', filtered)).toBe(
			'- [ ] #task Buy oat milk 📅 2026-12-20 ⏫ ^abc',
		);
	});

	it('keeps indentation, finds a title the filter was inside, and restores the filter', () => {
		expect(retitleLine('\t- [ ] Call #task Sam back', 'Call Sam back', 'Ring Sam', filtered)).toBe(
			'\t- [ ] #task Ring Sam',
		);
	});

	it('puts a missing global filter back', () => {
		expect(retitleLine('- [ ] #task Old', 'Old', 'New', filtered)).toBe('- [ ] #task New');
	});

	it('collapses whitespace in the new title and refuses a blank one', () => {
		expect(retitleLine('- [ ] #task Old', 'Old', '  New   title ', filtered)).toBe('- [ ] #task New title');
		expect(retitleLine('- [ ] #task Old', 'Old', '   ', filtered)).toBeNull();
	});

	it('returns null when the title is not in the line', () => {
		expect(retitleLine('- [ ] #task Something else', 'Old', 'New', filtered)).toBeNull();
	});

	it('works without a global filter', () => {
		expect(retitleLine('- [ ] Water plants 🔁 every week', 'Water plants', 'Water the plants', { ...config, globalFilter: '' })).toBe(
			'- [ ] Water the plants 🔁 every week',
		);
	});
});
