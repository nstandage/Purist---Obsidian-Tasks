<script lang="ts">
	import type { Route } from '../state/content';
	import type { ViewState } from '../state/viewState.svelte';
	import type { Snippet } from 'svelte';
	import { icon, type Host } from './dom';

	let { view, host }: { view: ViewState; host: Host } = $props();

	function active(route: Route): boolean {
		const current = view.route;
		if (current.type !== route.type) return false;
		if (current.type === 'project') return current.path === (route as typeof current).path;
		if (current.type === 'perspective') return current.id === (route as typeof current).id;
		if (current.type === 'tag') return current.tag.toLowerCase() === (route as typeof current).tag.toLowerCase();
		return true;
	}
</script>

{#snippet item(route: Route, name: string, iconName: string, count: number)}
	<button class="purist-nav" class:is-active={active(route)} onclick={() => view.go(route)}>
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

<nav class="purist-sidebar">
	<div class="purist-sidebar-top">
		{@render item({ type: 'inbox' }, 'Inbox', 'inbox', view.inboxCount)}
		{@render item({ type: 'upcoming' }, 'Upcoming', 'calendar-days', view.dueCount)}

		{@render heading('perspectives', 'Perspectives', addPerspective)}
		{#if !view.collapsed.includes('perspectives')}
			{#each view.settings.perspectives as perspective (perspective.id)}
				{@render item({ type: 'perspective', id: perspective.id }, perspective.name, perspective.icon, 0)}
			{/each}
		{/if}

		{#if view.tags.length}
			{@render heading('tags', 'Tags')}
			{#if !view.collapsed.includes('tags')}
				{#each view.tags as entry (entry.tag.toLowerCase())}
					{@render item({ type: 'tag', tag: entry.tag }, entry.name, 'tag', entry.count)}
				{/each}
			{/if}
		{/if}
	</div>

	<div class="purist-sidebar-projects">
		{@render heading('projects', 'Projects', addProject)}
		<div class="purist-sidebar-list">
			{#if !view.collapsed.includes('projects')}
				{#each view.areas as group (group.area)}
					<div class="purist-area">{group.area ?? 'No area'}</div>
					{#each group.rows as row (row.project.path)}
						<button
							class="purist-nav purist-project"
							class:is-active={active({ type: 'project', path: row.project.path })}
							class:is-on-hold={row.onHold}
							style:--purist-depth={row.depth}
							onclick={() => view.go({ type: 'project', path: row.project.path })}
						>
							<span class="purist-nav-name">{row.project.name}</span>
							{#if row.stalled}
								<span class="purist-stalled" aria-label="Stalled: no next action"></span>
							{/if}
						</button>
					{/each}
				{/each}
			{/if}
		</div>
	</div>
</nav>
