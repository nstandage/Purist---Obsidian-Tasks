<script lang="ts">
	import { isFavorite } from '../data/favorites';
	import type { ViewState } from '../state/viewState.svelte';
	import { icon, type Host } from './dom';
	import TaskRow from './TaskRow.svelte';

	let { view, host, narrow }: { view: ViewState; host: Host; narrow: boolean } = $props();

	let content = $derived(view.content);
	let favorite = $derived(view.currentFavorite);
	let pinned = $derived(favorite ? isFavorite(view.settings.favorites, favorite) : false);
</script>

<main class="purist-content">
	<header class="purist-header">
		{#if narrow}
			<button class="clickable-icon" aria-label="Back" use:icon={'chevron-left'} onclick={() => view.back()}
			></button>
		{:else}
			<button
				class="clickable-icon"
				class:is-active={!view.sidebar.hidden}
				aria-label={view.sidebar.hidden ? 'Show sidebar' : 'Hide sidebar'}
				aria-pressed={!view.sidebar.hidden}
				use:icon={'panel-left'}
				onclick={() => view.setSidebar({ hidden: !view.sidebar.hidden })}
			></button>
		{/if}
		<h2>{content.title}</h2>
		<div class="purist-buttons">
			{#if view.undoLabel}
				<button
					class="clickable-icon"
					aria-label={`Undo ${view.undoLabel}`}
					use:icon={'undo-2'}
					onclick={() => view.perform('undo')}
				></button>
			{/if}
			{#if view.route.type === 'inbox' && view.inboxCount > 0}
				<button class="mod-cta" onclick={() => host.processInbox()}>Process</button>
			{/if}
			{#if view.route.type === 'upcoming'}
				<button
					class="clickable-icon"
					class:is-active={view.settings.showOnStartDay}
					aria-label="Show on start day"
					aria-pressed={view.settings.showOnStartDay}
					use:icon={'plane-takeoff'}
					onclick={() => host.toggleShowOnStartDay()}
				></button>
			{/if}
			{#if favorite}
				{@const target = favorite}
				<button
					class="clickable-icon purist-favorite"
					class:is-active={pinned}
					aria-label={pinned ? 'Remove from favorites' : 'Add to favorites'}
					aria-pressed={pinned}
					use:icon={'star'}
					onclick={() => host.toggleFavorite(target)}
				></button>
			{/if}
			{#if content.project}
				{@const path = content.project.path}
				<button
					class="clickable-icon"
					aria-label="Open note"
					use:icon={'file-text'}
					onclick={() => void view.actions.openNote(path)}
				></button>
			{/if}
			{#if content.perspective}
				{@const id = content.perspective.id}
				<button
					class="clickable-icon"
					aria-label="Edit perspective"
					use:icon={'sliders-horizontal'}
					onclick={() => host.editPerspective(id)}
				></button>
			{/if}
			<button class="clickable-icon" aria-label="Add task" use:icon={'plus'} onclick={() => view.perform('add')}
			></button>
		</div>
	</header>

	<div class="purist-list" role="listbox" aria-multiselectable={!host.isMobile}>
		{#if content.error}
			<pre class="purist-error">{content.error}</pre>
		{:else if view.snapshot.indexing}
			<p class="purist-empty">Tasks is still indexing the vault…</p>
		{:else if content.sections.length === 0}
			<p class="purist-empty">{content.empty}</p>
		{:else}
			{#each content.sections as section (section.key)}
				{#if section.title}<h3>{section.title}</h3>{/if}
				{#each section.rows as row (row.key)}
					<TaskRow {row} {view} {host} />
				{/each}
				{#if section.title && section.rows.length === 0}
					<p class="purist-empty">Nothing.</p>
				{/if}
			{/each}
		{/if}
	</div>
</main>
