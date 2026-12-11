<script lang="ts">
	import { segments } from '../data/display';

	let { text, onlink }: { text: string; onlink: (target: string) => void } = $props();
</script>

{#each segments(text) as part, i (i)}{#if part.kind === 'link'}<a
			class="internal-link"
			href={part.target}
			onclick={(e) => {
				e.preventDefault();
				e.stopPropagation();
				onlink(part.target);
			}}>{part.value}</a
		>{:else if part.kind === 'url'}<a
			class="external-link"
			href={part.target}
			target="_blank"
			rel="noopener"
			onclick={(e) => e.stopPropagation()}>{part.value}</a
		>{:else if part.kind === 'tag'}<span class="purist-tag">{part.value}</span
		>{:else}{part.value}{/if}{/each}
