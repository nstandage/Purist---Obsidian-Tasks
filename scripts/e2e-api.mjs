// End-to-end checks of the backend server's write routes against the isolated
// test Obsidian. Refuses to run unless the open vault is ./test-vault, and puts
// every file back (by undoing each change) before it compares the vault.
//   PURIST_SERVER=http://127.0.0.1:8787 PURIST_TOKEN=... node scripts/e2e-api.mjs
import { randomUUID } from 'node:crypto';
import { connect } from './cdp.mjs';

const server = process.env.PURIST_SERVER ?? 'http://127.0.0.1:8787';
const token = process.env.PURIST_TOKEN;
if (!token) throw new Error('Set PURIST_TOKEN');

const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);
const base = await run(`return app.vault.adapter.basePath`);
if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);

const vaultState = () =>
	run(`const out = {}; for (const f of app.vault.getMarkdownFiles()) out[f.path] = await app.vault.read(f); return out;`);

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
	if (ok) passed++;
	else failures.push(name);
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `\n     ${detail}`}`);
}

async function call(method, path, body, headers = {}) {
	const res = await fetch(server + path, {
		method,
		headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json = null;
	try { json = JSON.parse(text); } catch { /* 304 or empty */ }
	return { status: res.status, headers: res.headers, json };
}
const write = (path, body, key = randomUUID(), method = 'POST') => call(method, path, body, { 'Idempotency-Key': key });
const snapshot = async () => (await call('GET', '/v1/snapshot')).json;

const before = await vaultState();

// Pick tasks: unique plain tasks in the inbox, one with nested lines, and a live project.
const snap = await snapshot();
const inboxRows = snap.views.inbox.sections.flatMap((s) => s.rows).map((r) => snap.tasks[r.task]);
const plain = inboxRows.filter((t) => t.ref.vaultCopies === 1 && t.children.length === 0 && t.recurrence === null);
const withKids = Object.values(snap.tasks).find((t) => t.ref.vaultCopies === 1 && t.children.length > 0);
const livePath = Object.keys(snap.views.projects)[0];
if (plain.length < 3 || !withKids || !livePath) throw new Error('The test vault needs 3 plain inbox tasks, one task with nested lines, and a project');
const [t1, t2, t3] = plain;
const open = (s, raw) => Object.values(s.tasks).some((t) => t.ref.raw === raw);

// complete
const key1 = randomUUID();
const r1 = await write('/v1/tasks/complete', { ref: t1.ref }, key1);
check('complete returns 200 and a change id', r1.status === 200 && /^c-/.test(r1.json?.changeId ?? ''), JSON.stringify(r1.json));
check('the task is gone from the next snapshot', !open(await snapshot(), t1.ref.raw));
const replay = await write('/v1/tasks/complete', { ref: t1.ref }, key1);
check('the same key replays the answer', replay.status === 200 && replay.headers.get('idempotency-replayed') === 'true' && replay.json.changeId === r1.json.changeId);
const stale = await write('/v1/tasks/complete', { ref: t1.ref });
check('a stale ref is a conflict and changes nothing', stale.status === 409 && stale.json.error.code === 'conflict', JSON.stringify(stale.json));
const reused = await write('/v1/tasks/cancel', { ref: t1.ref }, key1);
check('the same key for another request is refused', reused.status === 422 && reused.json.error.code === 'key_reused');

// cancel
const r2 = await write('/v1/tasks/cancel', { ref: t2.ref });
check('cancel returns 200', r2.status === 200, JSON.stringify(r2.json));
check('a cancelled task leaves the list', !open(await snapshot(), t2.ref.raw));

// move
const r3 = await write('/v1/tasks/move', { ref: t3.ref, projectPath: livePath });
check('move returns the task in its new note', r3.status === 200 && r3.json.task?.ref.path === livePath, JSON.stringify(r3.json));
const nowhere = await write('/v1/tasks/move', { ref: r3.json?.task?.ref ?? t3.ref, projectPath: '4. Projects/ZZ Not A Project.md' });
check('moving to an unknown project is not_found', nowhere.status === 404, JSON.stringify(nowhere.json));

// delete
const d1 = await write('/v1/tasks/delete', { ref: withKids.ref });
check('delete with nested lines needs confirmation', d1.status === 409 && d1.json.error.code === 'has_children' && d1.json.error.details.count > 0, JSON.stringify(d1.json));
const d2 = await write('/v1/tasks/delete', { ref: withKids.ref, includeChildren: true });
check('delete with includeChildren works', d2.status === 200, JSON.stringify(d2.json));

// add
const addIds = [];
const a1 = await write('/v1/tasks', { projectPath: null, fields: { text: 'ZZ API Buy strings #context/phone', due: '2026-12-30', priority: 'high', recurrence: 'every 6 months when done' } });
addIds.push(a1.json?.changeId);
check('add returns the task as Tasks reads it', a1.status === 200 && a1.json.task?.due === '2026-12-30' && a1.json.task?.priority === 'high' && /every 6 months/.test(a1.json.task?.recurrence ?? ''), JSON.stringify(a1.json));
const inboxNow = (await snapshot()).views.inbox.sections.flatMap((s) => s.rows).map((r) => r.task);
check('the added task shows up in the Inbox view', inboxNow.some((k) => k.includes(':') && a1.json?.task && k === `${a1.json.task.ref.path}:${a1.json.task.ref.line}`));
const a2 = await write('/v1/tasks', { projectPath: null, fields: { text: 'ZZ API Café 😀 日本語' } });
addIds.push(a2.json?.changeId);
check('emoji and accents survive an add', a2.status === 200 && a2.json.task?.text === 'ZZ API Café 😀 日本語', JSON.stringify(a2.json));
const filesBeforeBad = await vaultState();
const bad1 = await write('/v1/tasks', { projectPath: null, fields: { text: 'ZZ API bad rule', recurrence: 'whenever the mood strikes' } });
check('a recurrence rule Tasks cannot read is refused, naming the field', bad1.status === 422 && bad1.json.error.code === 'invalid_task' && bad1.json.error.details.field === 'recurrence', JSON.stringify(bad1.json));
const bad2 = await write('/v1/tasks', { projectPath: null, fields: { text: 'ZZ API trailing date 📅 2026-01-01' } });
check('text that Tasks would read as a date is refused', bad2.status === 422, JSON.stringify(bad2.json));
const bad3 = await write('/v1/tasks', { projectPath: null, fields: { text: 'ZZ API x', due: '2026-02-30' } });
check('an impossible date is refused', bad3.status === 422 && bad3.json.error.details.field === 'due');
await new Promise((r) => setTimeout(r, 500));
const filesAfterBad = await vaultState();
check('refused adds leave the notes unchanged', JSON.stringify(filesBeforeBad) === JSON.stringify(filesAfterBad));

// edit: a task with an id and a start date, as in the owner's vault
const withId = Object.values((await snapshot()).tasks).find((t) => t.ref.raw.includes('🆔') && t.ref.vaultCopies === 1 && t.start);
if (withId) {
	const e1 = await write('/v1/tasks/edit', { ref: withId.ref, changes: { due: '2027-02-02', priority: 'low' } });
	check('edit changes the asked fields', e1.status === 200 && e1.json.task?.due === '2027-02-02' && e1.json.task?.priority === 'low', JSON.stringify(e1.json));
	check('edit keeps the id and start date byte for byte', e1.json.task?.ref.raw.includes(withId.ref.raw.match(/🆔 \S+/)[0]) && e1.json.task?.start === withId.start, e1.json.task?.ref.raw);
	const e2 = await write('/v1/tasks/edit', { ref: e1.json.task.ref, changes: { due: null, priority: null, text: `${withId.text} (edited)` } });
	check('edit clears fields and changes the text', e2.status === 200 && e2.json.task?.due === null && e2.json.task?.text === `${withId.text} (edited)`, JSON.stringify(e2.json));
	console.log('DEBUG e2 raw:', e2.json.task.ref.raw);
const e3 = await write('/v1/tasks/edit', { ref: e2.json.task.ref, changes: { recurrence: 'every blue moon' } });
	check('edit with an unreadable recurrence is refused', e3.status === 422 && e3.json.error.details.field === 'recurrence', JSON.stringify(e3.json));
	addIds.push(e1.json.changeId, e2.json.changeId);
}

// changes and undo
const list = (await call('GET', '/v1/changes')).json.changes;
check('changes lists the writes, newest first', list.length >= 4 && list[0].id === (addIds.filter(Boolean).at(-1) ?? d2.json.changeId) || list[0].id === d2.json.changeId, JSON.stringify(list.map((c) => c.label)));
const ids = [r1, r2, r3, d2].map((r) => r.json.changeId);
const undone = [];
// Newest first: undoing a change is refused (conflict) if a later change touched the lines next to it.
for (const id of [...addIds.filter(Boolean).reverse(), ids[3], ids[2], ids[1], ids[0]]) {
	const u = await write(`/v1/changes/${id}/undo`, undefined);
	undone.push(u.status);
}
check('every change undoes (newest first: an older one is refused if a later change touched its neighbours)', undone.every((s) => s === 200), JSON.stringify(undone));
const again = await write(`/v1/changes/${ids[0]}/undo`, undefined);
check('undoing twice is undo_expired', again.status === 410, JSON.stringify(again.json));
await new Promise((r) => setTimeout(r, 600));
const after = await vaultState();
const changed = Object.keys({ ...before, ...after }).filter((p) => before[p] !== after[p]);
check('the vault is byte-for-byte as it was', changed.length === 0, changed.join(', '));
check('the snapshot has all the tasks back', open(await snapshot(), t1.ref.raw) && open(await snapshot(), withKids.ref.raw));

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
