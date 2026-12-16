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

async function waitForTemplate(app: App, file: TFile, deadline: number): Promise<void> {
	const templater = pluginById<TemplaterPlugin>(app, 'templater-obsidian')?.templater;
	// Prompts may be waiting on the user, so a running template gets plenty of time (unless a deadline says otherwise).
	for (let i = 0; i < 3000 && Date.now() < deadline && templater?.files_with_pending_templates?.has(file.path); i++) await sleep(200);
	for (let i = 0; i < 50 && Date.now() < deadline && (await app.vault.read(file)).includes('<%'); i++) await sleep(200);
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

/** Why creating a project failed. `note` is the half-made note, if there is one. It is never deleted. */
export class ProjectError extends Error {
	constructor(
		readonly kind: 'not_ready' | 'exists' | 'setup_failed',
		message: string,
		readonly note: string | null = null,
		/** How long a Notice should stay up. */
		readonly notice: number | undefined = undefined,
	) {
		super(message);
	}
}

export interface CreateOptions {
	/** Give up after this long (the API path, where nobody can answer a prompt). */
	timeoutMs?: number;
}

/**
 * Creates the project note by running the QuickAdd choice and waiting for its template.
 * Throws a ProjectError instead of showing anything: the UI and the API each report it their own way.
 */
export async function createProjectOrThrow(app: App, settings: PuristSettings, name: string, options: CreateOptions = {}): Promise<TFile> {
	const quickAdd = pluginById<QuickAddPlugin>(app, 'quickadd')?.api;
	if (!quickAdd) throw new ProjectError('not_ready', 'Purist: QuickAdd is needed to create projects. Install and enable it.');
	const folder = settings.projectsFolder.replace(/^\/+|\/+$/g, '');
	const expected = normalizePath(`${folder}/${name}.md`);
	const clash = app.vault.getMarkdownFiles().find((f) => f.path.toLowerCase() === expected.toLowerCase());
	if (clash) throw new ProjectError('exists', `Purist: "${clash.basename}" already exists in ${folder}.`, clash.path);
	const deadline = options.timeoutMs === undefined ? Infinity : Date.now() + options.timeoutMs;
	const timedOut = () => new ProjectError('setup_failed', 'Purist: the project template did not finish in time.', null);

	const created: TFile[] = [];
	const listener = app.vault.on('create', (file) => {
		if (file instanceof TFile && file.extension === 'md' && inFolder(file.path, folder)) created.push(file);
	});
	try {
		const run = quickAdd.executeChoice(settings.newProjectChoice, { value: name });
		if (deadline === Infinity) await run;
		else {
			// executeChoice resolves only after the template finishes, and a template waiting on a prompt never does.
			void run.catch(() => undefined);
			await Promise.race([run, sleep(Math.max(0, deadline - Date.now())).then(() => 'late' as const)]).then((r) => {
				if (r === 'late' && created.length === 0) throw timedOut();
			});
		}
		for (let i = 0; i < 25 && created.length === 0; i++) await sleep(200);
	} catch (error) {
		if (error instanceof ProjectError) throw error;
		const cancelled = String(error).includes('cancelled');
		throw new ProjectError('setup_failed', cancelled ? 'Purist: project creation cancelled.' : `Purist: QuickAdd failed. ${String(error)}`);
	} finally {
		app.vault.offref(listener);
	}

	const file = created.find((f) => f.path === expected) ?? (created.length === 1 ? created[0] : undefined);
	if (!file) {
		throw new ProjectError('setup_failed', `Purist: no new note appeared in ${folder}. Check the QuickAdd choice "${settings.newProjectChoice}".`);
	}
	await waitForTemplate(app, file, deadline);
	if ((await app.vault.read(file)).includes('<%')) {
		throw new ProjectError(
			'setup_failed',
			`Purist: "${file.basename}" still contains unfilled template commands. Check that Templater is enabled on this device. Nothing was moved into the note.`,
			file.path,
			15000,
		);
	}
	if (await setupWasCancelled(app, file, settings)) {
		throw new ProjectError(
			'setup_failed',
			`Purist: setup of "${file.basename}" was not finished. The note was created, but nothing was moved into it.`,
			file.path,
			10000,
		);
	}
	return file;
}

/**
 * Returns the new project note, or null if creation was cancelled or failed
 * (the user has been told why).
 */
export async function createProject(app: App, settings: PuristSettings, name: string): Promise<TFile | null> {
	try {
		return await createProjectOrThrow(app, settings, name);
	} catch (error) {
		if (!(error instanceof ProjectError)) throw error;
		new Notice(error.message, error.notice);
		return null;
	}
}
