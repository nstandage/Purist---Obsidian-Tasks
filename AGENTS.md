# Working on Purist

Notes for anyone changing this repo, human or AI. The README covers what Purist does and how to use it. This file covers how to work on it safely.

## Commands

| Command | Does |
|---|---|
| `npm test` | Unit tests (vitest). Write operations are tested in `tests/operations.test.ts` |
| `npm run build` | Type check (`tsc`, `svelte-check`), then build `main.js` |
| `npm run dev` | Rebuild on change, unminified with source maps |
| `npm run release` | Publish a new version (see Releasing) |

Run `npm test` and `npm run build` before committing. Both must pass with 0 errors.

## Never touch a real vault

Purist edits the user's notes. During development, only use the throwaway copy in `./test-vault`:

- `scripts/make-test-vault.sh "<vault>"` copies a vault into `./test-vault` with sync plugins removed.
- `scripts/test-obsidian.sh` opens that copy in a separate Obsidian with its own profile (`.obsidian-test-profile/`) and its own `HOME` (`~/.purist-test-home`). The CLI socket lives in `HOME`, so without this it would take over your normal Obsidian's.
- `scripts/test-cli.sh` runs the Obsidian CLI against that instance only. Never call `obsidian-cli` directly.
- `npm run test-vault` installs the build into `./test-vault` only.
- `node scripts/e2e-bridge.mjs` checks every API write and its undo over the file bridge. It needs no server.
- `node scripts/e2e.mjs` runs end-to-end checks and refuses to run unless the open vault is `./test-vault`.

All writes go through `runTransaction` in `src/data/transaction.ts`. It checks each line is unchanged before writing, writes a move's destination before its source, and rolls back on failure. New write operations must use it too.

## Keep out of git

This repo is public. `test-vault/`, `.obsidian-test-profile/`, `node_modules/`, `main.js`, `.env*` and `Purist build brief.md` (the owner's private spec) are git-ignored. Never commit them or anything from the owner's real vault, and never force-add ignored files.

## Releasing

Users install Purist with BRAT, which installs from GitHub releases and checks for updates when Obsidian starts.

1. Commit everything on `main`.
2. Run `npm run release` (patch), `npm run release -- minor` or `npm run release -- major`.

`scripts/release.mjs` refuses to run off `main` or with uncommitted changes. It tests, builds and runs `npm version`, which:

- runs `scripts/version-bump.mjs` to copy the version into `manifest.json` and add it to `versions.json` (version → `minAppVersion`)
- commits and makes a tag

Then it pushes the commit and tag. The tag starts `.github/workflows/release.yml`, which tests, builds, checks the tag equals the version in `manifest.json`, and creates a GitHub release with `main.js`, `manifest.json` and `styles.css` attached.

Rules:

- **Tags are the bare version** (`0.1.1`, not `v0.1.1`). Obsidian and BRAT require this, and `.npmrc` sets `tag-version-prefix=""`.
- **Never edit version numbers by hand.** Let `npm run release` keep the three files in step.
- **If a tag doesn't start the workflow** (this happened when the workflow file and the tag arrived in the same push), push the tag again: `git push origin :refs/tags/X.Y.Z && git push origin X.Y.Z`. Only do this when no release exists for that tag.
- To check a release: the repo's Actions tab, then the Releases page. All three files should be attached.

## Layout

| Path | Holds |
|---|---|
| `src/data/` | Selection, grouping and every write. Plain TypeScript, no Obsidian or Svelte, so it can be unit tested |
| `src/obsidian/` | Tasks API, vault access, QuickAdd, modals, view and settings tab |
| `src/state/` | What a tab is showing and what is selected (Svelte 5 runes) |
| `src/ui/` | Svelte 5 components |
| `scripts/` | Test vault, end-to-end and release scripts |

Settings defaults (`src/data/settings.ts`) match the owner's vault. Nothing vault-specific may be hard-coded anywhere else: folders, headings, property names and commands are settings.
