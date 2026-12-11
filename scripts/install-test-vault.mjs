// Copies the built plugin into ./test-vault only. Never point this anywhere else.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const vault = join(root, 'test-vault');
if (!existsSync(join(vault, '.obsidian'))) {
	console.error('No ./test-vault. Create one with scripts/make-test-vault.sh <source-vault>.');
	process.exit(1);
}
const target = join(vault, '.obsidian', 'plugins', 'purist');
mkdirSync(target, { recursive: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(join(root, file), join(target, file));
console.log(`Installed into ${target}`);
