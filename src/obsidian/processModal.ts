import { Modal, Platform, type App } from 'obsidian';
import { mount, unmount } from 'svelte';
import { matchAction, PROCESS_ACTIONS } from '../data/keys';
import type { PuristSettings } from '../data/settings';
import { ProcessState } from '../state/processState.svelte';
import ProcessInbox from '../ui/ProcessInbox.svelte';
import type { Actions } from './actions';
import { searchProjects } from './modals';
import type { TaskStore } from './store';

export class ProcessInboxModal extends Modal {
	private component: Record<string, unknown> | null = null;
	private state: ProcessState | null = null;

	constructor(
		app: App,
		private readonly store: TaskStore,
		private readonly actions: Actions,
		private readonly settings: () => PuristSettings,
	) {
		super(app);
		this.scope.register(null, null, (event) => this.onKey(event));
	}

	private onKey(event: KeyboardEvent): false | void {
		const state = this.state;
		if (!state || event.isComposing) return;
		const action = matchAction(event, this.settings().keys, PROCESS_ACTIONS, Platform.isMacOS || Platform.isIosApp);
		if (action) {
			void state.perform(action);
			return false;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			state.highlight(event.key === 'ArrowDown' ? 1 : -1);
			return false;
		}
	}

	override onOpen(): void {
		this.modalEl.addClass('purist-process-modal');
		this.titleEl.setText('Process Inbox');
		this.state = new ProcessState(this.store, this.actions, this.settings, searchProjects);
		const now = new Date();
		const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
		this.component = mount(ProcessInbox, {
			target: this.contentEl,
			props: {
				state: this.state,
				keys: this.settings().keys,
				today,
				isMobile: Platform.isMobile,
				isApple: Platform.isMacOS || Platform.isIosApp,
				onlink: (target: string, from: string) => {
					this.close();
					void this.app.workspace.openLinkText(target, from, true);
				},
				onclose: () => this.close(),
			},
		});
	}

	override onClose(): void {
		if (this.component) void unmount(this.component);
		this.component = null;
		this.state?.dispose();
		this.state = null;
		this.contentEl.empty();
	}
}
