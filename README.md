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

**Project order.** Projects are listed alphabetically within their area or parent. To choose the order yourself, give a project an `order` property with a number (the name is a setting): numbered projects come first, lowest first, and the rest follow alphabetically.

Tasks cannot see notes, so Purist reads project dates itself. A project that is **due** is listed in **Upcoming** (bold, with a folder icon, above that day's tasks) and counts toward its badge. Its disclosure triangle opens a list of the project's open tasks; in a sequential project all are listed and all but the first are dimmed. In the sidebar its name turns yellow when it is due today or within the next three days, and red once it is overdue; on-hold projects are never flagged. A project with a future **start** date is dimmed, and its tasks are treated as not yet available, like a task with a future start (see Subtasks and inherited dates). Perspectives are Tasks queries, so they cannot include projects.

**Missing headings.** A project note is laid out as actions, then notes, then everything else. When you add or move a task into a note that lacks the Actions heading, Purist creates it at the very top (below the properties), with the Notes heading under it, and leaves the rest of the note after them. Both headings are settings.

Project status decides where a project shows up: `active`, `on-hold` (dimmed) and `ongoing` are listed in the sidebar and offered when you move a task; anything else (`completed`, `dropped`, `someday`…) is not. **`ongoing`** is for a project with no end, such as a channel or a business. It is listed like an active project and counts as active for "Only available", but is never flagged as stalled. Each status value is a setting, and the ongoing one can be left blank to turn it off. The older `ongoing: true` property still works the same way.

### Subtasks and inherited dates

A task is the parent of the open tasks indented under it, at any depth. A project note is the parent of the tasks at the top of it (tasks that only *link* to a project are not its children).

**What a view lists**

- A task a view matches is **not a row of its own** if any open ancestor is also in that view's results. It is listed under that ancestor instead.
- A matched task whose parent is *not* in the results gets its own row, with the parent's name (a breadcrumb) in its details line.
- A parent that is shown **always lists all its open descendants**, whether or not they match the view, and its notes.
- Every task with subtasks or notes has a disclosure triangle, at every depth. They start **closed**, and the tabs remember what you open.

**Completing and cancelling**

- Completing a task completes every open task under it, in one transaction, so one ⌘Z brings all back. Cancelling does the same with cancelled tasks. Tasks under a task that is already done or cancelled are left alone. This applies to the API too, which never asks.
- Purist asks only when there are open subtasks: "Complete “X” and 3 subtasks?" (Enter confirms, Esc cancels). With several tasks selected it asks once, with the total. **Confirm before closing subtasks** in settings turns the question off.
- A **recurring** parent is completed together with what is under it. Its done lines stay where they were, and the next occurrence gets **unchecked copies of every task and note under it** (including subtasks you had already ticked or cancelled, so the checklist comes back whole), with their start, scheduled and due dates moved by the same number of days as the parent's. The copies lose their done and cancelled dates, ids and block links. This follows Tasks' own "new occurrence above/below" setting, and one undo takes it all back. A recurring subtask of a completed parent ends with it (no next occurrence).

**Inherited dates** are worked out, never written to a note:

- A task's *effective due* date is the earlier of its own and its parent's effective due date; its *effective start* is the later of its own and its parent's. A project's own `start` and `due` are the parent's dates for the tasks at the top of its note.
- A date a task gets this way is shown in italics. If a task's own due date is *later* than its parent's, it shows an orange warning marker.
- **Only available**, dimming, and the **Overdue/today** colours use the effective dates.
- **Upcoming** also lists a task on the day it is **scheduled**, so one due later is listed on both days. The plane button (**Show start dates**) adds tasks that have only a start date, on the day they start. A task whose scheduled day has passed moves to **Today** until it is done, unless it is already under Overdue. A start date does not carry forward. Neither counts in the red and yellow pills.
- In **Upcoming** a task is placed by its effective due date. A child due the same day as its parent stays nested under it, and one due earlier appears on its own day (with its parent's name). A due project lists the tasks that inherit its date in its dropdown. Tasks whose only date is a project's that is on hold are left out with it.

**Known limitation:** perspectives are Tasks queries, which see written dates only. A query such as `due before tomorrow` does not match a task that only inherits its due date.

| Key | In a list |
|---|---|
| ↑ ↓ | Move selection |
| ⇧↑ ⇧↓, ⌘click, ⇧click | Select several |
| Space | Complete |
| ⇧X | Skip a repeating task this time: it moves to its next date, counted from the date it has now |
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
- **Subtasks and notes under the task are listed beneath it.** They move with it, and are deleted with it. Complete and Cancel also close the subtasks (asking first if there are any), the same as elsewhere.
- **An open subtask is also a task in its own right,** so if its parent is skipped it comes up later as its own inbox item. (Completing or cancelling the parent closes its subtasks too, so they do not.) A plain note on its own line (not under a task) is never shown or touched.

### Behaviour worth knowing

- **Writes are checked.** If a line changed since Purist read it, nothing is written. A move writes the destination first, and is rolled back if the source then fails.
- **Cancelling a recurring task ends it.** To leave out one time and keep it repeating, use **Skip this time**. No next occurrence is created, the same as Tasks' own "set status to cancelled" command. (Unlike that command, Purist leaves the other fields in their original order.)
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

### API calls

Each request names a `method` and its `params`. Reads: `status`, `snapshot`, `changes.list`, `requests.state`, `lists.headings`, `perspectives.preview` and `ui.open`. Everything else is a write, and is refused while the request says `readOnly`. `status` lists the methods this version has, and both `status` and `snapshot` return the settings an app needs.

A task is named by the `ref` the snapshot gives for it. Writes return a `changeId`, which `changes.undo` takes as `id`. The last 200 changes can be undone until Obsidian restarts.

| Method | Params | Notes |
|---|---|---|
| `tasks.add` | `fields`, `projectPath` or `position`, `notes` | `projectPath` null is the Inbox. `position` is `{ where: "before" \| "after" \| "under", ref }`. `notes` is text, one note per line |
| `tasks.edit` | `ref` or `refs`, `changes`, `notes`, `notesWere` | `notes` replaces the task's plain notes and leaves its subtasks alone. `notesWere` is the text you started from |
| `tasks.move` | `ref` or `refs`, `projectPath` or `position` | |
| `tasks.complete`, `tasks.cancel` | `ref` or `refs` | Returns `closed`, to reopen the tasks with |
| `tasks.skip` | `ref` or `refs` | Moves a repeating task to its next date, counted from the date it has now and not from today, even with “when done”. Nothing is marked done or cancelled. Subtasks are unticked and their dates moved by the same days |
| `tasks.uncomplete`, `tasks.uncancel` | `closed` | Works after nearby lines have changed. An unchanged next occurrence is removed |
| `tasks.delete` | `ref` or `refs`, `includeChildren` | |
| `tasks.toProject` | `ref`, `name`, `status`, `area`, `parent`, `sequential` | |
| `lists.headings`, `lists.append` | `path`, and `text`, `heading` to append | Plain lines at the end of a note or of a heading's section |
| `projects.create` | `name`, `status`, `area`, `parent`, `sequential`, `order`, `place` | Needs a template that takes answers (above). `place` is `{ before }`, `{ after }` or `{ last: true }` |
| `projects.update` | `path`, `changes`, `place` | A change of area includes every sub-project |
| `projects.rename` | `path`, `name` | Updates links without asking |
| `favorites.set` | `favorites` | The whole list, in order. A saved one the snapshot leaves out, because its project or perspective is missing, is kept. No undo |
| `settings.update` | `showOnStartDay` | The switch in Upcoming. No other setting can be changed. No undo |
| `perspectives.create`, `.update`, `.delete` | | No undo |
| `ui.open` | `path`, `line` | Brings Obsidian to the front |

A write to several tasks changes all of them or none, with one `changeId`. Undoing a new project moves its note to the trash, but only if it hasn't been changed since.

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

### Syncing perspectives and favorites

Perspectives and favorites are kept in a note, `6. Lists/Purist Perspectives.md` by default (Settings → Perspectives), so anything that syncs your notes syncs them too. Nothing under `.obsidian` has to sync.

- **The note is created by your first change** to a perspective or favorite. Until then they stay in Purist's settings, where older versions kept them. Make that change on the device whose list is right.
- **Update Purist on every device.** Older versions neither read nor write the note.
- **Keep it where it is,** and set the same path on every device. To stop using a note, clear the setting.
- **Changes on two devices are combined.** If both changed the same perspective, the one Purist is saving wins.
- **If the note is damaged,** Purist says so, leaves it alone and keeps using the copy in its settings. Fix or delete the note; the next change writes a new one.
- Other Purist settings are still per device unless your sync carries `.obsidian`.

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

To throw the copy away, quit the test Obsidian and delete these folders (the first two hold a full copy of your notes and are git-ignored):

```bash
rm -rf test-vault .obsidian-test-profile ~/.purist-test-home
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
