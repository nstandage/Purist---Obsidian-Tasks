// Compares every view in an API snapshot (JSON file) with what Purist shows on
// screen in the isolated test Obsidian. Refuses to run on any other vault.
//   node scripts/compare-snapshot.mjs <snapshot.json>
import { readFileSync } from 'node:fs';
import { connect } from './cdp.mjs';

const snapshot = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const cdp = await connect();
const run = (code) => cdp.evaluate(`await (async () => { ${code} })()`);

const base = await run(`return app.vault.adapter.basePath`);
if (!base.endsWith('/test-vault')) throw new Error(`Refusing to run against ${base}`);

// What the open Purist tab shows for each route.
const screen = await run(`
	const p = app.plugins.plugins.purist;
	await p.openPurist();
	await p.store.reload();
	await new Promise((r) => setTimeout(r, 1500));
	const view = app.workspace.getLeavesOfType('purist-view')[0].view;
	const state = view.state;
	const routes = ${JSON.stringify(routesOf(snapshot))};
	const out = {};
	for (const [name, route] of routes) {
		state.route = route;
		await new Promise((r) => setTimeout(r, 30));
		const c = state.content;
		out[name] = {
			title: c.title,
			error: c.error,
			sections: c.sections.map((s) => ({
				key: s.key,
				title: s.title,
				projects: (s.projects ?? []).map((x) => x.project?.path ?? x.path),
				rows: s.rows.map((r) => [r.task.key, r.depth, r.dimmed, r.source]),
			})),
		};
	}
	state.route = { type: 'inbox' };
	return out;
`);

function routesOf(s) {
	return [
		['inbox', { type: 'inbox' }],
		['upcoming', { type: 'upcoming' }],
		...Object.keys(s.views.perspectives).map((id) => [`perspective:${id}`, { type: 'perspective', id }]),
		...Object.keys(s.views.projects).map((path) => [`project:${path}`, { type: 'project', path }]),
		...Object.keys(s.views.otherProjects ?? {}).map((path) => [`project:${path}`, { type: 'project', path }]),
		...Object.keys(s.views.tags).map((tag) => [`tag:${tag}`, { type: 'tag', tag }]),
	];
}

function api(name) {
	const [kind, ...rest] = name.split(':');
	const key = rest.join(':');
	if (kind === 'project') return snapshot.views.projects[key] ?? snapshot.views.otherProjects[key];
	return kind === 'inbox' || kind === 'upcoming' ? snapshot.views[kind] : snapshot.views[kind === 'perspective' ? 'perspectives' : 'tags'][key];
}

let ok = 0;
const bad = [];
for (const name of Object.keys(screen)) {
	const a = api(name);
	const s = screen[name];
	const mine = {
		title: a.title,
		error: a.error,
		sections: a.sections.map((x) => ({ key: x.key, title: x.title, projects: x.projects, rows: x.rows.map((r) => [r.task, r.depth, r.dimmed, r.source]) })),
	};
	if (JSON.stringify(mine) === JSON.stringify(s)) ok++;
	else {
		bad.push(name);
		if (process.env.DEBUG) console.log(JSON.stringify(mine) + '\n' + JSON.stringify(s));
	}
}
console.log(`${ok} of ${Object.keys(screen).length} views match what Purist shows`);
for (const name of bad) console.log(`MISMATCH ${name}`);
process.exit(bad.length ? 1 : 0);
