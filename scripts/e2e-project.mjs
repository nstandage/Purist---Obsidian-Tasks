// Task-to-project through the backend server, against the isolated test Obsidian (test-vault only).
//   PURIST_SERVER=... PURIST_TOKEN=... node scripts/e2e-project.mjs [--setting-on]
// Without --setting-on it checks the safe refusal. With it (only after the template accepts answers)
// it creates a project, checks no prompt appeared, undoes, and cleans up.
import { randomUUID } from 'node:crypto';
import { connect } from './cdp.mjs';

const server = process.env.PURIST_SERVER ?? 'http://127.0.0.1:8787';
const token = process.env.PURIST_TOKEN;
if (!token) throw new Error('Set PURIST_TOKEN');
const settingOn = process.argv.includes('--setting-on');
const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);
const base = await run(`return app.vault.adapter.basePath`);
if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);
const vaultState = () => run(`const out = {}; for (const f of app.vault.getMarkdownFiles()) out[f.path] = await app.vault.read(f); return out;`);

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
	if (ok) passed++;
	else failures.push(name);
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `\n     ${detail}`}`);
}
async function call(method, path, body, headers = {}) {
	const res = await fetch(server + path, { method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
	return { status: res.status, json: await res.json().catch(() => null) };
}
const write = (path, body) => call('POST', path, body, { 'Idempotency-Key': randomUUID() });

const snap = (await call('GET', '/v1/snapshot')).json;
const plain = Object.values(snap.tasks).filter((t) => t.ref.vaultCopies === 1 && t.children.length === 0 && t.ref.path === '6. Lists/Inbox.md');
const target = plain.at(-1);
const before = await vaultState();

if (!settingOn) {
	const r = await write('/v1/tasks/to-project', { ref: target.ref, name: 'ZZ API Project', status: 'active', area: 'Personal' });
	check('with the setting off, turning a task into a project is refused', r.status === 501 && r.json.error.code === 'project_creation_not_ready', JSON.stringify(r.json));
	check('the message says what to turn on', /accepts answers/i.test(r.json?.error?.message ?? ''));
	await new Promise((r) => setTimeout(r, 500));
	const after = await vaultState();
	check('no note was created and nothing changed', JSON.stringify(before) === JSON.stringify(after));
	check('no template prompt appeared', await run(`return document.querySelector('.prompt, .modal-container .suggester-container, .modal-container') === null`));
} else {
	// Names that stress the path Purist expects against the path the template sees (tp.file.path).
	const suffix = randomUUID().slice(0, 4);
	const names = [`ZZ API Project ${suffix}`, `ZZ v1.2.3 plan ${suffix}`, `ZZ guitar 🎸 night ${suffix}`, `ZZ what now ${suffix}?`, `ZZ ends with dot ${suffix}..`, `ZZ  double  space ${suffix}`];
	const area = snap.projectOptions.areas[0];
	if (!area) throw new Error('The test vault needs a live project with an area');
	const tasks = plain.slice(-names.length);
	if (tasks.length < names.length) throw new Error(`Need ${names.length} plain Inbox tasks`);
	const made = [];
	for (const [i, name] of names.entries()) {
		const t = tasks[i];
		const r = await write('/v1/tasks/to-project', { ref: t.ref, name, status: 'ongoing', area });
		const ok = r.status === 200 && typeof r.json.projectPath === 'string';
		check(`"${name}" creates a project`, ok, JSON.stringify(r.json));
		if (!ok) continue;
		made.push({ path: r.json.projectPath, id: r.json.changeId });
		const note = await run(`return await app.vault.adapter.read(${JSON.stringify(r.json.projectPath)})`);
		check(`  the template used the answers, with no prompt`, /status: ongoing/.test(note) && note.includes(`[[${area}]]`) && !note.includes('<%'), note.slice(0, 160));
		check(`  the task's own line left the Inbox`, !(await run(`return (await app.vault.adapter.read('6. Lists/Inbox.md')).includes(${JSON.stringify(t.ref.raw)})`)));
		check(`  no pop-up appeared`, await run(`return document.querySelector('.modal-container') === null`));
	}
	// Undo newest first; the task goes back and the notes stay.
	for (const m of made.reverse()) {
		const u = await write(`/v1/changes/${m.id}/undo`);
		check(`undo of ${m.path.split('/')[1]} says the note stays`, u.status === 200 && /note/.test(u.json.message ?? ''), JSON.stringify(u.json));
	}
	for (const m of made) await run(`const f = app.vault.getAbstractFileByPath(${JSON.stringify(m.path)}); if (f) await app.vault.delete(f);`);
	await new Promise((r) => setTimeout(r, 600));
	const after = await vaultState();
	check('the vault is as it was (after removing the new notes)', JSON.stringify(before) === JSON.stringify(after));
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
