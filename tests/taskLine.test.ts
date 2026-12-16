import { describe, expect, it } from 'vitest';
import { ensureGlobalFilter, isTaskLine, openLineOffset, projectNameFrom, removeGlobalFilter, retitleLine } from '../src/data/taskLine';
import { DEFAULT_TASKS_CONFIG } from '../src/data/types';
import { config } from './fakes';

const word = { ...DEFAULT_TASKS_CONFIG, globalFilter: 'TODO' };

describe('removeGlobalFilter', () => {
	it('removes a tag filter as a whole word', () => {
		expect(removeGlobalFilter('#task buy milk', '#task')).toBe('buy milk');
		expect(removeGlobalFilter('buy #task milk', '#task')).toBe('buy milk');
		expect(removeGlobalFilter('#tasks buy milk', '#task')).toBe('#tasks buy milk');
	});

	it('removes a filter that is not a tag without leaving "$1" behind', () => {
		expect(removeGlobalFilter('TODO buy milk', 'TODO')).toBe('buy milk');
		expect(removeGlobalFilter('buy TODO milk', 'TODO')).toBe('buy milk');
		expect(removeGlobalFilter('🔹 buy milk', '🔹')).toBe('buy milk');
	});

	it('leaves the filter inside a longer word, as Tasks does', () => {
		expect(removeGlobalFilter('TODOS today', 'TODO')).toBe('TODOS today');
	});

	it('only trims when there is no filter', () => {
		expect(removeGlobalFilter('  buy milk ', '')).toBe('buy milk');
	});
});

describe('isTaskLine', () => {
	it('counts a line that includes the filter anywhere, like Tasks', () => {
		expect(isTaskLine('- [ ] #task buy milk', config)).toBe(true);
		expect(isTaskLine('- [ ] #task/work buy milk', config)).toBe(true);
		expect(isTaskLine('- [ ] buy milk', config)).toBe(false);
		expect(isTaskLine('- not a checkbox #task', config)).toBe(false);
	});

	it('does not add a second filter to a line that already has one nested', () => {
		const line = '- [ ] #task/work buy milk';
		expect(ensureGlobalFilter(line, config)).toBe(line);
	});

	it('adds the filter to a line without it', () => {
		expect(ensureGlobalFilter('- [ ] buy milk', config)).toBe('- [ ] #task buy milk');
		expect(ensureGlobalFilter('- [ ] buy milk', word)).toBe('- [ ] TODO buy milk');
	});
});

describe('retitleLine', () => {
	it('swaps the title and keeps the fields', () => {
		expect(retitleLine('- [ ] #task buy milk 📅 2026-12-20', 'buy milk', 'buy oat milk', config)).toBe(
			'- [ ] #task buy oat milk 📅 2026-12-20',
		);
	});

	it('does not match inside the global filter', () => {
		expect(retitleLine('- [ ] #task a', 'a', 'b', config)).toBe('- [ ] #task b');
		expect(retitleLine('- [ ] #task task', 'task', 'chore', config)).toBe('- [ ] #task chore');
	});

	it('does not match inside a longer word', () => {
		expect(retitleLine('- [ ] #task Paypal Pay', 'Pay', 'Settle', config)).toBe('- [ ] #task Paypal Settle');
	});

	it('finds a title that has the filter between its words', () => {
		expect(retitleLine('- [ ] buy #task milk', 'buy milk', 'buy oats', config)).toBe('- [ ] #task buy oats');
	});

	it('puts the filter back when the new title drops it', () => {
		expect(retitleLine('- [ ] #task buy milk', 'buy milk', 'oats', config)).toBe('- [ ] #task oats');
	});

	it('gives up when the title is not in the line', () => {
		expect(retitleLine('- [ ] #task buy milk', 'tea', 'coffee', config)).toBeNull();
	});
});

describe('openLineOffset', () => {
	it('is 0 for one line', () => {
		expect(openLineOffset(['- [ ] #task buy milk'], config)).toBe(0);
	});

	it('skips a done line that comes first, as a recurring task can', () => {
		expect(openLineOffset(['- [x] #task water 🔁 every day ✅ 2026-12-10', '- [ ] #task water 🔁 every day'], config)).toBe(1);
	});

	it('finds a custom open status, not only [ ] and [/]', () => {
		const custom = { ...config, statuses: { ...config.statuses, '>': 'TODO' as const } };
		expect(openLineOffset(['- [x] #task done ✅ 2026-12-10', '- [>] #task next 🔁 every day'], custom)).toBe(1);
	});

	it('falls back to 0 when nothing is open', () => {
		expect(openLineOffset(['- [x] #task done'], config)).toBe(0);
		expect(openLineOffset(['- [-] #task dropped'], config)).toBe(0);
	});
});

describe('projectNameFrom and file names', () => {
	it('drops trailing dots and spaces, as Obsidian does, so the note path can be predicted', () => {
		expect(projectNameFrom('Plan the trip.')).toBe('Plan the trip');
		expect(projectNameFrom('Plan the trip...  ')).toBe('Plan the trip');
		expect(projectNameFrom('v1.2.3 plan')).toBe('v1.2.3 plan');
		expect(projectNameFrom('Guitar 🎸 night')).toBe('Guitar 🎸 night');
		expect(projectNameFrom('What now?')).toBe('What now');
		expect(projectNameFrom('...')).toBe('');
	});
});
