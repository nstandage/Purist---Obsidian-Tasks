// Calls the API through the file bridge and the Obsidian CLI, as a connected app does, against the
// isolated test Obsidian (test-vault only). Makes its own notes, checks each change and its undo
// byte for byte, and removes the notes again.
//   scripts/test-obsidian.sh          (in another terminal)
//   npm run test-vault && node scripts/e2e-bridge.mjs
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './cdp.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const vault = realpathSync(join(root, 'test-vault'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);
const base = await run('return app.vault.adapter.basePath');
if (!base.endsWith('/test-vault') || realpathSync(base) !== vault) throw new Error(`Refusing to run against ${base}`);

// ---- the bridge, as a client ----
const spool = realpathSync(mkdtempSync(join(tmpdir(), 'purist-spool-')));
const spoolB64 = Buffer.from(spool).toString('base64url');
async function call(method, params = {}, readOnly = false) {
	const id = randomBytes(16).toString('hex');
	const file = (kind) => join(spool, `${id}.${kind}.json`);
	writeFileSync(`${file('request')}.tmp`, JSON.stringify({ protocol: 1, id, vaultPath: vault, startBy: new Date(Date.now() + 5000).toISOString(), readOnly, method, device: 'e2e', params }), { mode: 0o600 });
	renameSync(`${file('request')}.tmp`, file('request'));
	execFile(join(root, 'scripts/test-cli.sh'), ['vault=test-vault', 'eval', `code=void app.plugins.plugins.purist.bridge.run("${spoolB64}","${id}")`], () => {});
	for (const end = Date.now() + 40_000; Date.now() < end; await sleep(10)) {
		if (!existsSync(file('response'))) continue;
		return JSON.parse(readFileSync(file('response'), 'utf8'));
	}
	throw new Error(`No answer to ${method}`);
}
async function ok(method, params) {
	const r = await call(method, params);
	if (!r.ok) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
	return r.result;
}

// ---- checks ----
let passed = 0;
const failures = [];
function check(name, good, detail = '') {
	if (good) passed++;
	else failures.push(name);
	console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good || !detail ? '' : `\n     ${detail}`}`);
}
function notes(dir = vault, out = {}) {
	for (const name of readdirSync(dir)) {
		if (name.startsWith('.')) continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) notes(path, out);
		else if (name.endsWith('.md')) out[path.slice(vault.length + 1)] = readFileSync(path, 'utf8');
	}
	return out;
}
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
// Counts every pop-up that appears, even for a moment.
await run(`window.__popups = 0; window.__watch = new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.matches?.('.modal-container, .prompt') || n.querySelector?.('.modal-container, .prompt')) window.__popups++; }); window.__watch.observe(document.body, { childList: true, subtree: true });`);
const popups = () => run(`return window.__popups + document.querySelectorAll('.modal-container, .prompt').length`);

const settings = await ok('status').then((s) => s.settings);
const P = (name) => `${settings.projectsFolder}/ZZ ${name}.md`;
const LIST = 'ZZ List.md';
const front = (extra = '') => `---\nstatus: active\narea: "[[ZZ Area]]"\n${extra}sequential: false\n---\n${settings.actionsHeading}\n`;
const mine = {
	[P('One')]: `${front()}- [ ] #task ZZ parent 📅 2030-01-05\n\t- [ ] #task ZZ child\n\t\t- under child\n\t- first note\n\t- second note\n- [ ] #task ZZ weekly 🔁 every week 📅 2030-01-07\n- [ ] #task ZZ plain\n- [ ] #task ZZ last\n\n${settings.notesHeading}\nSee [[ZZ Two]].\n`,
	[P('Two')]: `${front('parent: "[[ZZ One]]"\n')}- [ ] #task ZZ other\n- [ ] #task ZZ water 🔁 every week on Monday, Wednesday, Friday when done 🏁 delete 🛫 2030-01-01 📅 2030-01-02\n\t- [x] #task ZZ fill can 📅 2030-01-01 ✅ 2029-12-31\n\n${settings.notesHeading}\n`,
	[P('Three')]: `${front('parent: "[[ZZ Two]]"\n')}\n${settings.notesHeading}\n`,
	[P('Someday')]: `${front().replace('active', 'someday')}\n${settings.notesHeading}\n`,
	[LIST]: `Intro\n\n## Watch\n- Alien\n\n## Seen\n`,
};
const original = notes();
for (const path of Object.keys(mine)) if (original[path] !== undefined) throw new Error(`${path} already exists`);
const settingsFile = join(vault, '.obsidian/plugins/purist/data.json');
const config = await run(`return { links: app.vault.getConfig('alwaysUpdateLinks'), trash: app.vault.getConfig('trashOption') }`);
const settingsBefore = readFileSync(settingsFile, 'utf8');

try {
	for (const [path, text] of Object.entries(mine)) writeFileSync(join(vault, path), text);
	let snap;
	for (let i = 0; i < 40; i++) {
		snap = await ok('snapshot');
		if (snap.projects.filter((p) => p.name.startsWith('ZZ ')).length === 4 && Object.values(snap.tasks).some((t) => t.text === 'ZZ other')) break;
		await sleep(250);
	}
	const start = notes();
	const fresh = async () => (snap = await ok('snapshot'));
	const task = (text) => {
		const t = Object.values(snap.tasks).find((x) => x.text === text);
		if (!t) throw new Error(`No open task "${text}"`);
		return t;
	};
	const ref = (text) => task(text).ref;
	const lines = (path) => readFileSync(join(vault, path), 'utf8').split('\n');
	/** Makes a change, looks at it, undoes it and compares every note in the vault. */
	async function trip(name, method, params, look) {
		await fresh();
		let r;
		try {
			r = await ok(method, typeof params === 'function' ? params() : params);
			const [good, detail] = await look(r);
			check(name, good, detail);
		} catch (error) {
			check(name, false, String(error));
		}
		check(`  no pop-up`, (await popups()) === 0);
		if (!r?.changeId) return check('  has a changeId', false, JSON.stringify(r));
		const u = await call('changes.undo', { id: r.changeId });
		const changed = diff(start, notes());
		check('  undo restores every note byte for byte', u.ok && !changed.length, JSON.stringify(u.error ?? changed));
	}
	const has = (path, text) => {
		const l = readFileSync(join(vault, path), 'utf8');
		return [l.includes(text), l];
	};

	const one = P('One');
	check('snapshot: a someday project has a view and is not a listed one', !!snap.views.otherProjects[P('Someday')] && !snap.views.projects[P('Someday')]);
	check('snapshot: effective settings and known tags', snap.settings.properties.order === 'order' && Array.isArray(snap.knownTags));

	await trip('complete several', 'tasks.complete', () => ({ refs: [ref('ZZ parent'), ref('ZZ other')] }), (r) => [r.closed.length === 2 && lines(one).filter((l) => /- \[x\]/.test(l)).length === 2, lines(one).join('\n')]);
	await trip('cancel several', 'tasks.cancel', () => ({ refs: [ref('ZZ plain'), ref('ZZ other')] }), () => has(P('Two'), '- [-] #task ZZ other'));
	await trip('skip counts from the listed date', 'tasks.skip', () => ({ refs: [ref('ZZ water'), ref('ZZ weekly')] }), (r) => [
		r.tasks.length === 2 && r.tasks[0].due === '2030-01-04' && r.tasks[1].due === '2030-01-14'
			&& has(P('Two'), 'every week on Monday, Wednesday, Friday when done 🏁 delete 🛫 2030-01-03 📅 2030-01-04\n\t- [ ] #task ZZ fill can 📅 2030-01-03\n')[0],
		lines(P('Two')).join('\n'),
	]);
	const once = await call('tasks.skip', { ref: ref('ZZ plain') });
	check('skip is refused for a task that does not repeat', once.error?.code === 'invalid_task' && !diff(start, notes()).length, JSON.stringify(once));
	await trip('edit several', 'tasks.edit', () => ({ refs: [ref('ZZ plain'), ref('ZZ other')], changes: { due: '2030-02-01', priority: 'high' } }), (r) => [r.tasks.every((t) => t.due === '2030-02-01' && t.priority === 'high'), JSON.stringify(r)]);
	await trip('delete several', 'tasks.delete', () => ({ refs: [ref('ZZ parent'), ref('ZZ other')], includeChildren: true }), () => [!lines(one).some((l) => /parent|child|first/.test(l)), '']);
	await trip('move several to the Inbox', 'tasks.move', () => ({ refs: [ref('ZZ plain'), ref('ZZ other')], projectPath: null }), () => has(settings.inboxFile, '- [ ] #task ZZ plain\n- [ ] #task ZZ other'));
	await trip('move to a someday project', 'tasks.move', () => ({ ref: ref('ZZ parent'), projectPath: P('Someday') }), () => has(P('Someday'), '\t\t- under child'));
	await trip('reorder within a note', 'tasks.move', () => ({ ref: ref('ZZ last'), position: { where: 'before', ref: ref('ZZ parent') } }), () => has(one, '- [ ] #task ZZ last\n- [ ] #task ZZ parent'));
	await trip('nest under a task', 'tasks.move', () => ({ ref: ref('ZZ other'), position: { where: 'under', ref: ref('ZZ plain') } }), () => has(one, '- [ ] #task ZZ plain\n\t- [ ] #task ZZ other\n'));
	await trip('add beside a subtask, with notes', 'tasks.add', () => ({ fields: { text: 'ZZ new' }, notes: 'a\nb', position: { where: 'after', ref: ref('ZZ child') } }), (r) => [r.task?.text === 'ZZ new' && has(one, '\t\t- under child\n\t- [ ] #task ZZ new\n\t\t- a\n\t\t- b\n\t- first note')[0], lines(one).join('\n')]);
	await trip('replace notes', 'tasks.edit', () => ({ ref: ref('ZZ parent'), notes: 'first note\nchanged\nthird', notesWere: 'first note\nsecond note' }), () => has(one, '\t\t- under child\n\t- first note\n\t- changed\n\t- third\n'));
	await trip('append to a list', 'lists.append', { path: LIST, text: 'Heat', heading: { title: 'Watch', level: 2 } }, () => has(LIST, '- Alien\n- Heat\n\n## Seen'));

	for (const both of [['ZZ parent', 'ZZ child'], ['ZZ child', 'ZZ parent']]) {
		await trip(`complete ${both.join(' and ')} together`, 'tasks.complete', () => ({ refs: both.map(ref) }), () => [lines(one).filter((l) => /- \[x\]/.test(l)).length === 2, lines(one).join('\n')]);
		await trip(`move ${both.join(' and ')} together`, 'tasks.move', () => ({ refs: both.map(ref), projectPath: P('Two') }), () => has(P('Two'), '- [ ] #task ZZ parent 📅 2030-01-05\n\t- [ ] #task ZZ child\n'));
	}

	// Reopening, after the note changed.
	for (const [close, open, text] of [['complete', 'uncomplete', 'ZZ weekly'], ['complete', 'uncomplete', 'ZZ parent'], ['cancel', 'uncancel', 'ZZ parent']]) {
		await fresh();
		const done = await ok(`tasks.${close}`, { ref: ref(text) });
		await run(`await app.vault.process(app.vault.getAbstractFileByPath(${JSON.stringify(one)}), (c) => c.replace('ZZ plain', 'ZZ plain changed'))`);
		const again = await call(`tasks.${open}`, { closed: done.closed });
		check(`${open} "${text}" after a nearby change`, again.ok && again.result.message === null && notes()[one] === start[one].replace('ZZ plain', 'ZZ plain changed'), JSON.stringify(again.error ?? notes()[one]));
		await run(`await app.vault.process(app.vault.getAbstractFileByPath(${JSON.stringify(one)}), (c) => c.replace('ZZ plain changed', 'ZZ plain'))`);
		await sleep(600);
	}
	check('the notes are as they were', !diff(start, notes()).length);

	// Projects.
	await trip('project properties', 'projects.update', { path: one, changes: { status: 'on-hold', start: '2030-01-01', due: '2030-03-01', sequential: true } }, (r) => [r.project?.status === 'on-hold' && r.project.due === '2030-03-01' && r.project.sequential, JSON.stringify(r)]);
	await trip('area, with sub-projects', 'projects.update', { path: one, changes: { area: 'ZZ Elsewhere' } }, () => [[one, P('Two'), P('Three')].every((p) => has(p, 'area: "[[ZZ Elsewhere]]"')[0]), '']);
	const loop = await call('projects.update', { path: one, changes: { parent: P('Three') } });
	check('a loop of parents is refused', loop.error?.code === 'invalid_project' && !diff(start, notes()).length);

	await run(`app.vault.setConfig('alwaysUpdateLinks', false); app.vault.setConfig('trashOption', 'local');`);
	await trip('rename, with links and parents, never asking', 'projects.rename', { path: one, name: 'ZZ Renamed' }, (r) => [r.projectPath === P('Renamed') && has(P('Two'), 'parent: "[[ZZ Renamed]]"')[0], notes()[P('Two')]]);
	check('the link setting is unchanged', (await run(`return app.vault.getConfig('alwaysUpdateLinks')`)) === false);
	const clash = await call('projects.rename', { path: one, name: 'zz two' });
	check('a clash of names is refused', clash.error?.code === 'project_exists');

	if (!settings.projectTemplateAcceptsAnswers) {
		const refused = await call('projects.create', { name: 'ZZ Made' });
		check('creating is refused while the setting is off', refused.error?.code === 'project_creation_not_ready');
	}
	await run(`app.plugins.plugins.purist.settings.projectTemplateAcceptsAnswers = true`);
	const active = () => run(`return JSON.stringify([app.workspace.getActiveFile()?.path ?? null, app.workspace.getLeavesOfType('markdown').length, document.hasFocus(), require('electron').remote.getCurrentWindow().isFocused()])`);
	await run(`await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(LIST)}))`);
	const wasActive = await active();
	await trip('create a project', 'projects.create', { name: 'ZZ Made', parent: one, sequential: true, place: { after: P('Two') } }, async (r) => {
		check('creating does not change what Obsidian shows or take focus', (await active()) === wasActive, `${wasActive} -> ${await active()}`);
		return [r.project?.parentPath === one && r.project.area === 'ZZ Area' && r.project.sequential && r.project.order > 0, JSON.stringify(r)];
	});
	// Someone opens another tab while the project is being made: it must survive.
	await fresh();
	const making = ok('projects.create', { name: 'ZZ Made' });
	await run(`for (let i = 0; i < 300 && !app.vault.getAbstractFileByPath(${JSON.stringify(P('Made'))}); i++) await new Promise((r) => setTimeout(r, 5)); await app.workspace.getLeaf('tab').openFile(app.vault.getAbstractFileByPath(${JSON.stringify(P('Two'))}))`);
	const made = await making;
	const tabs = await run(`return app.workspace.getLeavesOfType('markdown').map((l) => l.view.file?.path ?? l.getViewState().state?.file).sort()`);
	check('a tab opened meanwhile is left alone', tabs.join() === [LIST, P('Two')].sort().join(), tabs.join());
	await run(`app.workspace.getLeavesOfType('markdown').filter((l) => l.getViewState().state?.file === ${JSON.stringify(P('Two'))}).forEach((l) => l.detach())`);
	await ok('changes.undo', { id: made.changeId });
	await fresh();
	const sub = await ok('tasks.toProject', { ref: ref('ZZ parent'), name: 'ZZ Made', parent: one, sequential: true });
	await fresh();
	const subProject = snap.projects.find((p) => p.path === sub.projectPath);
	check('turn a task into a sub-project', subProject?.parentPath === one && subProject.area === 'ZZ Area' && has(P('Made'), '- [ ] #task ZZ child')[0] && !has(one, 'ZZ parent')[0], notes()[P('Made')]);
	await ok('changes.undo', { id: sub.changeId });
	check('  undo puts the task back', notes()[one] === start[one]);
	rmSync(join(vault, P('Made')));
	await sleep(600);
	await trip('create a project with no area', 'projects.create', { name: 'ZZ Made' }, (r) => [r.project?.area === null && r.project.status === 'active', JSON.stringify(r)]);
	const favorites = snap.favorites;
	const set = await call('favorites.set', { favorites: [{ type: 'project', path: one }] });
	check('favorites are saved', set.ok && JSON.parse(readFileSync(settingsFile, 'utf8')).favorites[0].path === one, JSON.stringify(set.error ?? favorites));
	await run(`app.plugins.plugins.purist.settings.favorites.push({ type: 'project', path: '4. Projects/ZZ Missing.md' })`);
	const again = await call('favorites.set', { favorites: [] });
	const savedList = JSON.parse(readFileSync(settingsFile, 'utf8')).favorites;
	check('a favorite whose note is missing is kept', again.ok && savedList.length === 1 && savedList[0].path.includes('ZZ Missing'), JSON.stringify(savedList));
	const startDay = snap.settings.showOnStartDay;
	const flipped = await call('settings.update', { showOnStartDay: !startDay });
	check('the start day switch is saved', flipped.ok && (await call('snapshot', {}, true)).result.settings.showOnStartDay === !startDay, JSON.stringify(flipped));
	await call('settings.update', { showOnStartDay: startDay });
	check('no other setting can be changed', (await call('settings.update', { inboxFile: 'x' })).error?.code === 'bad_request');

	const read = await call('lists.headings', { path: LIST }, true);
	check('headings can be read with changes off', read.ok && read.result.headings.length === 2, JSON.stringify(read));
	const refused = await call('lists.append', { path: LIST, text: 'x' }, true);
	check('a write is refused with changes off', refused.error?.code === 'read_only');
} finally {
	await run(`app.workspace.getLeavesOfType('markdown').filter((l) => l.view.file?.path === ${JSON.stringify(LIST)}).forEach((l) => l.detach()); window.__watch.disconnect(); app.vault.setConfig('alwaysUpdateLinks', ${JSON.stringify(config.links)}); app.vault.setConfig('trashOption', ${JSON.stringify(config.trash)});`).catch(() => {});
	await run(`const p = app.plugins.plugins.purist; const old = ${settingsBefore}; p.settings.projectTemplateAcceptsAnswers = old.projectTemplateAcceptsAnswers; p.settings.favorites = old.favorites; await p.saveSettings?.();`).catch((e) => console.log('Settings not restored:', e.message));
	for (const path of [...Object.keys(mine), P('Renamed'), P('Made')]) rmSync(join(vault, path), { force: true });
	for (const name of ['ZZ Made', 'ZZ Made 2', 'ZZ Made 3', 'ZZ Made 4']) rmSync(join(vault, '.trash', `${name}.md`), { force: true });
	await sleep(500);
	rmSync(spool, { recursive: true, force: true });
	const left = diff(original, notes());
	check('test-vault is as it was', !left.length, left.join(', '));
	cdp.close();
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
