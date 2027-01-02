import { describe, expect, it } from 'vitest';
import { skipTasks } from '../src/data/operations';
import { addDays } from '../src/data/selectors';
import { revert } from '../src/data/transaction';
import { config, FakeVault, TODAY } from './fakes';

const NOTE = 'note.md';
const seen: string[] = [];

/** Like Tasks with "remove scheduled date on recurrence" on: every date moves a week, and "when done" counts from today. */
function toggle(line: string): string {
	seen.push(line);
	const done = `${line.replace(/\[[ /]\]/, '[x]')} ✅ ${TODAY}`;
	if (line.includes('until')) return done;
	const by = line.includes('when done') ? 1000 : 7;
	let next = line.replace(/\[[ /]\]/, '[ ]').replace(/ (🆔|⛔) \S+/gu, '').replace(/ \^\S+$/, '');
	if (/📅|🛫/u.test(line)) next = next.replace(/ ⏳ \S+/u, '');
	next = next.replace(/([📅🛫⏳]) (\d{4}-\d{2}-\d{2})/gu, (_, e: string, d: string) => `${e} ${addDays(d, by)}`);
	return line.includes('🏁 delete') ? next : `${next}\n${done}`;
}

async function skip(text: string, ...raws: string[]) {
	const vault = new FakeVault({ [NOTE]: text });
	const r = await skipTasks(vault, raws.map((raw) => vault.ref(NOTE, raw)), toggle, config);
	return { ...r, vault, now: vault.get(NOTE) };
}

describe('skipping a repeating task', () => {
	it('moves every date on from the listed one, in place, leaving nothing done or cancelled', async () => {
		const raw = '- [ ] #task Water 🔁 every week 🛫 2027-03-01 📅 2027-03-03';
		const { now } = await skip(`before\n${raw}\nafter\n`, raw);
		expect(now).toBe('before\n- [ ] #task Water 🔁 every week 🛫 2027-03-08 📅 2027-03-10\nafter\n');
	});

	it('ignores "when done" and "on completion" while counting, and keeps both, the id and the block link', async () => {
		seen.length = 0;
		const raw = '- [/] #task Water ⏫ 🔁 every week when done 🏁 delete ➕ 2026-01-01 📅 2026-12-16 🆔 abc ⛔ def ^link';
		const { now } = await skip(raw, raw);
		expect(now).toBe('- [ ] #task Water ⏫ 🔁 every week when done 🏁 delete ➕ 2026-01-01 📅 2026-12-23 🆔 abc ⛔ def ^link');
		expect(seen.some((l) => /when done|🏁/u.test(l))).toBe(false);
	});

	it('drops the scheduled date when Tasks does, and moves it when it is the only one', async () => {
		const both = '- [ ] #task Water 🔁 every week ⏳ 2027-03-02 📅 2027-03-03';
		const r = await skip(both, both);
		expect(r.now).toBe('- [ ] #task Water 🔁 every week 📅 2027-03-10');
		expect(r.skipped[0]?.expected).toEqual({ start: null, scheduled: null, due: '2027-03-10' });
		const alone = '- [ ] #task Water 🔁 every week ⏳ 2027-03-02';
		expect((await skip(alone, alone)).now).toBe('- [ ] #task Water 🔁 every week ⏳ 2027-03-09');
	});

	it('starts what is under it again, and undo restores every byte', async () => {
		const raw = '- [ ] #task Review 🔁 every week 📅 2027-03-03';
		const text = [raw, '\t- a note', '\t- [x] #task Ticked 📅 2027-03-02 ✅ 2027-03-01 🆔 xyz ^sub', '\t```', '\t- [x] #task in code', '\t```', '\t- [x] plain box', '- [ ] #task After', ''].join('\r\n');
		const { now, vault, changes } = await skip(text, raw);
		expect(now).toBe(['- [ ] #task Review 🔁 every week 📅 2027-03-10', '\t- a note', '\t- [ ] #task Ticked 📅 2027-03-09 🆔 xyz ^sub', '\t```', '\t- [x] #task in code', '\t```', '\t- [x] plain box', '- [ ] #task After', ''].join('\r\n'));
		await revert(vault, changes);
		expect(vault.get(NOTE)).toBe(text);
	});

	it('returns several in the order asked for', async () => {
		const a = '- [ ] #task A 🔁 every week 📅 2027-03-03';
		const b = '- [ ] #task B 🔁 every week 📅 2027-03-04';
		const { skipped } = await skip(`${a}\n${b}\n`, b, a);
		expect(skipped.map((s) => s.expected.due)).toEqual(['2027-03-11', '2027-03-10']);
	});

	it.each([
		['does not repeat', '- [ ] #task Once 📅 2027-03-03'],
		['no date', '- [ ] #task Water 🔁 every week'],
		['not repeat again', '- [ ] #task Water 🔁 every week until March 4, 2027 📅 2027-03-03'],
	])('refuses the whole change when one %s', async (why, raw) => {
		const good = '- [ ] #task Good 🔁 every week 📅 2027-03-03';
		const vault = new FakeVault({ [NOTE]: `${good}\n${raw}\n` });
		await expect(skipTasks(vault, [vault.ref(NOTE, good), vault.ref(NOTE, raw)], toggle, config)).rejects.toThrow(why);
		expect(vault.writes).toEqual([]);
	});
});
