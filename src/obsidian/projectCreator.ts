// Creates a project by running the configured QuickAdd choice, then waits for
// its template to finish.

import { getFrontMatterInfo, normalizePath, Notice, parseYaml, TFile, type App, type Plugin } from 'obsidian';
import { inFolder } from '../data/selectors';
import type { PuristSettings } from '../data/settings';
import { pluginById } from './tasksPlugin';

type QuickAddPlugin = Plugin & {
	api?: { executeChoice(name: string, variables?: Record<string, string>): Promise<unknown> };
};

type TemplaterPlugin = Plugin & { templater?: { files_with_pending_templates?: Set<string> } };

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

async function waitForTemplate(app: App, file: TFile): Promise<void> {
	const templater = pluginById<TemplaterPlugin>(app, 'templater-obsidian')?.templater;
	// Prompts may be waiting on the user, so a running template gets plenty of time.
	for (let i = 0; i < 3000 && templater?.files_with_pending_templates?.has(file.path); i++) await sleep(200);
	for (let i = 0; i < 50 && (await app.vault.read(file)).includes('<%'); i++) await sleep(200);
}

/** A cancelled template prompt leaves an empty or "null" value behind. */
async function setupWasCancelled(app: App, file: TFile, settings: PuristSettings): Promise<boolean> {
	const content = await app.vault.read(file);
	const info = getFrontMatterInfo(content);
	if (!info.exists) return false;
	const fm = (parseYaml(info.frontmatter) ?? {}) as Record<string, unknown>;
	return [settings.properties.status, settings.properties.area].some((name) => {
		if (!(name in fm)) return false;
		const value = fm[name];
		return value === null || value === 'null' || value === '[[null]]';
	});
}

/**
 * Returns the new project note, or null if creation was cancelled or failed
 * (the user has been told why).
 */
export async function createProject(app: App, settings: PuristSettings, name: string): Promise<TFile | null> {
	const quickAdd = pluginById<QuickAddPlugin>(app, 'quickadd')?.api;
	if (!quickAdd) {
		new Notice('Purist: QuickAdd is needed to create projects. Install and enable it.');
		return null;
	}
	const folder = settings.projectsFolder.replace(/^\/+|\/+$/g, '');
	const expected = normalizePath(`${folder}/${name}.md`);
	const clash = app.vault.getMarkdownFiles().find((f) => f.path.toLowerCase() === expected.toLowerCase());
	if (clash) {
		new Notice(`Purist: "${clash.basename}" already exists in ${folder}.`);
		return null;
	}

	const created: TFile[] = [];
	const listener = app.vault.on('create', (file) => {
		if (file instanceof TFile && file.extension === 'md' && inFolder(file.path, folder)) created.push(file);
	});
	try {
		await quickAdd.executeChoice(settings.newProjectChoice, { value: name });
		for (let i = 0; i < 25 && created.length === 0; i++) await sleep(200);
	} catch (error) {
		const cancelled = String(error).includes('cancelled');
		new Notice(cancelled ? 'Purist: project creation cancelled.' : `Purist: QuickAdd failed. ${String(error)}`);
		return null;
	} finally {
		app.vault.offref(listener);
	}

	const file = created.find((f) => f.path === expected) ?? (created.length === 1 ? created[0] : undefined);
	if (!file) {
		new Notice(
			`Purist: no new note appeared in ${folder}. Check the QuickAdd choice "${settings.newProjectChoice}".`,
		);
		return null;
	}
	await waitForTemplate(app, file);
	if ((await app.vault.read(file)).includes('<%')) {
		new Notice(
			`Purist: "${file.basename}" still contains unfilled template commands. Check that Templater is enabled on this device. Nothing was moved into the note.`,
			15000,
		);
		return null;
	}
	if (await setupWasCancelled(app, file, settings)) {
		new Notice(
			`Purist: setup of "${file.basename}" was not finished. The note was created, but nothing was moved into it.`,
			10000,
		);
		return null;
	}
	return file;
}
