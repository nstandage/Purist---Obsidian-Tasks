// Perspective routes against the isolated test Obsidian. Refuses to run unless the
// open vault is ./test-vault, and checks the plugin's settings are unchanged at the end.
//   PURIST_SERVER=http://127.0.0.1:8787 PURIST_TOKEN=... node scripts/e2e-perspectives.mjs
import { randomUUID } from 'node:crypto';
import { connect } from './cdp.mjs';

const server = process.env.PURIST_SERVER ?? 'http://127.0.0.1:8787';
const token = process.env.PURIST_TOKEN;
if (!token) throw new Error('Set PURIST_TOKEN');
const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);
const base = await run(`return app.vault.adapter.basePath`);
if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);
const settingsNow = () => run(`const p = app.plugins.plugins.purist; return JSON.stringify({ perspectives: p.settings.perspectives, favorites: p.settings.favorites })`);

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
	return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) };
}
const write = (method, path, body, ifMatch) =>
	call(method, path, body, { 'Idempotency-Key': randomUUID(), ...(ifMatch ? { 'If-Match': `"${ifMatch}"` } : {}) });

const before = await settingsNow();

const ok = await call('POST', '/v1/perspectives/preview', { query: 'not done' });
check('preview counts matching tasks', ok.status === 200 && ok.json.count > 0 && ok.json.error === null, JSON.stringify(ok.json));
const broken = await call('POST', '/v1/perspectives/preview', { query: 'this is not a tasks query at all' });
check('preview reports a query error with a count of 0', broken.status === 200 && broken.json.count === 0 && typeof broken.json.error === 'string', JSON.stringify(broken.json));

const refused = await write('POST', '/v1/perspectives', { name: 'ZZ API Broken', query: 'this is not a tasks query at all' });
check('a query that errors is refused with invalid_query', refused.status === 422 && refused.json.error.code === 'invalid_query', JSON.stringify(refused.json));
check('and nothing was saved', (await settingsNow()) === before);

const created = await write('POST', '/v1/perspectives', { name: 'ZZ API Calls', icon: 'phone', query: 'not done\ntags include #context/phone', groupBy: 'project', onlyAvailable: true });
const p = created.json?.perspective;
check('create returns the perspective with an id and revision', created.status === 200 && /^p-/.test(p?.id ?? '') && p?.revision, JSON.stringify(created.json));
let snap = (await call('GET', '/v1/snapshot')).json;
const inSnap = snap.perspectives.find((x) => x.id === p.id);
check('the snapshot lists it with the same revision, and a view', inSnap?.revision === p.revision && snap.views.perspectives[p.id] !== undefined);

const updated = await write('PUT', `/v1/perspectives/${p.id}`, { name: 'ZZ API Phone', icon: 'phone', query: 'not done', groupBy: 'none', onlyAvailable: false }, p.revision);
check('update with the current revision works and returns a new revision', updated.status === 200 && updated.json.perspective.name === 'ZZ API Phone' && updated.json.perspective.revision !== p.revision, JSON.stringify(updated.json));
const stale = await write('PUT', `/v1/perspectives/${p.id}`, { name: 'ZZ API Overwrite', query: 'not done' }, p.revision);
check('a stale revision is 412 perspective_changed and shows the current version', stale.status === 412 && stale.json.error.code === 'perspective_changed' && stale.json.error.details.current.name === 'ZZ API Phone', JSON.stringify(stale.json));
const staleDelete = await write('DELETE', `/v1/perspectives/${p.id}`, undefined, p.revision);
check('a stale delete is refused too', staleDelete.status === 412);
const noHeader = await call('PUT', `/v1/perspectives/${p.id}`, { name: 'x', query: 'not done' }, { 'Idempotency-Key': randomUUID() });
check('a missing If-Match is bad_request', noHeader.status === 400);
const gone = await write('PUT', '/v1/perspectives/nope', { name: 'x', query: 'not done' }, 'abc');
check('an unknown perspective is not_found', gone.status === 404, JSON.stringify(gone.json));

// Favorite it in the plugin, then delete it through the API: it must leave Favorites too.
await run(`const pl = app.plugins.plugins.purist; pl.settings.favorites = [...pl.settings.favorites, { type: 'perspective', id: ${JSON.stringify(p.id)} }];`);
const deleted = await write('DELETE', `/v1/perspectives/${p.id}`, undefined, updated.json.perspective.revision);
check('delete works', deleted.status === 200, JSON.stringify(deleted.json));
snap = (await call('GET', '/v1/snapshot')).json;
check('it is gone from the snapshot and from favorites', !snap.perspectives.some((x) => x.id === p.id) && !snap.favorites.some((f) => f.favorite.id === p.id));
const undo = await write('POST', '/v1/changes/c-000000/undo', undefined);
check('perspective changes are not in the undo history', undo.status === 410);

await run(`await app.plugins.plugins.purist.saveSettings()`);
check('the plugin settings are exactly as they were', (await settingsNow()) === before);
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
