// Reads and writes the perspectives note in the vault.

import type { App } from 'obsidian';
import type { SharedPort } from '../data/sharedLists';
import { runTransaction } from '../data/transaction';
import { ObsidianVault } from './vaultPort';

export function sharedNotePort(app: App): SharedPort {
	const vault = new ObsidianVault(app);
	const { adapter } = app.vault;
	return {
		// Through the adapter: this runs at startup, before Obsidian has listed the vault's files.
		read: async (path) => (await vault.read(path)) ?? ((await adapter.exists(path)) ? adapter.read(path) : null),
		async update(path, change) {
			await runTransaction(vault, [
				{
					path,
					createIfMissing: true,
					plan: (lines) => {
						const text = change(lines.join('\n'));
						return text === null ? [] : [{ start: 0, remove: lines.length, insert: text.split('\n') }];
					},
				},
			]);
		},
	};
}
