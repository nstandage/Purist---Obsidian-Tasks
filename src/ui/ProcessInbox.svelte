<script lang="ts">
	import { displayBinding, PROCESS_ACTIONS, type Bindings, type ProcessAction } from '../data/keys';
	import { noteName, relativeDay } from '../data/display';
	import type { ProcessState } from '../state/processState.svelte';
	import { describeChildren } from '../data/children';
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
	// A refresh makes new task objects for the same task. Keying on text keeps the
	// effect from running again, and from pulling focus out of the title box.
	let taskId = $derived(task ? `${task.key}\n${task.raw}` : '');

	// Keep the project search focused as each task appears.
	$effect(() => {
		if (taskId && !process.busy && !isMobile) input?.focus();
	});
	$effect(() => {
		list?.children[process.highlighted]?.scrollIntoView({ block: 'nearest' });
	});

	const BUTTONS: [ProcessAction, string][] = [
		['processMove', 'Move'],
		['processEditMove', 'Edit details'],
		['processNewProject', 'Turn into project'],
		['processAddToNewProject', 'Add to new project'],
		['processSkip', 'Skip'],
		['processComplete', 'Complete'],
		['processCancel', 'Cancel task'],
		['processDelete', 'Delete'],
	];
</script>

<div class="purist-process">
	{#if !task}
		<p class="purist-empty">Nothing left to process.</p>
		<button class="mod-cta" onclick={onclose}>Done</button>
	{:else}
		<div class="purist-process-count">{process.queue.length} to process · from {noteName(task.path)}</div>
		<div class="purist-process-task">
			<input
				type="text"
				class="purist-process-title"
				aria-label="Task title"
				value={process.title}
				oninput={(e) => process.setTitle(e.currentTarget.value)}
				onkeydown={(e) => {
					// Enter finishes the title; it must not also move the task.
					if (e.key !== 'Enter' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
					e.preventDefault();
					e.stopPropagation();
					input?.focus();
				}}
			/>
			<div class="purist-meta">
				{#if task.due}<span>Due {relativeDay(task.due, today)}</span>{/if}
				{#if task.start}<span>Starts {relativeDay(task.start, today)}</span>{/if}
				{#if task.recurrence}<span>{task.recurrence}</span>{/if}
			</div>
			{#if task.children.length}
				<div class="purist-process-children" title="These move or are deleted along with the task">
					<div class="purist-process-children-title">{describeChildren(task.children)}</div>
					{#each task.children as child (child.line)}
						<div class="purist-process-child" style:--purist-nested-depth={child.depth}>
							<span aria-hidden="true">{child.kind === 'task' ? '☐' : '•'}</span>
							<span>
								<TaskText
									text={child.kind === 'task' ? child.task.text : child.text}
									onlink={(target) => onlink(target, task.path)}
								/>
							</span>
						</div>
					{/each}
				</div>
			{/if}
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
						<span class="purist-nav-name">Turn into new project</span>
					{:else}
						<span class="purist-nav-name">{choice.name}</span>
						<span class="purist-count">{choice.area ?? ''}</span>
					{/if}
				</button>
			{/each}
		</div>
		<div class="purist-process-buttons">
			{#each BUTTONS as [action, label] (action)}
				{#if process.canCreateProjects || (action !== 'processNewProject' && action !== 'processAddToNewProject')}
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
