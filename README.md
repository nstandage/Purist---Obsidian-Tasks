# Purist

A full-tab task manager for Obsidian, built on the [Tasks](https://publish.obsidian.md/tasks/) plugin and modeled on OmniFocus. Tasks stay as Markdown checkbox lines. Tasks does the querying, completion and recurrence; Purist does the display, selection and moving.

## Requirements

- Tasks 8.7.0 or newer.
- QuickAdd, only if you want to create projects from Purist. Templater if your project template uses it.

One Tasks setting is stored **per device**, so check it on the Mac and again on the iPhone: **allow JavaScript in queries**. Only perspectives that use `filter by function` and the like need it. Purist's own views don't, and project creation works with Templater's "trigger on new file creation" left off.

## Install

Purist is not in the community plugin list yet. Install it with [BRAT](https://github.com/TfTHacker/obsidian42-brat), which also keeps it updated:

1. Install and enable **BRAT** from Community plugins.
2. Run **BRAT: Add a beta plugin for testing** and enter this repository's GitHub URL.
3. Enable Purist under Community plugins. Run **Open Purist**. On iPhone, add that command to Obsidian's navigation bar.

BRAT checks for new releases when Obsidian starts, or on demand with **BRAT: Check for updates to all beta plugins**.

To install by hand instead, run `npm install && npm run build` and copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/purist/`.

### Releasing

```bash
npm run release            # 0.1.0 → 0.1.1
npm run release -- minor   # 0.1.0 → 0.2.0
```

This tests, builds, bumps the version in `package.json`, `manifest.json` and `versions.json`, then commits, tags and pushes. The tag starts a GitHub Action that attaches `main.js`, `manifest.json` and `styles.css` to a release.

## Using it

The sidebar lists **Inbox**, **Upcoming**, your perspectives, then tags, then projects by area. The tags section lists the tags nested under a parent tag (`#context` by default, set in Settings → Tags), without the parent, so `#context/waiting` appears as **waiting**. Click one to see every open task with that tag. Tasks in excluded folders are left out. **Upcoming** keeps its name and icon but shows a red pill with the number of open tasks (and due projects) that are overdue, and a yellow pill with the number due today. Either pill is left out when its number is zero. An orange dot marks a stalled project (active, not ongoing, no open tasks).

**Project settings.** Every project view has a row under the title for its **status**, **start** and **due** dates and **sequential**. Changing one writes the note's properties (`status`, `start`, `due`, `sequential` by default; the names are settings) and can be undone. Dates are blank unless you set them.

Tasks cannot see notes, so Purist reads project dates itself. A project that is **due** is listed in **Upcoming** (bold, with a folder icon, above that day's tasks) and counts toward its badge. In the sidebar its name turns yellow when it is due today or within the next three days, and red once it is overdue; on-hold projects are never flagged. A project with a future **start** date is dimmed, and its tasks are treated as not yet available, like a task with a future start. Perspectives are Tasks queries, so they cannot include projects.

**Missing headings.** A project note is laid out as actions, then notes, then everything else. When you add or move a task into a note that lacks the Actions heading, Purist creates it at the very top (below the properties), with the Notes heading under it, and leaves the rest of the note after them. Both headings are settings.

Project status decides where a project shows up: `active`, `on-hold` (dimmed) and `ongoing` are listed in the sidebar and offered when you move a task; anything else (`completed`, `dropped`, `someday`…) is not. **`ongoing`** is for a project with no end, such as a channel or a business. It is listed like an active project and counts as active for "Only available", but is never flagged as stalled. Each status value is a setting, and the ongoing one can be left blank to turn it off. The older `ongoing: true` property still works the same way.

| Key | In a list |
|---|---|
| ↑ ↓ | Move selection |
| ⇧↑ ⇧↓, ⌘click, ⇧click | Select several |
| Space | Complete |
| M | Move to a project |
| ⌫ | Cancel (`[-]`, the task stays in the note) |
| ⌘⌫ | Delete the line from its note |
| ↵ or double-click | Edit in the Tasks modal |
| N | Add a task |
| O | Jump to the line in its note |
| ⌘Z | Undo Purist's last action |

| Key | Process Inbox |
|---|---|
| ↵ | Move to the chosen project |
| ⌘↵ | Edit details, then move |
| ⌘⇧P | Turn the task into a project |
| ⌘⇧N | Add the task to a new project (asks for a name, creates it, moves the task in) |
| ⌘→ | Skip |
| ⌘D | Complete |
| ⌘⌫ | Cancel |
| ⌘⇧⌫ | Delete the line from its note |

All keys can be changed in Purist's settings, which flags conflicts. Every action is also in the row's **…** menu (or right-click).

Commands: **Open Purist**, **Process Inbox**, **Move task at cursor**. None has a default hotkey.

### Process Inbox: titles, subtasks and notes

- **The title is a text box.** The project search still has focus first; click the title to fix a typo. The new title is written into the line (dates, priority and the rest are left alone) when you **Move**, **Edit details** or **Add to new project**, and is used as the suggested name for **Turn into project**. Skip, Complete, Cancel and Delete ignore it. Enter in the title returns to the project search.
- **Subtasks and notes under the task are listed beneath it.** They move with it, and are deleted with it. Complete and Cancel only change the task's own line.
- **An open subtask is also a task in its own right,** so if its parent is skipped, completed or cancelled it comes up later as its own inbox item. A plain note on its own line (not under a task) is never shown or touched.

### Behaviour worth knowing

- **Writes are checked.** If a line changed since Purist read it, nothing is written. A move writes the destination first, and is rolled back if the source then fails.
- **Cancelling a recurring task ends it.** No next occurrence is created, the same as Tasks' own "set status to cancelled" command. (Unlike that command, Purist leaves the other fields in their original order.)
- **Delete removes the line for good,** along with any indented subtasks and notes under it. Purist asks first when that is more than one line. ⌘Z undoes it.
- **Undo goes back 20 steps,** newest first. A step is refused, and dropped so the one before it can be undone, if the affected lines changed. Undoing "turn into project" restores the task but leaves the new note in place.
- **A cancelled project template** (a `status` or `area` of `null`) leaves your task untouched. The half-made note stays so you can finish or delete it.
- **Excluded folders** are left out of Inbox, Upcoming and project views. A perspective shows whatever its query matches.
- A project note with no `status` is not listed, but counts as active for "Only available". So does an `ongoing` one.

## Using Purist from a server (optional)

Purist has a UI-free API (`plugin.api`) and, on desktop only, a file-based bridge (`plugin.bridge`) that a separate server can call through the Obsidian command line. The server is a separate project; nothing here changes how Purist works if you never install it.

### Letting a project template take answers

Creating a project from a server can't answer a template's prompts, because nobody is there to click. So the template can ask Purist for its answers first:

1. Turn on **Project template accepts answers from the API** in Purist's settings. It is off by default. While it is off, the API refuses to create projects (`project_creation_not_ready`), so a pop-up can never appear by surprise.
2. Change your project template so it asks `app.plugins.plugins.purist?.api?.takeProjectAnswers(path)` before it prompts. That returns `{ status, area }` once, or `null`. With answers it uses them; with `null` it asks its questions exactly as before. For Templater, at the top of the template:

```
<%*
const answers = app.plugins.plugins.purist?.api?.takeProjectAnswers(tp.file.path(true));
const status = answers ? answers.status : await tp.system.suggester(["active", "on-hold"], ["active", "on-hold"], false, "Status");
const area = answers ? answers.area : await tp.system.suggester(["Work", "Home"], ["Work", "Home"], false, "Area");
-%>
---
status: <% status %>
area: "[[<% area %>]]"
---
```

Use your own lists in place of the examples. The answers are only held while the API is creating that one note, and are cleared afterwards whatever happens. If the template doesn't ask within 30 seconds, creation stops with `project_setup_failed`, the task is left alone, and a note that was already made is named, not deleted.

## Perspectives

A perspective is a Tasks query plus a **Group by** and an **Only available** switch. `hide`, `show`, `short mode` and `group by` lines in the query have no effect.

"Only available" already covers future start dates, blocked tasks, inactive projects and sequential order, so most queries need no JavaScript:

| Name | Query | Group by | Only available |
|---|---|---|---|
| Now | `not done` / `tags do not include #context/waiting` / `tags do not include #context/hold` / `sort by due` | None | on |
| Waiting | `not done` / `tags include #context/waiting` | Project | off |
| Errands | `not done` / `tags include #context/errand` | None | on |
| Due soon | `not done` / `due before in 15 days` / `sort by due` | Due status | off |
| One area | `not done` / `filter by function task.file.property('area') === '[[Your Area]]'` | Project | on |

(Each ` / ` is a new line. Add `path does not include Templates` if your templates hold tasks.)

## Development

| Path | Holds |
|---|---|
| `src/data/` | Selection, grouping and every write. Plain TypeScript, no Obsidian or Svelte |
| `src/obsidian/` | Tasks, vault, QuickAdd, modals, view and settings |
| `src/state/` | What a tab is showing and what is selected |
| `src/ui/` | Svelte 5 layout (desktop columns, phone stack) |

```bash
npm test
```

```bash
npm run build
```

### Testing in Obsidian

**Never develop against a real vault.** These scripts work on a copy in `./test-vault` (git-ignored) with LiveSync left out and Sync off.

```bash
scripts/make-test-vault.sh "/path/to/your/vault"
```

```bash
scripts/test-obsidian.sh
```

The second opens a separate Obsidian with its own profile. On first run: trust the vault, close the Settings window, and allow JavaScript in Tasks queries. Then, in another terminal:

```bash
npm run build && npm run test-vault && node scripts/e2e.mjs
```

`e2e.mjs` drives the real Tasks, QuickAdd and Templater with real key events. It expects a project template that asks for status then area, `## Actions` and `## Ideas & Notes` headings, and the default Purist settings.

To throw the copy away, quit the test Obsidian and delete both folders (they hold a full copy of your notes and are git-ignored):

```bash
rm -rf test-vault .obsidian-test-profile
```

## Spike results (December 2026; Tasks 8.7.0, QuickAdd 2.21.0, Templater 2.27.0)

- `queryTasks` runs `filter by function` with `task.file.property` and `query.allTasks`, **once JavaScript is enabled** and a note path is passed.
- `executeChoice(name, { value })` skips QuickAdd's name prompt; the Templater template still asks for status and area. The call resolves after the template finishes.
- `originalMarkdown` keeps the `\r` of CRLF files; `lineNumber` is 0-based.
- Dismissing the Tasks edit modal with Esc never resolves its promise.

## Not yet verified

- **A real iPhone.** The phone layout was checked only with Obsidian's mobile emulation on the Mac.
- Windows and Linux.

## Before any release

The name "Purist" and the id `purist` were not in the community plugin list on 10 December 2026; check again, and add a license.
