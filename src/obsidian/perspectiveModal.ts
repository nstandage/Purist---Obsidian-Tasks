import { Modal, Setting, type App } from 'obsidian';
import { removePerspective, savePerspective } from '../data/perspectives';
import { GROUP_BY_OPTIONS } from '../data/settings';
import type { GroupBy, Perspective } from '../data/types';
import type PuristPlugin from '../main';
import { confirmAction } from './modals';

/** Creates or edits a perspective, showing query errors as you type. */
export class PerspectiveModal extends Modal {
	private readonly draft: Perspective;
	private readonly existing: boolean;
	private result: string | null = null;
	private changed = false;

	constructor(
		app: App,
		private readonly plugin: PuristPlugin,
		id: string | null,
		/** Called with the saved id, or null if it was deleted. */
		private readonly done: (id: string | null) => void,
	) {
		super(app);
		const found = plugin.settings.perspectives.find((p) => p.id === id);
		this.existing = !!found;
		this.draft = found
			? { ...found }
			: {
					id: `p-${Date.now().toString(36)}`,
					name: '',
					icon: 'layers',
					query: 'not done',
					groupBy: 'none',
					onlyAvailable: false,
				};
	}

	override onOpen(): void {
		const { contentEl, draft } = this;
		this.modalEl.addClass('purist-perspective-modal');
		this.titleEl.setText(this.existing ? 'Edit perspective' : 'New perspective');

		new Setting(contentEl).setName('Name').addText((t) => t.setValue(draft.name).onChange((v) => (draft.name = v)));
		new Setting(contentEl)
			.setName('Icon')
			.setDesc('A Lucide icon name, such as star, flag or clock.')
			.addText((t) => t.setValue(draft.icon).onChange((v) => (draft.icon = v.trim())));

		new Setting(contentEl)
			.setName('Tasks query')
			.setDesc(
				'Filters, sort and limit apply. "hide", "show", "short mode" and "group by" lines have no effect here: use Group by below.',
			)
			.setClass('purist-query-setting')
			.addTextArea((t) => {
				t.setValue(draft.query).onChange((v) => {
					draft.query = v;
					schedule();
				});
				t.inputEl.rows = 10;
				t.inputEl.spellcheck = false;
			});
		const preview = contentEl.createDiv({ cls: 'purist-query-preview' });
		let timer = 0;
		const check = () => {
			const result = this.plugin.store.runQuery(draft.query);
			preview.toggleClass('is-error', result.error !== null);
			preview.setText(
				result.error ?? `${result.tasks.length} open task${result.tasks.length === 1 ? '' : 's'} match.`,
			);
		};
		const schedule = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(check, 300);
		};
		check();

		new Setting(contentEl).setName('Group by').addDropdown((d) =>
			d
				.addOptions(GROUP_BY_OPTIONS)
				.setValue(draft.groupBy)
				.onChange((v) => (draft.groupBy = v as GroupBy)),
		);
		new Setting(contentEl)
			.setName('Only available')
			.setDesc(
				'Hide future start dates, blocked tasks, projects that are not active, and all but the first open task in sequential projects. Due today and overdue always show.',
			)
			.addToggle((t) => t.setValue(draft.onlyAvailable).onChange((v) => (draft.onlyAvailable = v)));

		const buttons = new Setting(contentEl);
		if (this.existing) {
			buttons.addButton((b) => {
				b.setButtonText('Delete').onClick(async () => {
					if (!(await confirmAction(this.app, 'Delete perspective', `Delete “${draft.name}”?`, 'Delete'))) return;
					const next = removePerspective(this.plugin.settings.perspectives, this.plugin.settings.favorites, draft.id);
					this.plugin.settings.perspectives = next.perspectives;
					this.plugin.settings.favorites = next.favorites;
					await this.plugin.saveSettings();
					this.changed = true;
					this.close();
				});
				b.buttonEl.addClass('mod-warning');
			});
		}
		buttons
			.addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText('Save')
					.setCta()
					.onClick(async () => {
						draft.name = draft.name.trim() || 'Untitled';
						this.plugin.settings.perspectives = savePerspective(this.plugin.settings.perspectives, draft);
						await this.plugin.saveSettings();
						this.result = draft.id;
						this.changed = true;
						this.close();
					}),
			);
	}

	override onClose(): void {
		this.contentEl.empty();
		if (this.changed) this.done(this.result);
	}
}
