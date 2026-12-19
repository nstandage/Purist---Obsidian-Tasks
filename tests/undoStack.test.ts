import { describe, expect, it } from 'vitest';
import { cancelTasks, replaceTask } from '../src/data/operations';
import { revert } from '../src/data/transaction';
import { UndoStack, UNDO_LIMIT } from '../src/data/undoStack';
import { config, FakeVault, TODAY } from './fakes';

const NOTE = '6. Lists/Inbox.md';
const original = ['- [ ] #task One', '- [ ] #task Two', '- [ ] #task Three', ''].join('\n');

describe('undo stack', () => {
	it('keeps 20 steps and forgets the oldest past that', () => {
		expect(UNDO_LIMIT).toBe(20);
		const stack = new UndoStack();
		for (let i = 0; i < 25; i++) stack.push({ label: `L${i}`, changes: [] });
		expect(stack.size).toBe(20);
		expect(stack.top()?.label).toBe('L24');
		const labels: string[] = [];
		while (stack.size) labels.push(stack.pop()!.label);
		expect(labels[19]).toBe('L5');
	});

	it('is empty at first', () => {
		const stack = new UndoStack();
		expect(stack.top()).toBeUndefined();
		expect(stack.pop()).toBeUndefined();
	});

	it('undoing steps newest first, including ones that touch the same line, restores the note exactly', async () => {
		const vault = new FakeVault({ [NOTE]: original });
		const stack = new UndoStack();
		const text = ['- [ ] #task Two edited', '- [ ] #task Two edited again'];
		stack.push({ label: 'Edit', changes: await replaceTask(vault, vault.ref(NOTE, '- [ ] #task Two'), text[0]!) });
		stack.push({ label: 'Edit', changes: await replaceTask(vault, vault.ref(NOTE, '- [ ] #task Two edited'), text[1]!) });
		stack.push({ label: 'Cancel', changes: await cancelTasks(vault, [vault.ref(NOTE, '- [ ] #task One')], config, TODAY) });
		expect(vault.get(NOTE)).not.toBe(original);

		while (stack.top()) {
			await revert(vault, stack.top()!.changes);
			stack.pop();
		}
		expect(vault.get(NOTE)).toBe(original);
	});
});
