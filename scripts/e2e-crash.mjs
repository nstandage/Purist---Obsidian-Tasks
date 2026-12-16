// Kills the Go server at different moments in the middle of an add, restarts it,
// retries with the same Idempotency-Key, and checks the task was added at most once.
// Refuses to run unless the open vault is ./test-vault.
//   PURIST_BIN=/path/purist-server PURIST_CONFIG=/path/config.toml PURIST_TOKEN=... PURIST_SERVER=http://127.0.0.1:8787 node scripts/e2e-crash.mjs
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { connect } from './cdp.mjs';

const { PURIST_BIN, PURIST_CONFIG, PURIST_TOKEN } = process.env;
const server = process.env.PURIST_SERVER ?? 'http://127.0.0.1:8787';
if (!PURIST_BIN || !PURIST_CONFIG || !PURIST_TOKEN) throw new Error('Set PURIST_BIN, PURIST_CONFIG and PURIST_TOKEN');

const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);
const base = await run(`return app.vault.adapter.basePath`);
if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);
const inboxText = () => run(`return await app.vault.adapter.read('6. Lists/Inbox.md')`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let child = null;
async function start() {
	child = spawn(PURIST_BIN, ['serve', '--config', PURIST_CONFIG], { stdio: 'ignore' });
	for (let i = 0; i < 100; i++) {
		try { if ((await fetch(`${server}/healthz`)).ok) return; } catch { /* not up yet */ }
		await sleep(50);
	}
	throw new Error('server did not start');
}
const kill = () => new Promise((resolve) => { child.once('exit', resolve); child.kill('SIGKILL'); });

const baseline = await inboxText();
const delays = [0, 3, 8, 15, 25, 35, 50, 70, 100, 150];
let failures = 0;
const outcomes = [];
await start();
for (const [i, delay] of delays.entries()) {
	const text = `ZZ CRASH ${i} ${randomUUID().slice(0, 6)}`;
	const key = randomUUID();
	const send = () => fetch(`${server}/v1/tasks`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${PURIST_TOKEN}`, 'content-type': 'application/json', 'Idempotency-Key': key },
		body: JSON.stringify({ projectPath: null, fields: { text } }),
	});
	const first = send().then((r) => r.status, () => 'dropped');
	await sleep(delay);
	await kill();
	await first;
	await start();
	// Retry with the same key until the server gives a final answer.
	let final = null;
	for (let attempt = 0; attempt < 120 && !final; attempt++) {
		const r = await send();
		const body = await r.json().catch(() => null);
		const code = body?.error?.code;
		if (r.status === 200 || code === 'outcome_unknown') final = code ?? 'ok';
		else if (r.status === 503 || code === 'in_progress') await sleep(250);
		else { final = `unexpected ${r.status} ${code}`; }
	}
	await sleep(700);
	const copies = (await inboxText()).split('\n').filter((l) => l.includes(text)).length;
	const ok = (final === 'ok' && copies === 1) || (final === 'outcome_unknown' && copies <= 1);
	if (!ok) failures++;
	outcomes.push(`${delay}ms: ${final}, ${copies} copy`);
	console.log(`${ok ? 'ok  ' : 'FAIL'} killed after ${delay} ms -> ${final}, ${copies} copy in the note`);
}
await kill();

// Put the inbox back exactly as it was.
await run(`const f = app.vault.getAbstractFileByPath('6. Lists/Inbox.md'); await app.vault.process(f, (c) => c.split('\\n').filter((l) => !l.includes('ZZ CRASH')).join('\\n'));`);
await sleep(300);
const restored = (await inboxText()) === baseline;
console.log(`${restored ? 'ok  ' : 'FAIL'} the inbox is back as it was`);
if (!restored) failures++;
console.log(`\n${delays.length - (failures - (restored ? 0 : 1))} of ${delays.length} kills left the change applied at most once`);
process.exit(failures ? 1 : 0);
