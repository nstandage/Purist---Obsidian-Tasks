// End-to-end checks against the isolated test Obsidian (see README), using the
// real Tasks, QuickAdd and Templater plugins and real key events.
// It creates its own "ZZ E2E" notes in ./test-vault and removes them again.
//   node scripts/e2e.mjs [screenshot-dir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from './cdp.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });

const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const base = await run(`return app.vault.adapter.basePath`);
if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);

const PROJECT = '4. Projects/ZZ E2E Project.md';
const JOURNAL = '1. Journals/ZZ E2E Journal.md';
const NEW_PROJECT = '4. Projects/ZZ E2E Trip.md';

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
	if (ok) passed++;
	else failures.push(name);
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `\n     ${detail}`}`);
}

async function until(expression, timeout = 5000) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		const value = await run(`return ${expression}`);
		if (value) return value;
		await sleep(100);
	}
	return null;
}

const read = (path) => run(`return await app.vault.adapter.read(${JSON.stringify(path)})`);
const write = (path, content) =>
	run(`const p = ${JSON.stringify(path)}; const f = app.vault.getAbstractFileByPath(p);
		if (f) await app.vault.modify(f, ${JSON.stringify(content)}); else await app.vault.create(p, ${JSON.stringify(content)});`);
const remove = (path) =>
	run(`const f = app.vault.getAbstractFileByPath(${JSON.stringify(path)}); if (f) await app.vault.delete(f);`);

const KEYS = {
	ArrowUp: ['ArrowUp', 'ArrowUp', 38],
	ArrowDown: ['ArrowDown', 'ArrowDown', 40],
	ArrowRight: ['ArrowRight', 'ArrowRight', 39],
	Space: [' ', 'Space', 32, ' '],
	Backspace: ['Backspace', 'Backspace', 8],
	Enter: ['Enter', 'Enter', 13, '\r'],
	Escape: ['Escape', 'Escape', 27],
	m: ['m', 'KeyM', 77, 'm'],
	n: ['n', 'KeyN', 78, 'n'],
	o: ['o', 'KeyO', 79, 'o'],
	z: ['z', 'KeyZ', 90],
	d: ['d', 'KeyD', 68],
	P: ['P', 'KeyP', 80],
};
/** modifiers: "meta", "shift" */
async function press(name, ...mods) {
	const [key, code, vk, text] = KEYS[name];
	const modifiers = (mods.includes('meta') ? 4 : 0) | (mods.includes('shift') ? 8 : 0);
	const common = { key, code, windowsVirtualKeyCode: vk, modifiers };
	const typed = text && !mods.includes('meta') ? { text } : {};
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...common, ...typed });
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
	await sleep(120);
}
const type = async (text) => {
	await cdp.send('Input.insertText', { text });
	await sleep(250);
};
const shot = async (name) => {
	if (!shots) return;
	const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(`${shots}/${name}.png`, Buffer.from(data, 'base64'));
};

const rowJs = (text) =>
	`[...document.querySelectorAll('.purist-row')].find(r => r.querySelector('.purist-text').innerText.trim().startsWith(${JSON.stringify(text)}))`;
async function select(text, extra = '') {
	const ok = await until(`!!(${rowJs(text)})`);
	if (!ok) throw new Error(`No row "${text}"`);
	await run(`(${rowJs(text)}).dispatchEvent(new MouseEvent('click', { bubbles: true, ${extra} }));
		app.plugins.plugins.purist && document.querySelector('.view-content.purist-view').focus();`);
	await sleep(100);
}
const nav = (name) =>
	run(`[...document.querySelectorAll('.purist-sidebar .purist-nav')].find(b => b.querySelector('.purist-nav-name').innerText.trim() === ${JSON.stringify(name)}).click()`);
const rowTexts = () =>
	run(`return [...document.querySelectorAll('.purist-row .purist-text')].map(e => e.innerText.trim())`);
const closeModals = () =>
	run(`for (let i = 0; i < 5; i++) document.querySelector('.modal-container .modal-close-button')?.click();
		document.querySelectorAll('.modal-bg').forEach(b => b.click()); document.querySelectorAll('.notice').forEach(n => n.remove());`);
const modalButton = (pattern) =>
	run(`[...document.querySelectorAll('.modal-container:last-of-type button')].find(b => ${pattern}.test(b.innerText)).click()`);

const projectNote = [
	'---',
	'status: active',
	'area: "[[5. 🟡 Home]]"',
	'sequential: true',
	'---',
	'## Actions',
	'- [ ] #task e2e first action',
	'\t- [ ] #task e2e nested action',
	'- [ ] #task e2e water plants 🔁 every week when done 📅 2026-12-01',
	'',
	'## Ideas & Notes',
	'',
].join('\n');
const journal = [
	'# ZZ E2E',
	'',
	'- [ ] #task e2e alpha',
	'- [ ] #task e2e bravo',
	'- [ ] #task e2e twin',
	'- [ ] #task e2e twin',
	'- [ ] #task e2e charlie [[ZZ E2E Project]]',
	'\t- a child note',
	'- [ ] #task ZZ E2E Trip #context/errand 🆔 e2etrip',
	'\t- [ ] book flights',
	'\t- pack light',
	'- [ ] #task e2e waits ⛔ e2etrip',
	'',
].join('\n');

async function reset() {
	await closeModals();
	await remove(NEW_PROJECT);
	await write(PROJECT, projectNote);
	await write(JOURNAL, journal);
	await until(`app.plugins.plugins.purist.store.snapshot.tasks.filter(t => t.path === ${JSON.stringify(JOURNAL)}).length === 7
		&& app.plugins.plugins.purist.store.snapshot.tasks.filter(t => t.path === ${JSON.stringify(PROJECT)}).length === 3`);
}

try {
	await run(`
		delete window.__perspectives; delete window.__excluded;
		window.__errors = [];
		if (!window.__hooked) {
			window.__hooked = true;
			const original = console.error.bind(console);
			console.error = (...a) => { window.__errors.push(a.map(x => x?.stack || String(x)).join(' ').slice(0, 600)); original(...a); };
			window.addEventListener('error', e => window.__errors.push(String(e.error?.stack || e.message)));
			window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason?.stack || e.reason)));
		}
		if (activeWindow !== window) { app.setting.close?.(); activeWindow.close(); }
		await app.plugins.loadManifests();
		await app.plugins.disablePlugin('purist');
		await app.plugins.enablePluginAndSave('purist');
		app.workspace.detachLeavesOfType('markdown');
		await new Promise(r => setTimeout(r, 500));
		await app.plugins.plugins.purist.openPurist();
	`);
	await reset();

	// --- Inbox, selection, complete, undo
	await nav('Inbox');
	let texts = await rowTexts();
	check('inbox lists journal tasks', texts.includes('e2e alpha'), texts.join(' | '));
	check('inbox leaves out project-note tasks', !texts.includes('e2e first action'));
	await shot('01-inbox');

	await select('e2e alpha');
	await press('ArrowDown', 'shift');
	check('shift+arrow selects two', (await run(`return document.querySelectorAll('.purist-row.is-selected').length`)) === 2);
	await press('Space');
	await until(`!(${rowJs('e2e bravo')})`);
	let text = await read(JOURNAL);
	check('space completes all selected', /\[x\] #task e2e alpha ✅/.test(text) && /\[x\] #task e2e bravo ✅/.test(text), text);
	await press('z', 'meta');
	await until(`!!(${rowJs('e2e alpha')})`);
	check('⌘Z undoes the whole bulk action', (await read(JOURNAL)) === journal, await read(JOURNAL));

	// --- Keys after a real mouse click on a sidebar button
	const at = await run(`const b = [...document.querySelectorAll('.purist-sidebar .purist-nav')][0].getBoundingClientRect(); return {x: b.x + b.width / 2, y: b.y + b.height / 2};`);
	for (const type of ['mousePressed', 'mouseReleased']) {
		await cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
	}
	await sleep(200);
	await press('ArrowDown');
	const picked = await run(`return document.querySelector('.purist-row.is-selected .purist-text')?.innerText.trim()`);
	await press('Space');
	await sleep(700);
	check('Space completes after clicking the sidebar', !!picked && (await run(`return !(${rowJs('__PICKED__')})`.replace('"__PICKED__"', JSON.stringify(picked)))), String(picked));
	await press('z', 'meta');
	await sleep(700);

	// --- CRLF files
	const crlf = '1. Journals/ZZ E2E CRLF.md';
	await write(crlf, 'x\r\n- [ ] #task e2e crlf\r\n');
	await select('e2e crlf');
	await press('Space');
	await sleep(700);
	check('completes a task in a CRLF file', /^x\r\n- \[x\] #task e2e crlf ✅ [\d-]+\r\n$/.test(await read(crlf)), JSON.stringify(await read(crlf)));
	await remove(crlf);

	// --- Cancel, duplicates
	await run(`[...document.querySelectorAll('.purist-row')].filter(r => r.innerText.includes('e2e twin'))[1].dispatchEvent(new MouseEvent('click', {bubbles:true})); document.querySelector('.view-content.purist-view').focus();`);
	await press('Backspace');
	await until(`[...document.querySelectorAll('.purist-row')].filter(r => r.innerText.includes('e2e twin')).length === 1`);
	text = await read(JOURNAL);
	check(
		'⌫ cancels only the selected duplicate',
		/- \[ \] #task e2e twin\n- \[-\] #task e2e twin ❌ \d{4}-\d\d-\d\d\n/.test(text),
		text,
	);
	const cancelled = await run(
		`return app.plugins.plugins['obsidian-tasks-plugin'].apiV1.queryTasks('cancelled on today\\ndescription includes e2e twin').length`,
	);
	check('Tasks itself reads the cancelled date', cancelled === 1, String(cancelled));
	await press('z', 'meta');
	await sleep(500);
	check('undo restores the cancelled task', (await read(JOURNAL)) === journal);

	// --- Move with the picker
	await select('e2e charlie');
	await press('m');
	check('M opens the project picker', !!(await until(`!!document.querySelector('.prompt input')`)));
	await type('ZZ E2E Pro');
	const options = await run(`return [...document.querySelectorAll('.prompt .suggestion-item')].map(e => e.innerText)`);
	check('picker offers "Create new project" last', options.at(-1) === 'Create new project', options.join(' | '));
	await press('Enter');
	await until(`!(${rowJs('e2e charlie')})`);
	let project = await read(PROJECT);
	check(
		'move appends task and child note under Actions',
		project.includes('📅 2026-12-01\n- [ ] #task e2e charlie [[ZZ E2E Project]]\n\t- a child note\n\n## Ideas & Notes'),
		project,
	);
	check('move removes the source lines', !(await read(JOURNAL)).includes('charlie'));
	await press('z', 'meta');
	await until(`!!(${rowJs('e2e charlie')})`);
	check('undo of a move restores both files', (await read(JOURNAL)) === journal && (await read(PROJECT)) === projectNote);

	// --- Project view
	await nav('ZZ E2E Project');
	const view = await run(`return [...document.querySelectorAll('.purist-row')].map(r => [r.querySelector('.purist-text').innerText.trim(), r.classList.contains('is-dimmed'), r.style.getPropertyValue('--purist-depth')])`);
	check(
		'project view: top-level tasks, subtasks closed, sequential dimming, linked task last',
		view.length === 3 &&
			view[0][0] === 'e2e first action' && view[0][1] === false &&
			view[1][0] === 'e2e water plants' && view[1][1] === true &&
			view[2][0].startsWith('e2e charlie'),
		JSON.stringify(view),
	);
	await run(`document.querySelector('.purist-nested-toggle').click()`);
	await sleep(300);
	const withSubtask = await run(`return [...document.querySelectorAll('.purist-row')].map(r => [r.querySelector('.purist-text').innerText.trim(), r.classList.contains('is-dimmed'), r.style.getPropertyValue('--purist-depth')])`);
	check(
		'opening a task lists its subtask as a row under it',
		withSubtask.length === 4 && withSubtask[1][0] === 'e2e nested action' && withSubtask[1][2] === '1' && withSubtask[1][1] === false,
		JSON.stringify(withSubtask),
	);
	await run(`document.querySelector('.purist-nested-toggle').click()`);
	await sleep(300);
	await shot('02-project');

	// --- Completing a parent completes what is under it
	const CASCADE = '4. Projects/ZZ E2E Cascade.md';
	const cascadeNote = [
		'---',
		'status: active',
		'---',
		'## Actions',
		'- [ ] #task e2e cascade parent',
		'\t- [ ] #task e2e cascade child',
		'\t\t- [ ] #task e2e cascade grandchild',
		'',
		'## Ideas & Notes',
		'',
	].join('\n');
	await write(CASCADE, cascadeNote);
	await until(`app.plugins.plugins.purist.store.snapshot.tasks.filter(t => t.path === ${JSON.stringify(CASCADE)}).length === 3`);
	await sleep(600);
	await nav('ZZ E2E Cascade');
	await select('e2e cascade parent');
	await press('Space');
	const asked = await until(`document.querySelector('.modal-container .modal-title')?.innerText`);
	check('completing a parent asks first, with the subtask count', /“e2e cascade parent” and 2 subtasks\?/.test(asked ?? ''), String(asked));
	await press('Escape');
	await sleep(400);
	check('Esc cancels and writes nothing', (await read(CASCADE)) === cascadeNote, await read(CASCADE));
	await select('e2e cascade parent');
	await press('Space');
	await until(`document.querySelector('.modal-container .modal-title')?.innerText`);
	await press('Enter');
	await sleep(1200);
	const closed = await read(CASCADE);
	check(
		'Enter completes the parent and every subtask together',
		(closed.match(/\[x\] #task e2e cascade/g) ?? []).length === 3 && !closed.includes('[ ] #task'),
		closed,
	);
	await press('z', 'meta');
	await sleep(900);
	check('one undo restores them all', (await read(CASCADE)) === cascadeNote, await read(CASCADE));
	await closeModals();
	await remove(CASCADE);
	await sleep(500);
	await nav('ZZ E2E Project');

	// --- A recurring parent: its subtasks are completed and copied under the next occurrence (both Tasks orders)
	const RECUR = '4. Projects/ZZ E2E Recurring.md';
	const recurNote = [
		'---',
		'status: active',
		'---',
		'## Actions',
		'- [ ] #task e2e review 🔁 every week 📅 2026-12-01',
		'\t- a note under it',
		'\t- [ ] #task e2e open step 🛫 2026-11-28 📅 2026-12-01',
		'\t- [x] #task e2e done step ✅ 2026-11-30',
		'',
		'## Ideas & Notes',
		'',
	].join('\n');
	const tasksData = '.obsidian/plugins/obsidian-tasks-plugin/data.json';
	const tasksSettings = await read(tasksData);
	const setNextLine = (on) =>
		run(`const f = ${JSON.stringify(tasksData)}; const d = JSON.parse(await app.vault.adapter.read(f)); d.recurrenceOnNextLine = ${on};
			await app.vault.adapter.write(f, JSON.stringify(d, null, 2)); await app.plugins.plugins['obsidian-tasks-plugin'].loadSettings();`);
	const dayOf = (line) => /📅 (\d{4}-\d{2}-\d{2})/.exec(line)?.[1];
	const plus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
	try {
		for (const onNextLine of [false, true]) {
			await setNextLine(onNextLine);
			await write(RECUR, recurNote);
			await until(`app.plugins.plugins.purist.store.snapshot.tasks.filter(t => t.path === ${JSON.stringify(RECUR)}).length === 2`);
			await sleep(600);
			await nav('ZZ E2E Recurring');
			await select('e2e review');
			await press('Space');
			await until(`document.querySelector('.modal-container .modal-title')?.innerText`);
			await press('Enter');
			await sleep(1500);
			const out = (await read(RECUR)).split('\n');
			const open = out.findIndex((l) => /^- \[ \] #task e2e review/.test(l));
			const done = out.findIndex((l) => /^- \[x\] #task e2e review/.test(l));
			const fresh = out[open] ?? '';
			const shift = fresh && dayOf(fresh) ? Math.round((Date.parse(dayOf(fresh)) - Date.parse('2026-12-01')) / 86400000) : NaN;
			const label = onNextLine ? 'new occurrence below' : 'new occurrence above';
			check(`recurring parent, ${label}: done block and new occurrence are in the order Tasks chose`, open >= 0 && done >= 0 && (onNextLine ? done < open : open < done), out.join('\n'));
			const after = out.slice(open + 1, open + 4);
			check(
				`recurring parent, ${label}: the new occurrence gets unchecked copies, dates moved with it`,
				shift > 0 &&
					after[0] === '\t- a note under it' &&
					after[1] === `\t- [ ] #task e2e open step 🛫 ${plus('2026-11-28', shift)} 📅 ${plus('2026-12-01', shift)}` &&
					after[2] === '\t- [ ] #task e2e done step',
				out.join('\n'),
			);
			const closedLines = out.slice(done + 1, done + 4);
			check(
				`recurring parent, ${label}: the old block is completed in place`,
				closedLines[0] === '\t- a note under it' &&
					/^\t- \[x\] #task e2e open step .* ✅ /.test(closedLines[1] ?? '') &&
					closedLines[2] === '\t- [x] #task e2e done step ✅ 2026-11-30',
				out.join('\n'),
			);
			await press('z', 'meta');
			await sleep(900);
			check(`recurring parent, ${label}: one undo restores the note exactly`, (await read(RECUR)) === recurNote, await read(RECUR));
			await closeModals();
			await remove(RECUR);
			await sleep(500);
		}
	} finally {
		await run(`await app.vault.adapter.write(${JSON.stringify(tasksData)}, ${JSON.stringify(tasksSettings)}); await app.plugins.plugins['obsidian-tasks-plugin'].loadSettings();`);
		await remove(RECUR);
	}
	await nav('ZZ E2E Project');

	// --- Recurring complete
	const menuFor = async (text) => {
		await run(`const r = (${rowJs(text)}).querySelector('.purist-text'); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: b.x + 5, clientY: b.y + 5 }))`);
		await until(`!!document.querySelector('.menu .purist-menu-title')`);
		return run(`return [...document.querySelectorAll('.menu .purist-menu-title > span:first-child')].map((e) => e.innerText)`);
	};
	check('a task that does not repeat has no skip in its menu', !(await menuFor('e2e first action')).includes('Skip this time'));
	await press('Escape');
	check('a repeating task has it', (await menuFor('e2e water plants')).includes('Skip this time'));
	await run(`[...document.querySelectorAll('.menu .menu-item')].find((e) => e.innerText.includes('Skip this time')).click()`);
	await sleep(900);
	const skippedNote = await read(PROJECT);
	check('skip moves it on from the date it had, without completing it', skippedNote === projectNote.replace('2026-12-01', '2026-12-08'), skippedNote);
	await press('z', 'meta');
	await sleep(900);
	check('undo of a skip restores the note', (await read(PROJECT)) === projectNote);

	await select('e2e water plants');
	await press('Space');
	await sleep(700);
	project = await read(PROJECT);
	check(
		'completing a recurring task writes the next occurrence',
		(project.match(/e2e water plants/g) ?? []).length === 2 && /\[x\] #task e2e water plants.*✅/.test(project),
		project,
	);
	await press('z', 'meta');
	await sleep(500);
	check('undo of a recurring completion', (await read(PROJECT)) === projectNote);

	// --- Edit
	await select('e2e first action');
	await press('Enter');
	check('↵ opens the Tasks edit modal', !!(await until(`!!document.querySelector('.modal textarea, .modal #description')`)));
	await run(`const t = document.querySelector('.modal textarea, .modal #description'); t.value = 'e2e first action edited'; t.dispatchEvent(new Event('input', {bubbles:true}));`);
	await sleep(200);
	await modalButton('/apply/i');
	await sleep(700);
	check('edit writes the new line', (await read(PROJECT)).includes('- [ ] #task e2e first action edited\n\t- [ ] #task e2e nested'), await read(PROJECT));

	// --- Add
	await run(`document.querySelector('.view-content.purist-view').focus()`);
	await press('n');
	await until(`!!document.querySelector('.modal textarea, .modal #description')`);
	await run(`const t = document.querySelector('.modal textarea, .modal #description'); t.value = 'e2e added'; t.dispatchEvent(new Event('input', {bubbles:true}));`);
	await sleep(200);
	await modalButton('/apply/i');
	await sleep(700);
	project = await read(PROJECT);
	check('N adds under Actions in a project view', /#task e2e water plants[^\n]*\n- \[ \] #task e2e added\n/.test(project), project);

	// --- Changed underneath: abort, do not damage
	await select('e2e added');
	const changed = project.replace('#task e2e added', '#task e2e added elsewhere');
	await run(`await app.vault.adapter.write(${JSON.stringify(PROJECT)}, ${JSON.stringify(changed)}); app.plugins.plugins.purist.actions.complete([{path:${JSON.stringify(PROJECT)}, line: ${project.split('\n').indexOf('- [ ] #task e2e added')}, raw: '- [ ] #task e2e added'}]);`);
	await sleep(900);
	check('a stale line aborts the write', (await read(PROJECT)) === changed, await read(PROJECT));

	// --- Jump
	await run(`document.querySelectorAll('.notice').forEach(n => n.remove())`);
	await select('e2e first action edited');
	await press('o');
	const opened = await until(`app.workspace.activeLeaf?.view?.file?.path === ${JSON.stringify(PROJECT)} && app.workspace.activeLeaf.view.editor.getCursor().line`);
	check('O jumps to the line in the note, keeping Purist open', opened === 6, String(opened));
	check('Purist tab still exists', (await run(`return app.workspace.getLeavesOfType('purist-view').length`)) === 1);
	await run(`app.workspace.detachLeavesOfType('markdown'); await app.plugins.plugins.purist.openPurist();`);

	// --- Upcoming
	await reset();
	await nav('Upcoming');
	const headings = await run(`return [...document.querySelectorAll('.purist-list h3')].map(h => h.innerText)`);
	check('upcoming sections', headings[0] === 'Overdue' && headings.includes('Today') && headings.includes('Tomorrow'), headings.join(' | '));
	await shot('03-upcoming');

	// --- Perspectives, including the JavaScript query from the vault's dashboard
	await run(`
		const p = app.plugins.plugins.purist;
		window.__perspectives = p.settings.perspectives;
		p.settings.perspectives = [
			{ id: 'e2e-now', name: 'E2E Now', icon: 'star', groupBy: 'area', onlyAvailable: false, query: ["path does not include Templates","not done","starts before tomorrow","is not blocked","tags do not include #context/waiting","tags do not include #context/hold","filter by function (task.file.property('status') ?? 'active') === 'active'","filter by function if (task.file.property('sequential') !== true) return true; const open = query.allTasks.filter(t => t.file.path === task.file.path && (t.status.type === 'TODO' || t.status.type === 'IN_PROGRESS')); return task.lineNumber === Math.min(...open.map(t => t.lineNumber));","hide backlinks","group by folder","short mode"].join('\\n') },
			{ id: 'e2e-avail', name: 'E2E Available', icon: 'flag', groupBy: 'none', onlyAvailable: true, query: 'not done\\ndescription includes e2e' },
			{ id: 'e2e-bad', name: 'E2E Broken', icon: 'x', groupBy: 'none', onlyAvailable: false, query: 'nonsense line' },
		];
		await p.saveSettings();
	`);
	await sleep(300);
	await nav('E2E Now');
	await sleep(400);
	const now = await run(`return {rows: document.querySelectorAll('.purist-row').length, error: document.querySelector('.purist-error')?.innerText ?? null, groups: [...document.querySelectorAll('.purist-list h3')].map(h => h.innerText)}`);
	check('perspective with filter by function, query.allTasks and file properties', now.rows > 10 && !now.error && now.groups.length > 1, JSON.stringify(now));
	await shot('04-perspective');
	await nav('E2E Available');
	await sleep(300);
	texts = await rowTexts();
	check(
		'only available hides blocked and later sequential tasks',
		texts.includes('e2e first action') && !texts.includes('e2e nested action') && !texts.includes('e2e waits') && texts.includes('e2e water plants'),
		texts.join(' | '),
	);
	await nav('E2E Broken');
	await sleep(300);
	check('query errors are shown', !!(await run(`return document.querySelector('.purist-error')?.innerText.includes('do not understand')`)));
	await run(`document.querySelector('[aria-label="Edit perspective"]').click()`);
	await sleep(500);
	check('the editor shows the query error', !!(await run(`return document.querySelector('.purist-query-preview.is-error')?.innerText.includes('do not understand')`)));
	await shot('05-perspective-editor');
	await closeModals();

	// --- Move task at cursor
	await reset();
	await run(`const leaf = app.workspace.getLeaf('tab'); await leaf.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(JOURNAL)}), {active:true});
		app.workspace.setActiveLeaf(leaf, {focus:true}); await leaf.setViewState({type:'markdown', state:{file:${JSON.stringify(JOURNAL)}, mode:'source'}, active:true});
		await new Promise(r=>setTimeout(r,400)); leaf.view.editor.setCursor({line:2, ch:0}); leaf.view.editor.focus(); app.commands.executeCommandById('purist:move-task-at-cursor');`);
	check('move-at-cursor opens the picker', !!(await until(`!!document.querySelector('.prompt input')`)));
	await type('ZZ E2E Pro');
	await press('Enter');
	await sleep(900);
	check(
		'move-at-cursor moves the line under the cursor',
		!(await read(JOURNAL)).includes('e2e alpha') && (await read(PROJECT)).includes('- [ ] #task e2e alpha'),
		await read(JOURNAL),
	);
	await run(`app.workspace.detachLeavesOfType('markdown'); await app.plugins.plugins.purist.openPurist();`);

	// --- Process Inbox
	await reset();
	// Only the fixture should be in the queue.
	await run(`const p = app.plugins.plugins.purist; window.__excluded = [...p.settings.excludedFolders];
		const folders = new Set(app.vault.getMarkdownFiles().map(f => f.parent.path).filter(f => f !== '/' && f !== '1. Journals' && !f.startsWith('4. Projects')));
		p.settings.excludedFolders = [...folders].concat(app.vault.getMarkdownFiles().filter(f => f.path.startsWith('1. Journals/') && f.parent.path !== '1. Journals').map(f => f.parent.path));
		await p.saveSettings(); app.commands.executeCommandById('purist:process-inbox');`);
	const current = () => run(`return document.querySelector('.purist-process-title') ? (document.querySelector('.purist-process-title').value + '\\n' + document.querySelector('.purist-process-task').innerText).trim() : (document.querySelector('.purist-process .purist-empty')?.innerText ?? null)`);
	await until(`!!document.querySelector('.purist-process-search')`);
	await sleep(300);
	check('process shows the first task with search focused', (await current())?.startsWith('e2e alpha') && (await run(`return document.activeElement.classList.contains('purist-process-search')`)), await current());
	await shot('06-process');
	await press('ArrowRight', 'meta');
	check('⌘→ skips', (await current())?.startsWith('e2e bravo'), await current());
	await press('d', 'meta');
	await until(`document.querySelector('.purist-process-task')?.innerText.includes('e2e twin')`);
	check('⌘D completes and shows the next', /\[x\] #task e2e bravo/.test(await read(JOURNAL)));
	await press('ArrowRight', 'meta');
	check('skipping one twin shows the other', (await current())?.startsWith('e2e twin'), await current());
	await press('Backspace', 'meta');
	await until(`document.querySelector('.purist-process-task')?.innerText.includes('e2e charlie')`);
	check('⌘⌫ cancels the second twin only', /- \[ \] #task e2e twin\n- \[-\] #task e2e twin/.test(await read(JOURNAL)), await read(JOURNAL));
	const preselected = await run(`return document.querySelector('.purist-process-results .is-active')?.innerText`);
	check('a linked project is preselected', preselected?.startsWith('ZZ E2E Project'), preselected);
	await press('Enter');
	await until(`document.querySelector('.purist-process-task')?.innerText.includes('ZZ E2E Trip')`);
	check('↵ moves to the chosen project', (await read(PROJECT)).includes('#task e2e charlie'), await read(PROJECT));

	// ⌘↵: edit first, then move. Dismissing with Esc must leave processing usable.
	await press('Enter', 'meta');
	await until(`!!document.querySelector('.modal textarea, .modal #description')`);
	await press('Escape');
	await sleep(400);
	check('Esc in the Tasks modal leaves the task', (await current())?.startsWith('ZZ E2E Trip'), await current());

	// --- Task to project, through QuickAdd and Templater
	await run(`document.querySelector('.purist-process-search').focus()`);
	await press('P', 'meta', 'shift');
	check('warns when other tasks depend on the ID', !!(await until(`[...document.querySelectorAll('.modal-title')].some(t => t.innerText === 'Other tasks depend on this one')`)));
	await modalButton('/continue/i');
	const name = await until(`document.querySelector('.purist-prompt-input')?.value`);
	check('name prompt is prefilled without tags or IDs', name === 'ZZ E2E Trip', String(name));
	check('name is fully selected', !!(await until(`(() => { const i = document.querySelector('.purist-prompt-input'); return i.selectionStart === 0 && i.selectionEnd === i.value.length })()`)));
	await press('Enter');
	await until(`!!document.querySelector('.templater-suggester-modal, .prompt input')`, 8000);
	await sleep(300);
	await press('Enter'); // status: active
	await sleep(700);
	await press('Enter'); // area
	await until(`document.querySelector('.purist-process-task')?.innerText.includes('e2e waits')`, 10000);
	const trip = await read(NEW_PROJECT);
	check('template ran', /status: active/.test(trip) && !trip.includes('<%'), trip);
	check('subtasks land under Actions with the task tag', /## Actions\n- \[ \] #task book flights\n/.test(trip), trip);
	check('plain notes land under Ideas & Notes', /## Ideas & Notes\n- pack light\n/.test(trip), trip);
	const after = await read(JOURNAL);
	check('original task and children are removed', !after.includes('ZZ E2E Trip') && !after.includes('book flights'), after);
	check('processing continues with Purist still open', (await run(`return app.workspace.getLeavesOfType('purist-view').length`)) === 1);
	await closeModals();

	// Cancelled template prompts leave the task untouched.
	await remove(NEW_PROJECT);
	await write(JOURNAL, journal);
	await sleep(1000);
	await run(`app.workspace.detachLeavesOfType('markdown'); const p = app.plugins.plugins.purist; await p.openPurist(); await p.store.reload();
		const t = p.store.snapshot.tasks.find(t => t.text.startsWith('ZZ E2E Trip')); t.id = ''; p.actions.taskToProject(t);`);
	await until(`!!document.querySelector('.purist-prompt-input')`);
	await sleep(200);
	await press('Enter');
	await until(`!!document.querySelector('.prompt input')`, 8000);
	await sleep(300);
	await press('Escape');
	await sleep(700);
	await press('Escape');
	await sleep(1500);
	const half = await run(`return app.vault.getAbstractFileByPath(${JSON.stringify(NEW_PROJECT)}) ? await app.vault.adapter.read(${JSON.stringify(NEW_PROJECT)}) : null`);
	check('the cancelled prompts really ran', half !== null && /status: null/.test(half), String(half));
	check('cancelling the template keeps the task', (await read(JOURNAL)) === journal, await read(JOURNAL));

	// --- iPhone layout (Obsidian's mobile emulation)
	await closeModals();
	await run(`const p = app.plugins.plugins.purist; p.settings.excludedFolders = window.__excluded; await p.saveSettings();`);

	const errors = await run(`return window.__errors`);
	check('no console errors', errors.length === 0, errors.join('\n     '));
} finally {
	await closeModals().catch(() => {});
	await run(`const p = app.plugins.plugins.purist; if (p) { if (window.__perspectives) p.settings.perspectives = window.__perspectives; delete window.__perspectives; if (window.__excluded) p.settings.excludedFolders = window.__excluded; await p.saveSettings(); }`).catch(() => {});
	for (const path of [PROJECT, JOURNAL, NEW_PROJECT, '1. Journals/ZZ E2E CRLF.md']) await remove(path).catch(() => {});
	cdp.close();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
