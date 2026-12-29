/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

// Source-level checks for the backend spec's rules that no behaviour test can cover.
// The files are read as text by Vite, so this needs no Node types.

const source = import.meta.glob<string>('../src/**/*.{ts,svelte}', { query: '?raw', import: 'default', eager: true });
const scriptFiles = import.meta.glob<string>('../scripts/*.mjs', { query: '?raw', import: 'default', eager: true });

/** Source files by repo-relative path, such as `src/data/transaction.ts`. */
const sources: Record<string, string> = Object.fromEntries(Object.entries(source).map(([k, v]) => [k.replace('../', ''), v]));
const scripts: Record<string, string> = Object.fromEntries(Object.entries(scriptFiles).map(([k, v]) => [k.replace('../', ''), v]));
const readFileSync = (path: string): string => {
	const text = sources[path] ?? scripts[path];
	if (text === undefined) throw new Error(`No such file: ${path}`);
	return text;
};

describe('rule 6: every vault write goes through runTransaction', () => {
	// The one exception in the spec is the new project note, which QuickAdd and Templater create.
	const direct = /\bvault\.(modify|process|create|createFolder|delete|rename|trash|append|adapter\.write)\(/;
	// The port itself, and the transaction code that is the only caller of its write methods.
	const allowed = new Set(['src/obsidian/vaultPort.ts', 'src/data/transaction.ts']);
	it('only the vault port touches files, and only the transaction code calls the port', () => {
		expect(Object.keys(sources).length).toBeGreaterThan(20);
		for (const [file, text] of Object.entries(sources)) {
			if (allowed.has(file)) continue;
			expect(direct.test(text), `${file} writes to the vault directly`).toBe(false);
		}
	});
	it('renaming and trashing a whole note happens only for the API’s project calls', () => {
		for (const [file, text] of Object.entries(sources)) {
			if (file === 'src/obsidian/vaultPort.ts' || file === 'src/obsidian/api.ts') continue;
			expect(text, file).not.toMatch(/renameWithLinks|trashNote|fileManager\.(renameFile|trashFile)/);
		}
	});
	it('the API writer reaches notes only through the transaction operations', () => {
		const text = readFileSync('src/state/apiWrites.ts');
		expect(text).not.toMatch(/\.process\(|\.create\(|\.modify\(/);
		for (const op of ['completeTasks', 'cancelTasks', 'moveTasks', 'deleteBlocks', 'addTask', 'editTasks', 'reopenTasks', 'moveTasksTo', 'appendToList', 'moveTaskIntoProject']) {
			expect(text).toContain(op);
		}
	});
});

describe('rule 7: development only touches the test vault', () => {
	it('every script that drives Obsidian refuses to run on any other vault', () => {
		const driving = Object.entries(scripts).filter(([name]) => /scripts\/(e2e|compare)[\w-]*\.mjs$/.test(name));
		expect(driving.length).toBeGreaterThanOrEqual(6);
		for (const [file, text] of driving) {
			expect(text, `${file} has no guard`).toMatch(/Refusing to run against/);
			expect(text).toContain("endsWith('/test-vault')");
		}
	});
	it('the crash test only signals the test profile', () => {
		const text = readFileSync('scripts/e2e-crash-obsidian.mjs');
		expect(text).toContain('.obsidian-test-profile');
		expect(text).toMatch(/Another Obsidian is running/);
	});
});

describe('rule 5: the API never waits for input in Obsidian', () => {
	it('API code builds no modal, notice or prompt', () => {
		for (const file of ['src/state/apiWrites.ts', 'src/state/apiPerspectives.ts', 'src/state/apiSnapshot.ts', 'src/obsidian/api.ts', 'src/obsidian/bridge.ts']) {
			expect(readFileSync(file), file).not.toMatch(/new (Notice|Modal)|pickProject|confirmAction|promptForName|createTaskLineModal|editTaskLineModal|suggester/);
		}
	});
	it('project creation is refused unless the setting is on', () => {
		const text = readFileSync('src/obsidian/api.ts');
		expect(text).toContain('projectTemplateAcceptsAnswers');
		expect(text).toContain('project_creation_not_ready');
	});
});
