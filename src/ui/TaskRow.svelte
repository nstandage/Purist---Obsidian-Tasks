<script lang="ts">
	import { relativeDay } from '../data/display';
	import type { Row } from '../state/content';
	import type { ViewState } from '../state/viewState.svelte';
	import { icon, type Host } from './dom';
	import TaskText from './TaskText.svelte';

	let { row, view, host }: { row: Row; view: ViewState; host: Host } = $props();

	let selected = $derived(view.selection.keys.includes(row.key));
	let task = $derived(row.task);
	let element: HTMLElement | undefined = $state();

	$effect(() => {
		if (view.selection.cursor === row.key) element?.scrollIntoView({ block: 'nearest' });
	});

	const PRIORITY = ['highest', 'high', 'medium', '', 'low', 'lowest'];

	function select(event: MouseEvent) {
		const toggle = !host.isMobile && (event.metaKey || event.ctrlKey);
		view.click(row.key, toggle, !host.isMobile && event.shiftKey);
	}

	function menu(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		if (!selected) view.select(row.key);
		host.taskMenu(event);
	}
</script>

<!-- Keyboard handling for rows lives on the view's key scope. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
	bind:this={element}
	class="purist-row"
	class:is-selected={selected}
	class:is-dimmed={row.dimmed}
	style:--purist-depth={row.depth}
	role="option"
	aria-selected={selected}
	tabindex="-1"
	onclick={select}
	ondblclick={() => void view.actions.edit(task)}
	oncontextmenu={menu}
>
	<button
		class="purist-check clickable-icon"
		class:is-in-progress={task.statusType === 'IN_PROGRESS'}
		data-priority={PRIORITY[task.priority] ?? ''}
		aria-label="Complete"
		onclick={(e) => {
			e.stopPropagation();
			void view.actions.complete([task]);
		}}
		ondblclick={(e) => e.stopPropagation()}
	></button>
	<div class="purist-main">
		<div class="purist-text">
			<TaskText text={task.text} onlink={(target) => host.openLink(target, task.path)} />
		</div>
		{#if row.source || task.due || task.start || task.scheduled || task.recurrence || task.blocked}
			<div class="purist-meta">
				{#if task.due}
					<span
						class="purist-date"
						class:is-overdue={task.due < view.today}
						class:is-today={task.due === view.today}
					>
						<span use:icon={'calendar'}></span>{relativeDay(task.due, view.today)}
					</span>
				{/if}
				{#if task.start}
					<span class="purist-date">
						<span use:icon={'plane-takeoff'}></span>{relativeDay(task.start, view.today)}
					</span>
				{/if}
				{#if task.scheduled}
					<span class="purist-date">
						<span use:icon={'hourglass'}></span>{relativeDay(task.scheduled, view.today)}
					</span>
				{/if}
				{#if task.recurrence}
					<span aria-label={task.recurrence}><span use:icon={'repeat'}></span></span>
				{/if}
				{#if task.blocked}
					<span aria-label="Blocked"><span use:icon={'lock'}></span></span>
				{/if}
				{#if row.source}
					<span class="purist-source">{row.source}</span>
				{/if}
			</div>
		{/if}
	</div>
	<button class="purist-more clickable-icon" aria-label="Task actions" use:icon={'more-horizontal'} onclick={menu}
	></button>
</div>
