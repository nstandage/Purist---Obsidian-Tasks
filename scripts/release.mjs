// Publishes a new version: bumps it, commits, tags and pushes. GitHub Actions
// then builds the release that BRAT installs.
//   npm run release            (patch: 0.1.0 → 0.1.1)
//   npm run release -- minor   (0.1.0 → 0.2.0)
import { execSync } from 'node:child_process';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();

const bump = process.argv[2] ?? 'patch';
if (!['patch', 'minor', 'major'].includes(bump)) {
	console.error('Usage: npm run release [-- patch|minor|major]');
	process.exit(1);
}
if (out('git branch --show-current') !== 'main') {
	console.error('Release from main.');
	process.exit(1);
}
if (out('git status --porcelain')) {
	console.error('Commit or stash your changes first.');
	process.exit(1);
}
run('npm test');
run('npm run build');
run(`npm version ${bump} -m "Release %s"`);
run('git push --follow-tags');
