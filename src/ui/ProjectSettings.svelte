<script lang="ts">
	import { dueUrgency, statusOptions } from '../data/selectors';
	import type { ProjectField } from '../obsidian/actions';
	import type { Project } from '../data/types';
	import type { ViewState } from '../state/viewState.svelte';
	import { icon } from './dom';

	let { view, project }: { view: ViewState; project: Project } = $props();

	let statuses = $derived(statusOptions(view.snapshot.projects.values(), view.settings, project.status));
	let urgency = $derived(dueUrgency(project.due, view.today));

	/** Writes the change; if it fails the control goes back to what the note says. */
	async function change(field: ProjectField, value: string | boolean | null, revert: () => void) {
		const ok = await view.actions.setProjectField(project, field, value);
		if (!ok) revert();
	}
</script>

<section class="purist-project-settings" aria-label="Project settings">
	<label class="purist-field">
		<span>Status</span>
		<select
			value={project.status}
			onchange={(e) => {
				const input = e.currentTarget;
				void change('status', input.value, () => (input.value = project.status));
			}}
		>
			{#if project.status === ''}<option value="">No status</option>{/if}
			{#each statuses as status (status)}
				<option value={status}>{status}</option>
			{/each}
		</select>
	</label>

	{#each [{ field: 'start', label: 'Starts', value: project.start }, { field: 'due', label: 'Due', value: project.due }] as const as date (date.field)}
		<label class="purist-field" class:is-late={date.field === 'due' && urgency === 'late'} class:is-soon={date.field === 'due' && urgency === 'soon'}>
			<span>{date.label}</span>
			<input
				type="date"
				value={date.value ?? ''}
				onchange={(e) => {
					const input = e.currentTarget;
					void change(date.field, input.value || null, () => (input.value = date.value ?? ''));
				}}
			/>
			{#if date.value}
				<button
					type="button"
					class="clickable-icon"
					aria-label={`Clear ${date.label.toLowerCase()} date`}
					use:icon={'x'}
					onclick={() => void change(date.field, null, () => {})}
				></button>
			{/if}
		</label>
	{/each}

	<label class="purist-field is-check">
		<input
			type="checkbox"
			checked={project.sequential}
			onchange={(e) => {
				const input = e.currentTarget;
				void change('sequential', input.checked, () => (input.checked = project.sequential));
			}}
		/>
		<span>Sequential</span>
	</label>
</section>
