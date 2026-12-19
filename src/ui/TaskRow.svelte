<script lang="ts">
	import { countParts } from '../data/children';
	import { dueDayState } from '../data/selectors';
	import { relativeDay } from '../data/display';
	import type { Row } from '../state/content';
	import type { ViewState } from '../state/viewState.svelte';
	import { icon, type Host } from './dom';
	import TaskText from './TaskText.svelte';

	let { row, view, host }: { row: Row; view: ViewState; host: Host } = $props();

	let selected = $derived(view.selection.keys.includes(row.key));
	let task = $derived(row.task);
	let parts = $derived(countParts(row.subtasks, row.notes.length));
	let hasNested = $derived(parts.length > 0);
	let nestedOpen = $derived(row.nestedOpen);
	/** The date it is actually due by, which may come from what it sits under. */
	let due = $derived(dueDayState(task.effectiveDue, view.today));
	let inheritedDue = $derived(task.effectiveDue !== null && task.effectiveDue !== task.due);
	let inheritedStart = $derived(task.effectiveStart !== null && task.effectiveStart !== task.start);
	/** Tapped, and on its way out: shown done at once so there is no doubt the tap registered. */
	let completing = $derived(view.completing.has(task.key));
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
	class:is-completing={completing}
	class:is-overdue={due === 'overdue'}
	class:is-today={due === 'today'}
	style:--purist-depth={row.depth}
	role="option"
	aria-selected={selected}
	tabindex="-1"
	onclick={select}
	ondblclick={() => {
		if (!completing) void view.actions.edit(task);
	}}
	oncontextmenu={menu}
>
	<button
		class="purist-check clickable-icon"
		class:is-in-progress={task.statusType === 'IN_PROGRESS'}
		data-priority={PRIORITY[task.priority] ?? ''}
		aria-label="Complete"
		disabled={completing}
		onclick={(e) => {
			e.stopPropagation();
			if (host.isMobile && view.tooSoonAfterCheck()) return;
			void view.actions.complete([task]);
		}}
		ondblclick={(e) => e.stopPropagation()}
	></button>
	<div class="purist-main">
		<div class="purist-text">
			<TaskText text={task.text} onlink={(target) => host.openLink(target, task.path)} />
		</div>
		{#if row.crumb || row.source || task.due || task.start || task.scheduled || task.recurrence || task.blocked || hasNested || inheritedDue || inheritedStart}
			<div class="purist-meta">
				{#if hasNested}
					<button
						class="purist-nested-toggle"
						aria-expanded={nestedOpen}
						aria-label={`${nestedOpen ? 'Hide' : 'Show'} ${parts.map((p) => p.text).join(' and ')}`}
						onclick={(e) => {
							e.stopPropagation();
							view.toggleNested(row);
						}}
						ondblclick={(e) => e.stopPropagation()}
					>
						<span use:icon={nestedOpen ? 'chevron-down' : 'chevron-right'}></span>
						{#each parts as part (part.kind)}
							<span class={`purist-nested-part is-${part.kind}`}>{part.text}</span>
						{/each}
					</button>
				{/if}
				{#if task.due}
					<span
						class="purist-date"
						class:is-overdue={dueDayState(task.due, view.today) === 'overdue'}
						class:is-today={dueDayState(task.due, view.today) === 'today'}
						class:is-warning={task.dueConflict}
						aria-label={task.dueConflict && task.effectiveDue
							? `Due after what it is part of, which is due ${relativeDay(task.effectiveDue, view.today)}`
							: undefined}
					>
						<span use:icon={task.dueConflict ? 'triangle-alert' : 'calendar'}></span>{relativeDay(task.due, view.today)}
					</span>
				{/if}
				{#if inheritedDue && task.effectiveDue}
					<span
						class="purist-date is-inherited"
						class:is-overdue={due === 'overdue'}
						class:is-today={due === 'today'}
						aria-label="Due date from what it is part of"
					>
						<span use:icon={'calendar-arrow-down'}></span>{relativeDay(task.effectiveDue, view.today)}
					</span>
				{/if}
				{#if task.start}
					<span class="purist-date">
						<span use:icon={'plane-takeoff'}></span>{relativeDay(task.start, view.today)}
					</span>
				{/if}
				{#if inheritedStart && task.effectiveStart}
					<span class="purist-date is-inherited" aria-label="Start date from what it is part of">
						<span use:icon={'plane-takeoff'}></span>{relativeDay(task.effectiveStart, view.today)}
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
				{#if row.crumb}
					<span class="purist-crumb" aria-label={`Under ${row.crumb}`}>
						<span use:icon={'corner-left-up'}></span>{row.crumb}
					</span>
				{/if}
				{#if row.source}
					<span class="purist-source">{row.source}</span>
				{/if}
			</div>
		{/if}
		{#if row.notes.length && nestedOpen}
			<div class="purist-nested has-notes">
				{#each row.notes as child (child.line)}
					{#if child.kind === 'note'}
						<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
						<div
							class="purist-nested-item is-note"
							style:--purist-nested-depth={child.depth}
							onclick={(e) => {
								e.stopPropagation();
								void view.actions.openNote(task.path, child.line);
							}}
							ondblclick={(e) => e.stopPropagation()}
						>
							<span class="purist-nested-bullet" aria-hidden="true">•</span>
							<span class="purist-nested-text">
								<TaskText text={child.text} onlink={(target) => host.openLink(target, task.path)} />
							</span>
						</div>
					{/if}
				{/each}
			</div>
		{/if}
	</div>
	<button class="purist-more clickable-icon" aria-label="Task actions" use:icon={'more-horizontal'} onclick={menu}
	></button>
</div>
