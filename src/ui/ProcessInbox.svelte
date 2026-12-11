<script lang="ts">
	import { displayBinding, PROCESS_ACTIONS, type Bindings, type ProcessAction } from '../data/keys';
	import { noteName, relativeDay } from '../data/display';
	import type { ProcessState } from '../state/processState.svelte';
	import TaskText from './TaskText.svelte';

	let {
		state: process,
		keys,
		today,
		isMobile,
		isApple,
		onlink,
		onclose,
	}: {
		state: ProcessState;
		keys: Bindings;
		today: string;
		isMobile: boolean;
		isApple: boolean;
		onlink: (target: string, from: string) => void;
		onclose: () => void;
	} = $props();

	let input: HTMLInputElement | undefined = $state();
	let list: HTMLElement | undefined = $state();
	let task = $derived(process.current);

	// Keep the project search focused as each task appears.
	$effect(() => {
		if (task && !process.busy && !isMobile) input?.focus();
	});
	$effect(() => {
		list?.children[process.highlighted]?.scrollIntoView({ block: 'nearest' });
	});

	const BUTTONS: [ProcessAction, string][] = [
		['processMove', 'Move'],
		['processEditMove', 'Edit details'],
		['processNewProject', 'New project'],
		['processSkip', 'Skip'],
		['processComplete', 'Complete'],
		['processCancel', 'Cancel task'],
	];
</script>

<div class="purist-process">
	{#if !task}
		<p class="purist-empty">Nothing left to process.</p>
		<button class="mod-cta" onclick={onclose}>Done</button>
	{:else}
		<div class="purist-process-count">{process.queue.length} to process · from {noteName(task.path)}</div>
		<div class="purist-process-task">
			<TaskText text={task.text} onlink={(target) => onlink(target, task.path)} />
			<div class="purist-meta">
				{#if task.due}<span>Due {relativeDay(task.due, today)}</span>{/if}
				{#if task.start}<span>Starts {relativeDay(task.start, today)}</span>{/if}
				{#if task.recurrence}<span>{task.recurrence}</span>{/if}
			</div>
		</div>
		<input
			bind:this={input}
			type="text"
			class="purist-process-search"
			placeholder="Search projects…"
			value={process.query}
			oninput={(e) => process.type(e.currentTarget.value)}
		/>
		<div class="purist-process-results" role="listbox" bind:this={list}>
			{#each process.choices as choice, i (choice === 'new' ? 'new' : choice.path)}
				<button
					class="purist-nav"
					class:is-active={i === process.highlighted}
					role="option"
					aria-selected={i === process.highlighted}
					onclick={() => (process.highlighted = i)}
					ondblclick={() => void process.perform('processMove')}
				>
					{#if choice === 'new'}
						<span class="purist-nav-name">Create new project</span>
					{:else}
						<span class="purist-nav-name">{choice.name}</span>
						<span class="purist-count">{choice.area ?? ''}</span>
					{/if}
				</button>
			{/each}
		</div>
		<div class="purist-process-buttons">
			{#each BUTTONS as [action, label] (action)}
				{#if action !== 'processNewProject' || process.choices.at(-1) === 'new'}
					<button
						class:mod-cta={action === 'processMove'}
						disabled={process.busy}
						onclick={() => void process.perform(action)}>{label}</button
					>
				{/if}
			{/each}
		</div>
		{#if !isMobile}
			<div class="purist-hints">
				{#each Object.entries(PROCESS_ACTIONS) as [action, label] (action)}
					<span><kbd>{displayBinding(keys[action as ProcessAction], isApple)}</kbd> {label}</span>
				{/each}
			</div>
		{/if}
	{/if}
</div>
