import { builtinModules } from 'node:module';
import esbuild from 'esbuild';
import sveltePlugin from 'esbuild-svelte';

const watch = process.argv.includes('--watch');

const context = await esbuild.context({
	entryPoints: ['src/main.ts'],
	bundle: true,
	outfile: 'main.js',
	format: 'cjs',
	target: 'es2021',
	platform: 'browser',
	conditions: ['svelte', 'browser'],
	external: [
		'obsidian',
		'electron',
		'@codemirror/*',
		'@lezer/*',
		...builtinModules,
	],
	plugins: [
		sveltePlugin({
			// "tree" builds templates with createElement instead of innerHTML.
			compilerOptions: { css: 'external', runes: true, fragments: 'tree' },
		}),
	],
	logLevel: 'info',
	sourcemap: watch ? 'inline' : false,
	treeShaking: true,
	minify: !watch,
});

if (watch) {
	await context.watch();
} else {
	await context.rebuild();
	await context.dispose();
}
