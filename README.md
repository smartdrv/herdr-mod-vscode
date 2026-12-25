# VS Code layout for Herdr

**English** · [Русский](README.ru.md)

A layout and mod for the [Herdr](https://herdr.dev) desktop app that puts a VS Code–style workspace around your coding agents: files, search, Git and GitHub Actions on the left, the agent's terminal and a code editor in the middle, spaces and agents on the right, a status bar at the bottom.

It only borrows the look and the habits of VS Code: it doesn't change VS Code and doesn't need it.

![Herdr with the VS Code layout: source control and the commit graph, an agent's terminal, the editor and the agents list](preview.png)

## Highlights

- **Terminal and editor side by side.** Watch the agent work and read or edit the same files next to it. If the agent changes a file you have unsaved edits in, saving never overwrites its work silently.
- **Remarks to the agent.** Select lines in a file or a diff, write a remark, and `path:lines` with your text lands in the agent's input, not sent yet, so you can collect several.
- **Source Control with a commit graph.** Stage, commit, amend, sync, branches, stashes, tags, diffs, and incoming and outgoing changes.
- **GitHub Actions.** The repository's builds and other runs, live, down to the log of a failed step.
- **What the agent is doing right now.** The status bar says whether the active terminal is writing code, running tests, building, reviewing or committing, and for how long.
- **Who needs you.** A counter of waiting agents and a key that jumps to the next one, in any space.
- **One search field.** A name finds files, `>` runs commands, `@` finds agents and tabs.

> **Language:** English by default, Russian included. Switch in **Settings > Look > VSCode options > Language**; it applies at once.

## Requirements

- The Herdr desktop app. Built and tested on version 0.1.21.
- `git`.
- [ripgrep](https://github.com/BurntSushi/ripgrep) is optional: without it, search uses `git grep`.
- [GitHub CLI](https://cli.github.com) (`gh`), signed in with `gh auth login`, is optional: only the GitHub Actions view needs it.

| System | State |
|---|---|
| Linux | Developed and used here |
| macOS | Should work the same way, not tested |
| Windows, with or without WSL | Supported in the code, not yet run on a real Windows machine |

## Install

**Linux and macOS**

```sh
git clone https://github.com/smartdrv/herdr-mod-vscode.git
cd herdr-mod-vscode
./install.sh
```

**Windows:** download the repository and double-click `install.cmd`, or run in PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

Then switch to the layout with **Ctrl+Shift+L** or:

```sh
herdr-app do layout.switch --name vscode
```

Your own layout stays where it was, and the same Ctrl+Shift+L brings it back. The installer copies `layouts/vscode.json` and `mods/vscode/` to `~/.config/herdr-app` and keeps a previous version in `~/.local/share/herdr-vscode-backups/` (on Windows, `%LOCALAPPDATA%\herdr-vscode-backups\`). You can also copy these two by hand.

To update, run `git pull` and the installer again. Save the files open in Herdr's editor first.

### Keys

Keys that must work while a terminal has the focus live in Herdr's `~/.config/herdr-app/keys.json`, which the installer doesn't touch. Add this section yourself:

```json
"layout:vscode": {
  "ctrl-`": "vscode.terminal",
  "ctrl-@": "vscode.terminal",
  "ctrl-shift-s": "vscode.beside",
  "ctrl-shift-a": "vscode.attention",
  "ctrl-shift-m": "vscode.remark"
}
```

`ctrl-@` is the same key as `` Ctrl+` `` on a Russian keyboard layout. Once you edit `keys.json`, Herdr no longer updates that file by itself.

| Key | Action |
|---|---|
| `` Ctrl+` `` | Show or hide the editor |
| Ctrl+Shift+S | Terminal and editor side by side |
| Ctrl+Shift+A | Go to the next agent that waits for you |
| Ctrl+Shift+M | Write a remark to the agent |
| Ctrl+Shift+P | Command palette: the `VSCode:` and `Git:` entries |
| Ctrl+S, Ctrl+W | Save, close the editor tab |
| Alt+Z | Wrap lines |
| Ctrl+Shift+V | Preview Markdown and SVG |
| Ctrl+Enter | Commit, from the message field |
| Ctrl+click on `file:line` in a terminal | Open that place in the editor |

## What is where

### Title bar

Tabs of the active space. The wheel scrolls the strip, and **▾** lists the tabs that don't fit. A finished tab whose name starts with ✓ is put away 10 seconds after you leave it, under the **Finished** button; if its agent needs you, it comes back by itself. To the right are the search field and buttons for the editor, side by side and the right sidebar.

### Explorer

The repository tree in Git colors. One click opens a preview tab, a double click a permanent one. The context menu creates, renames and deletes (to the trash), copies a path, **inserts a path into the agent's terminal**, and opens a terminal or a search in a folder. Files can be dragged into a terminal.

### Search

Search and replace across the project with case, whole word and regex switches and include and exclude filters.

### Source Control

- Merge, Staged and Changes groups with stage, unstage, discard and diff.
- Commit, Amend, Commit & Push, Commit & Sync. With nothing staged, Commit takes all changes, but first lists the files and warns if an agent is working in the repository. Exactly that list gets committed.
- The commit graph with a branch filter. Click a commit to see its files, right-click it to check out, branch, tag or cherry-pick.
- The **…** menu has the rest: pull with rebase, force push with lease, merge, rebase, stashes, tags, undo last commit.

### GitHub Actions

- The last 30 runs of all branches and tags, or of one workflow: click **All workflows** to choose.
- A run unfolds into its jobs, a job into its steps, with their state and time. While something runs, the list updates by itself.
- Click a step to open the job's log at that step; a failed step opens at its error. GitHub gives out a log only when the job has finished; until then the globe button opens it on the site.
- The number on the icon is blue for runs in progress and red for workflows whose last run failed since you last looked.
- The view only reads. To re-run or cancel, open the run on GitHub.

### Editor

Tabs, breadcrumbs, syntax highlighting, folding, Markdown and SVG preview, a picture viewer, diffs and commits. A file without unsaved edits follows the agent's changes on disk; with unsaved edits you choose which version to keep. Each space keeps its own open files.

### Status bar

Branch and sync, the open file's details, and on the right: agents that wait for you, the active terminal's stage, how many agents work, and Claude's limits.

## The agent's stage

The status bar shows one of these for the terminal in the active tab, with the minutes it has lasted. The tooltip adds the running command, the subagent and the last steps.

| Shown | Meaning |
|---|---|
| writing code, writing docs | Editing code or documents |
| running tests | vitest, jest, pytest, `go test`, `cargo test`, `npm test`… |
| checks | Linters and type checks |
| gates | A `gates.py` script, if your project has one |
| building | A build |
| testing in the browser | Browser automation through MCP |
| reviewing, committing | A review by a subagent, a commit |
| reading files, searching the web, running a command, thinking | Everything else |

There is nothing to set up. Every 3 seconds the mod looks at the terminal's processes and, for Claude Code, at the session's transcript in `~/.claude`. For other agents and plain shells it shows only what runs: tests, checks, builds and commits. Claude Code's transcript format isn't documented, so an update may break the stages that come from it. Windows without WSL shows no stage.

## Claude's limits

Claude Code reports its 5-hour and 7-day limits only to its [status line](https://code.claude.com/docs/en/statusline) script. To see them here, have your script save them to `~/.cache/claude-limits.json`, with times in Unix seconds:

```json
{
  "five_hour": { "used_percentage": 38, "resets_at": 1798140000, "at": 1798129000 },
  "seven_day": { "used_percentage": 61, "resets_at": 1798390000, "at": 1798129000 }
}
```

`at` is when the figures arrived. Without the file, the limits aren't shown.

## What it runs and reads

- It runs `git`, `gh`, `rg`, `sh` and small system tools: `ps`, `gio trash`, `xdg-open`, `notify-send`; on Windows without WSL, PowerShell instead of them.
- It reads your project's files and, for the stage and the limits, `~/.claude/sessions`, `~/.claude/projects` and `~/.cache/claude-limits.json`.
- It makes no network requests of its own; two programs it runs go online. Git does when you fetch, pull, push or sync. `gh`, if you have it, asks GitHub about the open repository's runs: about once a minute, more often while a run is in progress or the view is open, and every 5 minutes while the window is inactive, the view is closed and nothing runs. It uses its own sign-in, and the mod never sees the token.
- It sends nothing anywhere else.

## Limitations

- Text files over 1 MB and pictures over 50 MB don't open; files over about 700 KB are read-only.
- In spaces on other machines (SSH) the editor is read-only and shows no pictures. Git, search and the explorer work.
- There is no minimap, and two files can't be shown side by side.
- System notifications work only on Linux.
- Pull and push run without a terminal, so Git can't ask for a password. Set up ssh-agent or a credential helper.

## Windows

**With WSL** (Settings → Machines → This computer → your distribution) terminals, Git and search run inside Linux, so `git` and, if you want them, `ripgrep` and `gh` belong in the distribution. Run the installer on the Windows side: Herdr keeps its settings there.

**Without WSL** you need [Git for Windows](https://git-scm.com/download/win). ripgrep: `winget install BurntSushi.ripgrep.MSVC`. GitHub CLI: `winget install GitHub.cli`. An SSH key with a passphrase must be added to the OpenSSH agent, or pull and push fail after 3 minutes.

If something doesn't work, please open an [issue](https://github.com/smartdrv/herdr-mod-vscode/issues) with the text of the error.

## Uninstall

Switch to another layout with Ctrl+Shift+L, then delete `~/.config/herdr-app/mods/vscode` and `~/.config/herdr-app/layouts/vscode.json`. Remove the `layout:vscode` section from `keys.json` if you added it.

## How it is built

| Path | What it is |
|---|---|
| `layouts/vscode.json` | The window: regions, sizes, which part of the mod each one shows |
| `mods/vscode/` | The mod: plain JavaScript, no dependencies, no build step |
| `mods/vscode/ru.js` | The Russian texts. For another language, add a file like it and list it in `i18n.js` and in the layout's `language` option |
| `RECIPE.md` | A detailed description of the look, the behaviour and the pitfalls, enough to rebuild it from scratch |

Herdr reloads a mod when its files change. Check your edits with `herdr-app check mods/vscode`.

## License

[MIT](LICENSE). The Lucide icons keep [their own license](licenses/Lucide.txt).

## Credits

Most icons come from [Lucide](https://lucide.dev) ([license](licenses/Lucide.txt)). This is an independent project, not affiliated with Microsoft or Herdr. Visual Studio Code is a trademark of Microsoft.
