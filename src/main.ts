import { MarkdownView, Notice, Platform, Plugin, type Editor, type TFile } from 'obsidian';
import { renameFavoriteProject } from './data/favorites';
import { loadSettings, type PuristSettings } from './data/settings';
import { isTaskLine, removeGlobalFilter } from './data/taskLine';
import { parseCheckbox } from './data/lines';
import { Actions } from './obsidian/actions';
import { WriteQueue } from './data/writeQueue';
import { PuristApi } from './obsidian/api';
import { Bridge } from './obsidian/bridge';
import { ProcessInboxModal } from './obsidian/processModal';
import { PuristSettingTab } from './obsidian/settingsTab';
import { TaskStore } from './obsidian/store';
import { tasksStatus } from './obsidian/tasksPlugin';
import { PuristView, VIEW_TYPE } from './obsidian/view';

export default class PuristPlugin extends Plugin {
	declare settings: PuristSettings;
	store!: TaskStore;
	actions!: Actions;
	/** The UI-free API. Useful without the server. */
	api!: PuristApi;
	/** The file exchange with the Go server. Desktop only; undefined on iPhone and iPad. */
	bridge?: Bridge;

	override async onload(): Promise<void> {
		this.settings = loadSettings(await this.loadData());
		this.store = new TaskStore(this.app, () => this.settings);
		const queue = new WriteQueue();
		this.actions = new Actions(this.app, this.store, () => this.settings, queue);
		this.api = new PuristApi(this.app, this.store, () => this.settings, this.manifest.version, queue, () => this.saveSettings(), (path, line) => this.actions.openNote(path, line));
		if (Platform.isDesktopApp) this.bridge = new Bridge(this.app, () => this.api);
		this.actions.reveal = () => {
			const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
			if (leaf) void this.app.workspace.revealLeaf(leaf);
		};

		this.registerView(VIEW_TYPE, (leaf) => new PuristView(leaf, this));
		this.addRibbonIcon('circle-check-big', 'Open Purist', () => void this.openPurist());
		this.addSettingTab(new PuristSettingTab(this.app, this));

		this.addCommand({ id: 'open', name: 'Open Purist', icon: 'circle-check-big', callback: () => void this.openPurist() });
		this.addCommand({ id: 'process-inbox', name: 'Process Inbox', icon: 'inbox', callback: () => this.processInbox() });
		this.addCommand({
			id: 'move-task-at-cursor',
			name: 'Move task at cursor',
			icon: 'folder-input',
			editorCheckCallback: (checking, editor, ctx) => {
				const file = ctx.file;
				if (!file || !isTaskLine(editor.getLine(editor.getCursor().line), this.store.snapshot.config)) return false;
				if (!checking) void this.moveAtCursor(editor, file);
				return true;
			},
		});

		// A favorite project follows its note when the note (or its folder) is renamed or moved.
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				const favorites = renameFavoriteProject(this.settings.favorites, oldPath, file.path);
				if (favorites.every((f, i) => f === this.settings.favorites[i])) return;
				this.settings.favorites = favorites;
				void this.saveSettings();
			}),
		);

		// Tasks may load after Purist.
		this.app.workspace.onLayoutReady(() => this.store.start(this));
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.store.refresh();
	}

	/** Settings arriving from another device (sync). */
	override async onExternalSettingsChange(): Promise<void> {
		this.settings = loadSettings(await this.loadData());
		this.store.refresh();
	}

	async openPurist(): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getLeaf('tab');
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
		workspace.setActiveLeaf(leaf, { focus: true });
	}

	processInbox(): void {
		const status = tasksStatus(this.app);
		if (!status.ok) {
			new Notice(status.problem);
			return;
		}
		void this.store.reload().then(() => {
			new ProcessInboxModal(this.app, this.store, this.actions, () => this.settings).open();
		});
	}

	private async moveAtCursor(editor: Editor, file: TFile): Promise<void> {
		const line = editor.getCursor().line;
		const raw = editor.getLine(line);
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (view?.file === file) await view.save();
		await this.store.reload();
		const known = this.store.snapshot.tasks.find((t) => t.path === file.path && t.line === line && t.raw === raw);
		// A done or cancelled line is not in the snapshot but can still be moved.
		const text = removeGlobalFilter(parseCheckbox(raw)?.rest ?? '', this.store.snapshot.config.globalFilter);
		await this.actions.move([known ?? { path: file.path, line, raw, text }]);
	}
}
