<script lang="ts">
	import { favoriteKey } from '../data/favorites';
	import type { Favorite } from '../data/types';
	import type { Route } from '../state/content';
	import type { ViewState } from '../state/viewState.svelte';
	import type { Snippet } from 'svelte';
	import { icon, type Host } from './dom';

	let { view, host, narrow }: { view: ViewState; host: Host; narrow: boolean } = $props();

	const DEFAULT_WIDTH = 260;
	const MIN_WIDTH = 180;

	let frame: HTMLElement | undefined = $state();
	let dragging = $state(false);

	const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

	/** Drag the right edge to resize. Double-click it to go back to the default width. */
	function resize(event: PointerEvent) {
		if (event.button !== 0 || !frame) return;
		event.preventDefault();
		const handle = event.currentTarget as HTMLElement;
		handle.setPointerCapture(event.pointerId);
		dragging = true;
		const startX = event.clientX;
		const start = frame.offsetWidth;
		const max = (frame.parentElement?.clientWidth ?? 800) - 240;
		const move = (e: PointerEvent) =>
			view.setSidebar({ width: Math.round(clamp(start + e.clientX - startX, MIN_WIDTH, max)) }, false);
		const end = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', end);
			handle.removeEventListener('pointercancel', end);
			dragging = false;
			view.saveLayout();
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', end);
		handle.addEventListener('pointercancel', end);
	}

	function active(route: Route): boolean {
		const current = view.route;
		if (current.type !== route.type) return false;
		if (current.type === 'project') return current.path === (route as typeof current).path;
		if (current.type === 'perspective') return current.id === (route as typeof current).id;
		if (current.type === 'tag') return current.tag.toLowerCase() === (route as typeof current).tag.toLowerCase();
		return true;
	}
</script>

{#snippet item(route: Route, name: string, iconName: string, count: number, favorite?: Favorite)}
	<button
		class="purist-nav"
		class:is-active={active(route)}
		onclick={() => view.go(route)}
		oncontextmenu={favorite ? (event) => host.favoriteMenu(event, favorite) : undefined}
	>
		<span class="purist-nav-icon" use:icon={iconName}></span>
		<span class="purist-nav-name">{name}</span>
		{#if count > 0}<span class="purist-count">{count}</span>{/if}
	</button>
{/snippet}

{#snippet heading(id: string, title: string, actions?: Snippet)}
	{@const open = !view.collapsed.includes(id)}
	<div class="purist-heading">
		<button
			class="purist-heading-toggle"
			aria-expanded={open}
			aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`}
			onclick={() => view.toggleSection(id)}
		>
			<span class="purist-chevron" use:icon={open ? 'chevron-down' : 'chevron-right'}></span>
			<span>{title}</span>
		</button>
		{@render actions?.()}
	</div>
{/snippet}

{#snippet addPerspective()}
	<button class="clickable-icon" aria-label="New perspective" use:icon={'plus'} onclick={() => host.editPerspective(null)}
	></button>
{/snippet}

{#snippet addProject()}
	{#if view.settings.newProjectChoice.trim()}
		<button class="clickable-icon" aria-label="New project" use:icon={'plus'} onclick={() => host.newProject()}
		></button>
	{/if}
{/snippet}

<div
	class="purist-sidebar-frame"
	class:is-dragging={dragging}
	bind:this={frame}
	style:--purist-sidebar-width={`${view.sidebar.width ?? DEFAULT_WIDTH}px`}
>
	<nav class="purist-sidebar">
		{@render item({ type: 'inbox' }, 'Inbox', 'inbox', view.inboxCount)}
		<button class="purist-nav" class:is-active={active({ type: 'upcoming' })} onclick={() => view.go({ type: 'upcoming' })}>
			<span class="purist-nav-icon" use:icon={'calendar-days'}></span>
			<span class="purist-nav-name">Upcoming</span>
			{#if view.due.overdue > 0}
				<span class="purist-pill is-overdue" aria-label={`${view.due.overdue} overdue`} title="Overdue">
					{view.due.overdue}
				</span>
			{/if}
			{#if view.due.today > 0}
				<span class="purist-pill is-today" aria-label={`${view.due.today} due today`} title="Due today">
					{view.due.today}
				</span>
			{/if}
		</button>

		{#if view.favorites.length}
			{@render heading('favorites', 'Favorites')}
			{#if !view.collapsed.includes('favorites')}
				{#each view.favorites as entry (favoriteKey(entry.favorite))}
					{@render item(entry.favorite, entry.name, entry.icon, entry.count, entry.favorite)}
				{/each}
			{/if}
		{/if}

		{@render heading('perspectives', 'Perspectives', addPerspective)}
		{#if !view.collapsed.includes('perspectives')}
			{#each view.settings.perspectives as perspective (perspective.id)}
				{@render item({ type: 'perspective', id: perspective.id }, perspective.name, perspective.icon, 0, {
					type: 'perspective',
					id: perspective.id,
				})}
			{/each}
		{/if}

		{#if view.tags.length}
			{@render heading('tags', 'Tags')}
			{#if !view.collapsed.includes('tags')}
				{#each view.tags as entry (entry.tag.toLowerCase())}
					{@render item({ type: 'tag', tag: entry.tag }, entry.name, 'tag', entry.count, {
						type: 'tag',
						tag: entry.tag,
					})}
				{/each}
			{/if}
		{/if}

		{@render heading('projects', 'Projects', addProject)}
		{#if !view.collapsed.includes('projects')}
			{#each view.areas as group (group.area)}
				<div class="purist-area">{group.area ?? 'No area'}</div>
				{#each group.rows as row (row.project.path)}
					<button
						class="purist-nav purist-project"
						class:is-active={active({ type: 'project', path: row.project.path })}
						class:is-on-hold={row.onHold}
						class:is-not-started={row.notStarted}
						class:is-late={row.urgency === 'late'}
						class:is-soon={row.urgency === 'soon'}
						title={row.project.due ? `Due ${row.project.due}` : undefined}
						style:--purist-depth={row.depth}
						onclick={() => view.go({ type: 'project', path: row.project.path })}
						oncontextmenu={(event) => host.favoriteMenu(event, { type: 'project', path: row.project.path })}
					>
						<span class="purist-nav-name">{row.project.name}</span>
						{#if row.stalled}
							<span class="purist-stalled" aria-label="Stalled: no next action"></span>
						{/if}
					</button>
				{/each}
			{/each}
		{/if}
	</nav>

	{#if !narrow}
		<div
			class="purist-resize"
			class:is-dragging={dragging}
			role="separator"
			aria-orientation="vertical"
			aria-label="Resize sidebar"
			onpointerdown={resize}
			ondblclick={() => view.setSidebar({ width: null })}
		></div>
	{/if}
</div>
