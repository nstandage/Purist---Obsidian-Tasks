import { describe, expect, it } from 'vitest';
import { PendingTasks, refKey } from '../src/data/pendingTasks';

const a = { path: 'Inbox.md', line: 3, raw: '- [ ] a' };
const b = { path: 'Inbox.md', line: 4, raw: '- [ ] b' };

describe('pending tasks', () => {
	it('keys a task by note and line, as its row is', () => {
		expect(refKey(a)).toBe('Inbox.md:3');
	});
	it('claims a task once: a second tap on it gets nothing', () => {
		const pending = new PendingTasks();
		expect(pending.claim([a])).toEqual([a]);
		expect(pending.claim([a])).toEqual([]);
		expect(pending.has('Inbox.md:3')).toBe(true);
	});
	it('claims only the tasks not already pending', () => {
		const pending = new PendingTasks();
		pending.claim([a]);
		expect(pending.claim([a, b])).toEqual([b]);
		expect([...pending.keys()].sort()).toEqual(['Inbox.md:3', 'Inbox.md:4']);
	});
	it('lets a task be tapped again once released', () => {
		const pending = new PendingTasks();
		pending.claim([a]);
		pending.release([a]);
		expect(pending.has('Inbox.md:3')).toBe(false);
		expect(pending.claim([a])).toEqual([a]);
	});
});
