import { Modal, prepareFuzzySearch, Setting, SuggestModal, type App } from 'obsidian';
import type { Project } from '../data/types';

export type ProjectChoice = Project | 'new';

/** Fuzzy matches by name, best first. With no query, every project by name. */
export function searchProjects(projects: Project[], query: string): Project[] {
	if (!query.trim()) return [...projects].sort((a, b) => a.name.localeCompare(b.name));
	const search = prepareFuzzySearch(query);
	return projects
		.map((project) => ({ project, match: search(project.name) }))
		.filter((r) => r.match !== null)
		.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0))
		.map((r) => r.project);
}

class ProjectPicker extends SuggestModal<ProjectChoice> {
	private chosen = false;

	constructor(
		app: App,
		private readonly projects: Project[],
		private readonly canCreate: boolean,
		private readonly onHoldStatus: string,
		private readonly done: (choice: ProjectChoice | null) => void,
	) {
		super(app);
		this.limit = 500;
		this.setPlaceholder('Move to project…');
	}

	getSuggestions(query: string): ProjectChoice[] {
		const found: ProjectChoice[] = searchProjects(this.projects, query);
		if (this.canCreate) found.push('new');
		return found;
	}

	renderSuggestion(choice: ProjectChoice, el: HTMLElement): void {
		if (choice === 'new') {
			el.addClass('purist-suggest-new');
			el.setText('Create new project');
			return;
		}
		el.createSpan({ text: choice.name });
		const detail = [choice.area, this.onHoldStatus !== '' && choice.status === this.onHoldStatus ? 'on hold' : null]
			.filter(Boolean)
			.join(' · ');
		if (detail) el.createSpan({ cls: 'purist-suggest-detail', text: detail });
	}

	override selectSuggestion(choice: ProjectChoice, event: MouseEvent | KeyboardEvent): void {
		this.chosen = true;
		super.selectSuggestion(choice, event);
	}

	onChooseSuggestion(choice: ProjectChoice): void {
		this.done(choice);
	}

	override onClose(): void {
		super.onClose();
		if (!this.chosen) this.done(null);
	}
}

export function pickProject(
	app: App,
	projects: Project[],
	canCreate: boolean,
	onHoldStatus: string,
): Promise<ProjectChoice | null> {
	return new Promise((resolve) => new ProjectPicker(app, projects, canCreate, onHoldStatus, resolve).open());
}

class PromptModal extends Modal {
	private result: string | null = null;

	constructor(
		app: App,
		private readonly options: { title: string; message?: string; value?: string; confirm: string; dismiss?: string },
		private readonly done: (value: string | null) => void,
	) {
		super(app);
	}

	override onOpen(): void {
		const { title, message, value, confirm, dismiss } = this.options;
		this.titleEl.setText(title);
		if (message) this.contentEl.createEl('p', { text: message });
		let input: HTMLInputElement | null = null;
		const accept = () => {
			const text = input ? input.value.trim() : '';
			if (input && !text) return;
			this.result = text;
			this.close();
		};
		if (value !== undefined) {
			input = this.contentEl.createEl('input', { type: 'text', cls: 'purist-prompt-input', value });
			input.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' && !event.isComposing) {
					event.preventDefault();
					accept();
				}
			});
		}
		// A question with no text box is answered with the keyboard: Enter confirms, Esc (the modal's own) dismisses.
		if (!input) {
			this.scope.register([], 'Enter', (event) => {
				if (event.isComposing) return;
				accept();
				return false;
			});
		}
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(dismiss ?? 'Cancel').onClick(() => this.close()))
			.addButton((b) => b.setButtonText(confirm).setCta().onClick(accept));
		window.setTimeout(() => {
			input?.focus();
			input?.select();
		});
	}

	override onClose(): void {
		this.contentEl.empty();
		this.done(this.result);
	}
}

/** Name prompt, prefilled and fully selected. Null if dismissed. */
export function promptForName(app: App, value: string): Promise<string | null> {
	return new Promise((resolve) =>
		new PromptModal(app, { title: 'New project', value, confirm: 'Create' }, resolve).open(),
	);
}

export function confirmAction(
	app: App,
	title: string,
	message: string,
	confirm: string,
	dismiss?: string,
): Promise<boolean> {
	return new Promise((resolve) =>
		new PromptModal(
			app,
			{ title, message, confirm, ...(dismiss ? { dismiss } : {}) },
			(value) => resolve(value !== null),
		).open(),
	);
}
