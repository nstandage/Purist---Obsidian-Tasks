// Kills the TEST Obsidian (never any other) in the middle of an add, brings it back, retries with
// the same Idempotency-Key, and checks the task was added at most once. Refuses to run if a
// default-profile Obsidian is running, and only ever signals the process started with the test profile.
//   PURIST_BIN=... PURIST_CONFIG=... PURIST_TOKEN=... PURIST_SERVER=http://127.0.0.1:8787 node scripts/e2e-crash-obsidian.mjs
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './cdp.mjs';

const { PURIST_BIN, PURIST_CONFIG, PURIST_TOKEN } = process.env;
const server = process.env.PURIST_SERVER ?? 'http://127.0.0.1:8787';
if (!PURIST_BIN || !PURIST_CONFIG || !PURIST_TOKEN) throw new Error('Set PURIST_BIN, PURIST_CONFIG and PURIST_TOKEN');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MAIN = '/Applications/Obsidian.app/Contents/MacOS/Obsidian';
function processes() {
	const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
	return out.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
		const [pid, ...rest] = l.split(' ');
		return { pid: Number(pid), command: rest.join(' ').trim() };
	});
}
const mains = () => processes().filter((p) => p.command === MAIN || p.command.startsWith(`${MAIN} `));
const testProfile = () => mains().filter((p) => p.command.includes(`--user-data-dir=${root}/.obsidian-test-profile`));
const others = () => mains().filter((p) => !p.command.includes(`--user-data-dir=${root}/.obsidian-test-profile`));
if (others().length) throw new Error('Another Obsidian is running (not the test profile). Quit it first: this test only touches the test profile.');
if (testProfile().length !== 1) throw new Error(`Expected exactly one test Obsidian, found ${testProfile().length}`);

async function ready() {
	for (let i = 0; i < 200; i++) {
		try {
			const cdp = await connect();
			const base = await cdp.evaluate(`app.vault.adapter.basePath`);
			if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);
			if ((await cdp.evaluate(`!!app.plugins.plugins.purist && !!app.plugins.plugins.purist.bridge`))) return cdp;
			cdp.close?.();
		} catch (error) {
			if (String(error.message).startsWith('Refusing')) throw error;
		}
		await sleep(500);
	}
	throw new Error('Obsidian did not come back');
}
let cdp = await ready();
const read = async () => cdp.evaluate(`await app.vault.adapter.read('6. Lists/Inbox.md')`);
const baseline = await read();

let child = null;
async function startServer() {
	child = spawn(PURIST_BIN, ['serve', '--config', PURIST_CONFIG], { stdio: 'ignore' });
	for (let i = 0; i < 100; i++) {
		try { if ((await fetch(`${server}/healthz`)).ok) return; } catch { /* not up */ }
		await sleep(50);
	}
	throw new Error('server did not start');
}
await startServer();

const delays = (process.env.DELAYS ?? '15,25,30,35,40,45,50,60,70,85,100,120').split(',').map(Number);
const paths = {};
let bad = 0;
for (const [i, delay] of delays.entries()) {
	const text = `ZZ OBS ${i} ${randomUUID().slice(0, 6)}`;
	const key = randomUUID();
	const send = () => fetch(`${server}/v1/tasks`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${PURIST_TOKEN}`, 'content-type': 'application/json', 'Idempotency-Key': key },
		body: JSON.stringify({ projectPath: null, fields: { text } }),
	});
	// Find the process first: looking it up costs ~50 ms, which would blur the delay.
	const victims = testProfile().map((p) => p.pid);
	const first = send().then(async (r) => `${r.status} ${(await r.json().catch(() => null))?.error?.code ?? 'ok'}`, () => 'dropped');
	await sleep(delay);
	for (const pid of victims) process.kill(pid, 'SIGKILL'); // only the test profile's main process
	const firstAnswer = await first;
	await sleep(1500);
	spawn('sh', [join(root, 'scripts/test-obsidian.sh')], { detached: true, stdio: 'ignore' }).unref();
	cdp = await ready();

	let final = null;
	let tries = 0;
	for (; tries < 200 && !final; tries++) {
		const r = await send();
		const body = await r.json().catch(() => null);
		const code = body?.error?.code;
		if (r.status === 200 || code === 'outcome_unknown') final = code ?? 'ok';
		else if (r.status === 503 || code === 'in_progress') await sleep(500);
		else final = `unexpected ${r.status} ${code}`;
	}
	await sleep(1000);
	const copies = (await read()).split('\n').filter((l) => l.includes(text)).length;
	const fine = (final === 'ok' && copies === 1) || (final === 'outcome_unknown' && copies <= 1);
	if (!fine) bad++;
	const path = `${firstAnswer} -> ${final} (${copies} copy)`;
	paths[path] = (paths[path] ?? 0) + 1;
	console.log(`${fine ? 'ok  ' : 'FAIL'} killed after ${String(delay).padStart(3)} ms: first answer ${firstAnswer}; retry gave ${final}; ${copies} copy in the note`);
}
console.log('\nPaths taken:');
for (const [k, v] of Object.entries(paths)) console.log(`  ${v} x ${k}`);

await cdp.evaluate(`const f = app.vault.getAbstractFileByPath('6. Lists/Inbox.md'); await app.vault.process(f, (c) => c.split('\\n').filter((l) => !l.includes('ZZ OBS')).join('\\n'));`);
await sleep(400);
const restored = (await read()) === baseline;
console.log(`${restored ? 'ok  ' : 'FAIL'} the inbox is back as it was`);
child.kill('SIGKILL');
process.exit(bad || !restored ? 1 : 0);
