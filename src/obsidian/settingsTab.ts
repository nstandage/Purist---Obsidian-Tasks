import { Platform, PluginSettingTab, Setting, type App } from 'obsidian';
import {
	bindingFor,
	DEFAULT_BINDINGS,
	displayBinding,
	keyConflicts,
	LIST_ACTIONS,
	PROCESS_ACTIONS,
	type Action,
} from '../data/keys';
import { cleanPath, cleanTag, type PuristSettings } from '../data/settings';
import type PuristPlugin from '../main';
import { PerspectiveModal } from './perspectiveModal';

type TextKey =
	| 'projectsFolder'
	| 'inboxFile'
	| 'actionsHeading'
	| 'notesHeading'
	| 'activeStatus'
	| 'onHoldStatus'
	| 'ongoingStatus'
	| 'newProjectChoice'
	| 'tagsParent'
	| 'perspectivesFile';

const LABELS: Record<Action, string> = { ...LIST_ACTIONS, ...PROCESS_ACTIONS };

export class PuristSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: PuristPlugin,
	) {
		super(app, plugin);
	}

	private get settings(): PuristSettings {
		return this.plugin.settings;
	}

	private save(): void {
		void this.plugin.saveSettings();
	}

	private text(name: string, desc: string, key: TextKey): void {
		new Setting(this.containerEl)
			.setName(name)
			.setDesc(desc)
			.addText((t) =>
				t.setValue(this.settings[key]).onChange((value) => {
					const isPath = key === 'projectsFolder' || key === 'inboxFile' || key === 'perspectivesFile';
					// A blank heading would create "## " in notes, so keep the last real one.
					if ((key === 'actionsHeading' || key === 'notesHeading') && value.trim() === '') return;
					this.settings[key] = isPath ? cleanPath(value) : key === 'tagsParent' ? cleanTag(value) : value.trim();
					this.save();
				}),
			);
	}

	override display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const heading = (name: string) => new Setting(containerEl).setName(name).setHeading();

		const filter = this.plugin.store.snapshot.config.globalFilter;
		new Setting(containerEl)
			.setName('Task tag')
			.setDesc(
				filter
					? `Read from the Tasks global filter: ${filter}`
					: 'Tasks has no global filter, so every checkbox is a task.',
			);

		heading('Subtasks');
		new Setting(containerEl)
			.setName('Confirm before closing subtasks')
			.setDesc(
				'Completing or cancelling a task also completes or cancels every open task under it. When on, Purist asks first, but only if there are any. Undo brings them all back.',
			)
			.addToggle((t) =>
				t.setValue(this.settings.confirmSubtasks).onChange((value) => {
					this.settings.confirmSubtasks = value;
					this.save();
				}),
			);

		heading('Vault');
		this.text('Projects folder', 'Notes in this folder are projects.', 'projectsFolder');
		this.text('Inbox file', 'New tasks go here unless added inside a project.', 'inboxFile');
		new Setting(containerEl)
			.setName('Excluded folders')
			.setDesc('One per line. Their tasks are left out of Inbox, Upcoming and project views.')
			.addTextArea((t) => {
				t.setValue(this.settings.excludedFolders.join('\n')).onChange((value) => {
					this.settings.excludedFolders = value.split('\n').map(cleanPath).filter(Boolean);
					this.save();
				});
				t.inputEl.rows = 4;
			});

		heading('Project note layout');
		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text: 'A project note is laid out as actions, then notes, then everything else. When a heading is missing, Purist creates it: actions at the very top of the note (below the properties), notes right after them.',
		});
		this.text('Actions heading', 'Where new tasks go in a project, including tasks moved there.', 'actionsHeading');
		this.text('Notes heading', 'Where notes go when a task becomes a project.', 'notesHeading');

		heading('Project properties');
		for (const key of ['status', 'area', 'parent', 'sequential', 'ongoing', 'start', 'due', 'order'] as const) {
			new Setting(containerEl).setName(`${key[0]!.toUpperCase()}${key.slice(1)} property`).addText((t) =>
				t.setValue(this.settings.properties[key]).onChange((value) => {
					this.settings.properties[key] = value.trim();
					this.save();
				}),
			);
		}
		this.text('Active status', 'Status value of an active project.', 'activeStatus');
		this.text('On-hold status', 'Status value of a paused project (shown dimmed).', 'onHoldStatus');
		this.text(
			'Ongoing status',
			'Status value of a project with no end, such as a channel or a business. It is listed like an active project but is never flagged as stalled. Leave blank to turn it off.',
			'ongoingStatus',
		);
		new Setting(containerEl)
			.setName('Someday statuses')
			.setDesc('Comma separated. These projects are not listed, but a connected app can still add or move tasks to them.')
			.addText((t) =>
				t.setValue(this.settings.somedayStatuses.join(', ')).onChange((value) => {
					this.settings.somedayStatuses = value.split(',').map((s) => s.trim()).filter(Boolean);
					this.save();
				}),
			);
		this.text(
			'New project choice',
			'Name of the QuickAdd choice that creates a project. Leave blank to disable project creation.',
			'newProjectChoice',
		);
		new Setting(containerEl)
			.setName('Project template accepts answers from the API')
			.setDesc(
				'Turn on only after your project template asks Purist for its status and area (see the README). While off, the backend server can’t turn a task into a project, so a template pop-up can never appear by surprise.',
			)
			.addToggle((t) =>
				t.setValue(this.settings.projectTemplateAcceptsAnswers).onChange(async (value) => {
					this.settings.projectTemplateAcceptsAnswers = value;
					await this.plugin.saveSettings();
				}),
			);

		heading('Tags');
		this.text(
			'Parent tag',
			'Tags nested under this one (such as #context/waiting) are listed in the sidebar above Projects, without the parent. Leave blank to hide the section.',
			'tagsParent',
		);

		heading('Perspectives');
		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text: 'Queries that use "by function" need JavaScript enabled in the Tasks settings, on each device.',
		});
		this.text(
			'Perspectives note',
			'Your perspectives and favorites are kept in this note, so they sync to your other devices like any note. Use the same one on every device. It is created the next time you change a perspective or favorite. Leave blank to keep them only in Purist’s settings on this device.',
			'perspectivesFile',
		);
		const list = this.settings.perspectives;
		list.forEach((perspective, index) => {
			const move = (by: number) => {
				// Read again: the list may have been replaced by one from another device.
				const next = [...this.settings.perspectives];
				const at = next.findIndex((p) => p.id === perspective.id);
				if (at < 0) return this.display();
				next.splice(at + by, 0, ...next.splice(at, 1));
				this.settings.perspectives = next;
				this.save();
				this.display();
			};
			new Setting(containerEl)
				.setName(perspective.name)
				.addExtraButton((b) =>
					b.setIcon('arrow-up').setTooltip('Move up').setDisabled(index === 0).onClick(() => move(-1)),
				)
				.addExtraButton((b) =>
					b.setIcon('arrow-down').setTooltip('Move down').setDisabled(index === list.length - 1).onClick(() => move(1)),
				)
				.addExtraButton((b) =>
					b
						.setIcon('pencil')
						.setTooltip('Edit')
						.onClick(() =>
							new PerspectiveModal(this.app, this.plugin, perspective.id, () => this.display()).open(),
						),
				);
		});
		new Setting(containerEl).addButton((b) =>
			b.setButtonText('New perspective').onClick(() =>
				new PerspectiveModal(this.app, this.plugin, null, () => this.display()).open(),
			),
		);

		if (!Platform.isPhone) this.hotkeys();
	}

	private hotkeys(): void {
		const { containerEl } = this;
		const apple = Platform.isMacOS || Platform.isIosApp;
		new Setting(containerEl).setName('Keys').setHeading();
		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text: 'Active only while Purist has focus. Click a key, then press the new one. Esc cancels.',
		});
		const conflicts = keyConflicts(this.settings.keys);
		const bind = (action: Action, binding: string) => {
			this.settings.keys = { ...this.settings.keys, [action]: binding };
			this.save();
			this.display();
		};
		for (const [title, actions] of [
			['In lists', LIST_ACTIONS],
			['While processing the inbox', PROCESS_ACTIONS],
		] as const) {
			new Setting(containerEl).setName(title).setHeading();
			for (const action of Object.keys(actions) as Action[]) {
				const clash = conflicts.find((c) => c.includes(action));
				const setting = new Setting(containerEl).setName(LABELS[action]);
				if (clash) {
					const others = clash.filter((a) => a !== action).map((a) => LABELS[a]);
					setting.setDesc(`Also used by: ${others.join(', ')}`);
					setting.descEl.addClass('purist-conflict');
				}
				setting.addButton((b) => {
					b.setButtonText(displayBinding(this.settings.keys[action], apple) || 'Not set');
					b.onClick(() => {
						b.setButtonText('Press a key…');
						const element = b.buttonEl;
						const capture = (event: KeyboardEvent) => {
							event.preventDefault();
							event.stopPropagation();
							const binding = bindingFor(event, apple);
							if (!binding) return;
							element.removeEventListener('keydown', capture);
							if (binding === 'Escape') this.display();
							else bind(action, binding);
						};
						element.addEventListener('keydown', capture);
						element.addEventListener('blur', () => this.display(), { once: true });
						element.focus();
					});
				});
				setting.addExtraButton((b) =>
					b
						.setIcon('rotate-ccw')
						.setTooltip('Restore default')
						.onClick(() => bind(action, DEFAULT_BINDINGS[action])),
				);
			}
		}
	}
}
