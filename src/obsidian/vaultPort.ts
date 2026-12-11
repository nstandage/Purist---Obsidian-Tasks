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

	async create(path: string, content: string): Promise<void> {
		const parts = normalizePath(path).split('/').slice(0, -1);
		for (let i = 1; i <= parts.length; i++) {
			const folder = parts.slice(0, i).join('/');
			if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		}
		await this.app.vault.create(normalizePath(path), content);
	}
}
