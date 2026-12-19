import { describe, expect, it } from 'vitest';
import { childParts, childrenOf, describeChildren, noteText, notesOnly } from '../src/data/children';
import { loadSettings } from '../src/data/settings';
import type { TaskItem } from '../src/data/types';
import { buildContent } from '../src/state/content';
import { config, task, TODAY } from './fakes';

const lines = [
	'- [ ] #task Parent',
	'\t- a note',
	'\t\t- deeper note with [[Link]]',
	'\t- [ ] #task Open child',
	'\t\t- note under the child',
	'\t- [x] #task Done child ✅ 2026-12-01',
	'\t\t- note under the done child',
	'\t\t- [ ] #task open grandchild of a done task',
	'\t- [-] #task Cancelled child',
	'\t- [ ] plain checkbox',
	'\t1. numbered',
	'- [ ] #task Next top-level',
	'\t- not mine',
];

const open = new Map<number, TaskItem>([
	[3, task({ path: 'n.md', line: 3, raw: lines[3] as string, text: 'Open child' })],
	[7, task({ path: 'n.md', line: 7, raw: lines[7] as string, text: 'open grandchild of a done task' })],
]);
const at = (line: number) => open.get(line);

describe('children of a task', () => {
	const found = childrenOf(lines, 0, at, config);

	it('lists notes and open subtasks in note order with their depth', () => {
		expect(found.map((c) => [c.kind, c.line, c.depth])).toEqual([
			['note', 1, 0],
			['note', 2, 1],
			['task', 3, 0],
			['note', 4, 1],
			['note', 9, 0],
			['note', 10, 0],
		]);
		expect(found[1]).toMatchObject({ text: 'deeper note with [[Link]]' });
		expect(found[5]).toMatchObject({ text: 'numbered' });
	});

	it('leaves out finished subtasks together with everything under them', () => {
		const lines7 = found.map((c) => c.line);
		expect(lines7).not.toContain(5);
		expect(lines7).not.toContain(6);
		expect(lines7).not.toContain(8);
	});

	it('shows a checkbox Tasks does not know as a note, and stops at the next top-level item', () => {
		expect(found.find((c) => c.line === 9)).toMatchObject({ kind: 'note', text: '[ ] plain checkbox' });
		expect(found.some((c) => c.line >= 11)).toBe(false);
	});

	it('is empty for a task with nothing under it', () => {
		expect(childrenOf(lines, 11, at, config)).toHaveLength(1);
		expect(childrenOf(['- [ ] #task Alone', ''], 0, at, config)).toEqual([]);
	});
});

describe('notes only', () => {
	it('drops subtasks and what is under them, keeping the task’s own notes', () => {
		const kept = notesOnly(childrenOf(lines, 0, at, config));
		expect(kept.map((c) => c.line)).toEqual([1, 2, 9, 10]);
	});
});

describe('describing children', () => {
	it('counts subtasks and notes', () => {
		const found = childrenOf(lines, 0, at, config);
		expect(describeChildren(found)).toBe('1 subtask · 5 notes');
		expect(describeChildren(notesOnly(found).slice(0, 1))).toBe('1 note');
		expect(describeChildren([])).toBe('');
	});

	it('strips markers and indentation from note text', () => {
		expect(noteText('\t\t- hello')).toBe('hello');
		expect(noteText('  > - quoted')).toBe('quoted');
		expect(noteText('    plain continuation')).toBe('plain continuation');
	});
});

describe('childParts', () => {
	it('lists subtasks before notes, each only when there are some', () => {
		const t = { kind: 'task' } as never;
		const n = { kind: 'note' } as never;
		expect(childParts([n, t, n])).toEqual([
			{ kind: 'subtasks', text: '1 subtask' },
			{ kind: 'notes', text: '2 notes' },
		]);
		expect(childParts([n])).toEqual([{ kind: 'notes', text: '1 note' }]);
		expect(childParts([])).toEqual([]);
	});
});
