import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Source-level checks for the backend spec's rules that no behaviour test can cover.

function files(dir: string, ext: RegExp): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? files(join(dir, e.name), ext) : ext.test(e.name) ? [join(dir, e.name)] : [],
	);
}

describe('rule 6: every vault write goes through runTransaction', () => {
	// The one exception in the spec is the new project note, which QuickAdd and Templater create.
	const direct = /\bvault\.(modify|process|create|createFolder|delete|rename|trash|append|adapter\.write)\(/;
	// The port itself, and the transaction code that is the only caller of its write methods.
	const allowed = new Set(['src/obsidian/vaultPort.ts', 'src/data/transaction.ts']);
	it('only the vault port touches files, and only the transaction code calls the port', () => {
		for (const file of files('src', /\.(ts|svelte)$/)) {
			if (allowed.has(file)) continue;
			const text = readFileSync(file, 'utf8');
			expect(direct.test(text), `${file} writes to the vault directly`).toBe(false);
		}
	});
	it('the API writer reaches notes only through the transaction operations', () => {
		const text = readFileSync('src/state/apiWrites.ts', 'utf8');
		expect(text).not.toMatch(/\.process\(|\.create\(|\.modify\(/);
		for (const op of ['completeTasks', 'cancelTasks', 'moveTasks', 'deleteBlocks', 'addTask', 'replaceTask', 'moveTaskIntoProject']) {
			expect(text).toContain(op);
		}
	});
});

describe('rule 7: development only touches the test vault', () => {
	it('every script that drives Obsidian refuses to run on any other vault', () => {
		const scripts = files('scripts', /^(e2e|compare)[\w-]*\.mjs$/);
		expect(scripts.length).toBeGreaterThanOrEqual(6);
		for (const file of scripts) {
			expect(readFileSync(file, 'utf8'), `${file} has no guard`).toMatch(/Refusing to run against/);
			expect(readFileSync(file, 'utf8')).toContain("endsWith('/test-vault')");
		}
	});
	it('the crash test only signals the test profile', () => {
		const text = readFileSync('scripts/e2e-crash-obsidian.mjs', 'utf8');
		expect(text).toContain('.obsidian-test-profile');
		expect(text).toMatch(/Another Obsidian is running/);
	});
});

describe('rule 5: the API never waits for input in Obsidian', () => {
	it('API code builds no modal, notice or prompt', () => {
		for (const file of ['src/state/apiWrites.ts', 'src/state/apiPerspectives.ts', 'src/state/apiSnapshot.ts', 'src/obsidian/api.ts', 'src/obsidian/bridge.ts']) {
			expect(readFileSync(file, 'utf8'), file).not.toMatch(/new (Notice|Modal)|pickProject|confirmAction|promptForName|createTaskLineModal|editTaskLineModal|suggester/);
		}
	});
	it('project creation is refused unless the setting is on', () => {
		const text = readFileSync('src/obsidian/api.ts', 'utf8');
		expect(text).toContain('projectTemplateAcceptsAnswers');
		expect(text).toContain('project_creation_not_ready');
	});
});
