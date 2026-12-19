<script lang="ts">
	import { childParts, describeChildren } from '../data/children';
	import { refKey } from '../data/pendingTasks';
	import { dueDayState } from '../data/selectors';
	import { relativeDay } from '../data/display';
	import type { Row } from '../state/content';
	import type { ViewState } from '../state/viewState.svelte';
	import { icon, type Host } from './dom';
	import TaskText from './TaskText.svelte';

	let { row, view, host }: { row: Row; view: ViewState; host: Host } = $props();

	let selected = $derived(view.selection.keys.includes(row.key));
	let task = $derived(row.task);
	let nested = $derived(view.nestedItems(row));
	/** What the chip counts: in a project view the subtasks are rows of their own, but closing hides them too. */
	let counted = $derived(view.allNested(row));
	let nestedOpen = $derived(view.nestedOpen(row));
	let due = $derived(dueDayState(task.due, view.today));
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
		{#if row.source || task.due || task.start || task.scheduled || task.recurrence || task.blocked || counted.length}
			<div class="purist-meta">
				{#if counted.length}
					<button
						class="purist-nested-toggle"
						aria-expanded={nestedOpen}
						aria-label={`${nestedOpen ? 'Hide' : 'Show'} ${describeChildren(counted)}`}
						onclick={(e) => {
							e.stopPropagation();
							view.toggleNested(row);
						}}
						ondblclick={(e) => e.stopPropagation()}
					>
						<span use:icon={nestedOpen ? 'chevron-down' : 'chevron-right'}></span>
						{#each childParts(counted) as part (part.kind)}
							<span class={`purist-nested-part is-${part.kind}`}>{part.text}</span>
						{/each}
					</button>
				{/if}
				{#if task.due}
					<span
						class="purist-date"
						class:is-overdue={due === 'overdue'}
						class:is-today={due === 'today'}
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
		{#if nested.length && nestedOpen}
			<div
				class="purist-nested"
				class:has-subtasks={nested.some((c) => c.kind === 'task')}
				class:has-notes={nested.some((c) => c.kind === 'note')}
			>
				{#each nested as child (child.line)}
					<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
					<div
						class="purist-nested-item"
						class:is-note={child.kind === 'note'}
						style:--purist-nested-depth={child.depth}
						onclick={(e) => {
							e.stopPropagation();
							if (child.kind === 'note') void view.actions.openNote(task.path, child.line);
						}}
						ondblclick={(e) => e.stopPropagation()}
					>
						{#if child.kind === 'task'}
							{@const sub = child.task}
							<button
								class="purist-check clickable-icon"
								class:is-in-progress={sub.statusType === 'IN_PROGRESS'}
								data-priority={PRIORITY[sub.priority] ?? ''}
								aria-label="Complete subtask"
								disabled={view.completing.has(refKey(sub))}
								class:is-completing={view.completing.has(refKey(sub))}
								onclick={(e) => {
									e.stopPropagation();
									if (host.isMobile && view.tooSoonAfterCheck()) return;
									void view.actions.complete([sub]);
								}}
							></button>
							<span class="purist-nested-text">
								<TaskText text={sub.text} onlink={(target) => host.openLink(target, sub.path)} />
								{#if sub.due}
									<span
										class="purist-date"
										class:is-overdue={dueDayState(sub.due, view.today) === 'overdue'}
										class:is-today={dueDayState(sub.due, view.today) === 'today'}
									>
										<span use:icon={'calendar'}></span>{relativeDay(sub.due, view.today)}
									</span>
								{/if}
							</span>
						{:else}
							<span class="purist-nested-bullet" aria-hidden="true">•</span>
							<span class="purist-nested-text">
								<TaskText text={child.text} onlink={(target) => host.openLink(target, task.path)} />
							</span>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</div>
	<button class="purist-more clickable-icon" aria-label="Task actions" use:icon={'more-horizontal'} onclick={menu}
	></button>
</div>
