import { MarkdownView, normalizePath, TFile, type App } from 'obsidian';
import type { VaultPort } from '../data/transaction';

export class ObsidianVault implements VaultPort {
	constructor(private readonly app: App) {}

	private file(path: string): TFile | null {
		const found = this.app.vault.getAbstractFileByPath(path);
		return found instanceof TFile ? found : null;
	}

	/** Saves unsaved editor changes first, so they are neither missed nor overwritten. */
	private async flushEditors(path: string): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === path) await view.save();
		}
	}

	async read(path: string): Promise<string | null> {
		const file = this.file(path);
		if (!file) return null;
		await this.flushEditors(path);
		return this.app.vault.read(file);
	}

	async process(path: string, fn: (content: string) => string): Promise<void> {
		const file = this.file(path);
		if (!file) throw new Error(`"${path}" no longer exists.`);
		await this.app.vault.process(file, fn);
	}

	/**
	 * Renames a note and updates every link to it. Obsidian asks "update links?" unless its own setting says
	 * always, and nobody may be there to answer, so it is told "always" for this one call. The setting is not changed.
	 */
	async renameWithLinks(from: string, to: string): Promise<void> {
		const file = this.file(from);
		if (!file) throw new Error(`"${from}" no longer exists.`);
		await this.flushEditors(from);
		const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
		const own = Object.getOwnPropertyDescriptor(vault, 'getConfig');
		const original = vault.getConfig;
		// Without this it could stop and wait for an answer.
		if (typeof original !== 'function') throw new Error('This version of Obsidian can’t rename notes without asking about links.');
		vault.getConfig = (key) => (key === 'alwaysUpdateLinks' ? true : original.call(vault, key));
		try {
			await this.app.fileManager.renameFile(file, normalizePath(to));
		} finally {
			if (own) Object.defineProperty(vault, 'getConfig', own);
			else delete vault.getConfig;
		}
	}

	/** Moves a note to the trash the person has chosen in Obsidian's settings. */
	async trashNote(path: string): Promise<void> {
		const file = this.file(path);
		if (!file) throw new Error(`"${path}" no longer exists.`);
		await this.app.fileManager.trashFile(file);
	}

	/** The note at this path, whatever its capitals. */
	existing(path: string): string | null {
		const wanted = normalizePath(path).toLowerCase();
		return this.app.vault.getMarkdownFiles().find((f) => f.path.toLowerCase() === wanted)?.path ?? null;
	}

	linkText(path: string, from: string): string {
		const file = this.file(path);
		return file ? this.app.metadataCache.fileToLinktext(file, from, true) : path.replace(/\.md$/, '');
	}

	/** One level of indentation, as Obsidian's editor writes it. */
	indent(): string {
		const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
		const size = Number(vault.getConfig?.('tabSize') ?? 4);
		return vault.getConfig?.('useTab') === false ? ' '.repeat(size > 0 ? size : 4) : '\t';
	}

	async create(path: string, content: string): Promise<void> {
		const parts = normalizePath(path).split('/').slice(0, -1);
		for (let i = 1; i <= parts.length; i++) {
			const folder = parts.slice(0, i).join('/');
			if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		}
		await this.app.vault.create(normalizePath(path), content);
	}
}
