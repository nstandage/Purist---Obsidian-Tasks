<script lang="ts">
	// Layout only: sidebar beside content when wide, one at a time when narrow.
	import type { ViewState } from '../state/viewState.svelte';
	import Content from './Content.svelte';
	import type { Host } from './dom';
	import Sidebar from './Sidebar.svelte';

	let { view, host }: { view: ViewState; host: Host } = $props();

	let width = $state(0);
	let narrow = $derived(width > 0 && width < 600);
</script>

<div class="purist" class:is-narrow={narrow} class:is-touch={host.isMobile} bind:clientWidth={width}>
	{#if view.snapshot.problem}
		<p class="purist-problem">{view.snapshot.problem}</p>
	{:else}
		{#if !narrow || !view.showingContent}
			<Sidebar {view} {host} />
		{/if}
		{#if !narrow || view.showingContent}
			<Content {view} {host} {narrow} />
		{/if}
	{/if}
</div>
