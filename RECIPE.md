# VSCode

A Visual Studio Code–style workspace for Herdr: an activity bar with Explorer, Search and Source Control on the left, the active tab's terminal, a tabbed code editor or both side by side in the middle, Herdr's spaces and agents on the right, and a status bar with the branch and sync state at the bottom.

![VSCode](preview.png)

## What you see

- **Title bar** (38 px, `chrome`, window-drag): the active space's Herdr tabs as pills (program icon, live agent title, spinner while working, a dot when blocked or done, × on the active one), a `▾ n` button while n tabs are cut off (a popup lists them), a `+` for the new-tab menu, a `Finished n` button for the settled tabs, at least 24 px left free to drag the window by, then a 340 px command center (shrinks to 120) with the space name and a hint (the one search: a name finds files, `>` goes on in Herdr's palette, `@` lists every space's tabs, those that wait first), then buttons for terminal ⇄ editor, side by side, the right sidebar, and the window buttons.
- **Activity bar** (48 px, `chrome`): 24 px icons for Explorer, Search and Source Control. The active one is in `foreground` with a 2 px `#0078d4` bar on its left. Source Control has a `#0078d4` badge with the number of changed files. Terminal ⇄ editor and Herdr settings sit at the bottom.
- **Side bar** (300 px, resizable 170–800, a stack of three views; each has a 35 px uppercase 11 px title):
  - *Explorer*: the root as an uppercase bold section header with new file, new folder, refresh and collapse-all buttons; 22 px rows with 8 px indent, indent guides, chevrons for folders, Seti-like glyph icons for files. Names are colored by git status (M `#e2c08d`, U/A `#73c991`, D `#c74e39`, conflict `#e4676b`, ignored `#8c8c8c` in dark themes), with a letter on the right for files and a dot for folders.
  - *Search*: a query field with Aa / ab / .* toggles, a collapsible replace field with Replace All, include/exclude glob fields, a summary line, and results grouped by file with match highlights (`#ea5c0055`).
  - *Source Control*: the branch (click: checkout picker) and `↓n ↑m` sync, an auto-growing commit message box, a `#0078d4` Commit button with a ▾ split, Merge / Staged / Changes groups whose rows show the icon, name, dimmed folder, status letter and, on hover, open / discard / stage-or-unstage. Under them a resizable **GRAPH** (`graph.js`; its data in `graph-model.js`) with rounded lanes, a ring for `HEAD` and merges, and ref pills. The current branch is `#59a4f9`, its upstream `#b180d7`, its base (`branch.<name>.vscode-merge-base`, else `origin/HEAD`) `#ea5c00`; other lanes take turns. Its title has a ref picker (Auto = current + upstream + base, All, or checked refs; kept per repo in `shared("vscode.graph")`), go to current commit, fetch all, pull, push, refresh and ⋯ (View as List / Tree). When the branch and its upstream differ, two extra rows with a dashed ring show the changes as a whole: Outgoing Changes above `HEAD` (merge base ↔ `HEAD`) and Incoming Changes just above the merge base (merge base ↔ upstream). A click unfolds a commit or one of these rows into its files, a file opens its diff in that commit. Rows of a virtual list take no handlers, so the hovered row's button lies above the list.
- **Center** (a row of two halves, either of which can be hidden; the editor starts hidden): Herdr's tab block (pane frames with `sheet-pane` headers) and the editor: 35 px tabs (active: `background` with a 1 px `#0078d4` top line; preview tabs in italics; a dot for unsaved; names in git colors), a 22 px breadcrumb, then a code editor, Markdown preview, or a read-only diff/commit view with two line-number gutters and red/green rows.
- **Right sidebar** (268 px, hidden by a title bar button): shipped `sheet-side` spaces (172 px), agents (the rest) and the footer.
- **Status bar** (24 px): a `#0078d4` remote box (machine name for remote spaces), the branch with `*`/`+`, sync or publish, the running git operation; on the right, the open file's indentation, UTF-8, LF/CRLF and language, how many agents wait (click: next one), the active terminal's stage (a pulsing icon, its name, minutes from the first one on; tooltip: the running command, the helper, the last five steps; click: show the terminal if the editor hides it), how many agents work, and Claude's 5 h and 7 d limits: a 72×8 px bar, the percentage and the time to the reset. The bar uncovers the start of one fixed gradient (green `#0aac23`, yellow `#fbb315` at 50%, orange `#f5822b` at 75%, red `#dc3c3d` from 90%); its track is the end color at 22%.

## How it behaves

- Agent status shows in the title-bar tabs (spinner = working, colored dot = blocked/done) and in the shipped agents list on the right. The strip scrolls with the wheel and otherwise keeps the active tab in view. Choosing a Herdr tab or another space, from the title bar or the agents list, brings the center back to the terminal; side by side, the editor half stays and shows that space's files, or hides while it has none.
- Finished tabs (`tabs.js`): a tab named "✓ …" that is idle and not shown leaves the strip after 10 s through `tab.settle`, so `tab.next` and Ctrl+1…9 skip it too. Herdr brings it back when it is shown or its agent needs the person. The popup opens or closes one (asking first if its agent isn't idle), or closes all after a confirmation that names them.
- Explorer: one click opens a preview tab, a double click pins it; right click opens a menu (new file/folder, rename, delete to trash, copy path/relative path, insert `` `relative/path` `` into the agent's terminal, open a terminal there, reveal, find in folder). Rows drag into terminals. The active editor's file is revealed and selected.
- Pictures (png, jpg, gif, webp, bmp, ico, tiff; svg through the preview button) are drawn with `image()` from a copy in `data/vscode/images`, since `image()` reads only Herdr's folder; the copy's name holds the file's time and size, so changes on disk show up. The wheel zooms around the pointer, a drag pans, a double click fits the picture again; its own size is measured from an unseen unconstrained copy.
- Editor: Ctrl+S saves only if the file still matches what was loaded (`writeTextFile` with `expected`). A clean file follows changes on disk; a dirty one shows a yellow bar (overwrite / load from disk). Ctrl+W closes (asks Save / Don't Save / Cancel for unsaved), Alt+Z wraps, Ctrl+Shift+V toggles Markdown preview, `` Ctrl+` `` hides the editor, middle click closes a tab, right click lists the close and file commands. Open tabs are kept per space in shared state.
- Source Control: Ctrl+Enter commits. Commit takes everything when nothing is staged (smart commit), but first asks with the list of files, in red when an agent works in the repo; exactly the listed paths are staged, so files that appear meanwhile stay out. With nothing to commit, the button becomes Sync Changes or Publish Branch. The ⋯ menu has every VSCode git command, with submenus that open in place. Pickers (branches, remotes, stashes, tags, files) are filtered quick picks; destructive actions confirm first. Errors come back as toasts with git's message.
- Remarks to an agent (`remark.js`, Ctrl+Shift+M or the comment button): the selected lines of a file, or rows picked in a diff or commit by a click, a drag or Shift+click, get a bar with a text field and the target agent (the shown tab's, else the last active; click to choose). Enter pastes `` `path:6-8` — text `` and a line break into that agent's terminal without sending it. Only a saved file takes remarks. Rows of old lines say so, and staged or commit views name their version.
- Ctrl+click on a file in a terminal opens it at its line in the editor (`link.js`); folders, binary formats and other machines go to Herdr's own handler.
- `agent.next` (Ctrl+Shift+A, the status bar's bell) focuses the next agent that waits in any space: blocked ones first, then finished ones, the longest wait first.
- Toasts look as shipped. While the window isn't active they also go to `notify-send` (Linux); a click there runs the toast's action and raises the window, through a small KWin script on KDE.
- Everything refreshes from a `watchFolder` on the repo (only the changed folders are listed again), and also polls every 10 s while the window is active.

## Language

- The layout's `language` option (Settings > Look) is `en` by default or `ru`; a change applies at once.
- The code holds the English texts. `tr("Delete “{0}”?", name)` in `i18n.js` looks them up in `ru.js`, where the English text is the key; a missing key shows English. Call `tr` when the text is shown, never at module load. A new text goes into `ru.js` in the same change.
- VS Code's own names (Explorer, Source Control, Commit, Changes) and the palette titles stay English; `mod.json` has Russian search words for them.

## Built from

- `layouts/vscode.json`: root column `titlebar` (block) / `body` (row: `activity` block, `side` stack of `explorer`/`search`/`scm` blocks, `center` row of `main` (tab block) and `editor` block (`hidden`), `sidebar` column of shipped `sheet-side` parts) / `statusbar` (block). It carries `sheet-side`'s options (`space_marks`, `helpers`), `titlebar: "none"`, `toast: "vscode"` and `link_handlers: ["vscode"]`.
- `mods/vscode`: one mod; `props.part` picks the part (`titlebar`, `activity`, `explorer`, `search`, `scm`, `editor`, `status`; popups use `tabs`, `menu` and `dialog`; a toast has no part). `common.js` holds the workspace (focused pane's folder → `git rev-parse --show-toplevel`), a per-repo git engine (`git status --porcelain=v2 -z --branch --untracked-files=all --ignored=matching`, folder watch, change batches), listings, file icons, and open editors in `shared("vscode.editors")`. `actions.js` holds every git and file action, run from a long-lived layout copy so that popups can close at once.
- `keys.json` needs a `layout:vscode` section for the keys that must work from a terminal: ``ctrl-` `` and `ctrl-@` (the same key on a Russian layout) `vscode.terminal`, `ctrl-shift-s` `vscode.beside`, `ctrl-shift-a` `vscode.attention`, `ctrl-shift-m` `vscode.remark`.
- The stage (`stage.js`, its rules in `stage-model.js`, plain functions without imports) is read every 3 s (6 s when idle) by one `sh` script. A test run, build, linter or commit among the terminal's descendant processes (`ps`) wins: the innermost program names it, the outermost one of that kind gives its time. Otherwise the Claude Code transcript tells: `~/.claude/sessions/<pid>.json` → `projects/*/<session>.jsonl`, or the newest `subagents/agent-*.jsonl` whose `.meta.json` isn't `finished`; only new bytes are read. An edit counts as writing code for 2 minutes, through the reads and thinking between edits; a reviewer, tester or committer helper that only reads or thinks shows its own job. No hooks needed. Plain Windows shows no stage.
- The limits come from `~/.cache/claude-limits.json`, written by the person's Claude Code status line script: `{five_hour: {used_percentage, resets_at, at}, seven_day: {…}}`, unix seconds. No file, no limits shown.
- Commands used: `layout.select`, `layout.show/hide/toggle`, `tab.select/move/rename/close/new/settle`, `pane.focus`, `terminal.paste`, `window.*`, `app.palette`, `app.settings`. Programs: `git`, `rg --path-separator /` (falls back to `git grep`), `sh`, `env`, `gio trash` (if it fails, a dialog asks before `rm -rf`), `xdg-open`/`open`. On Windows without WSL (`window().platform === "windows"` and no `settings().wsl`), and on a remote machine that has no `sh`, `powershell` replaces `sh`, `env` and `gio`:
  - folders are listed in one batched call;
  - deleted files go to the Recycle Bin;
  - `explorer /select,` reveals a file;
  - `git -c core.editor=true` replaces `env GIT_EDITOR=true`.

  `paths.js` keeps every path with `/` (`C:/proj`, compared without case) and turns it back to `\` for the clipboard, drags and Explorer.
- Mod commands (palette entries in `mod.json`): `vscode.explorer|search|scm|terminal|beside|attention|remark|quickopen|checkout|branch|pull|push|sync|fetch|stash|stashpop|commit`, and `vscode.open:<path>` to open a file.

## Watch out

- Rows inside `v_virtual_list` may not register handlers (they throw and the list draws nothing): use `on_item_click` / `on_item_secondary_click` on the list, or a plain scrolling list when rows need double click, drag or several buttons (Explorer, SCM changes).
- A virtual list inside an `absolute().inset_0()` wrapper lays out at zero; give it a flex parent with a definite size.
- `EditorState` and `InputState` can't be changed during `render`: run selection, value and release calls from a task or `cx.timer.after(1, …)`.
- `tab.move` counts settled tabs in `index`, `tab.select` doesn't: pass `TabInfo.index` to the first.
- A `ScrollHandle` knows its position only after layout, and a slow first frame can come later than a short timer: measure again on the regular tick.
- `flex_shrink` takes a number.
- `Background.linear_gradient` has two colors, is painted only by `window.paint_path`, and `Background.stop` takes 0–1. Paths laid side by side show a gap at fractional zoom: let them overlap by 1 px.
- `terminal.paste` takes no arguments and pastes into the focused terminal: focus the pane, wait until `focused().terminal` is the one you mean, then paste. `terminal.send` (and `hc send`) always press Enter.
- An `EditorState` ends with the view that made it, while module data lives on: after a layout change or switch the new editor part makes the states anew and puts unsaved text back.
- Hide one half of the center and show the other in the same call, so that terminals resize once.
- Popups close (and their tasks are cancelled) right after a choice, so their work is queued for a layout copy.
- `writeTextFile` works only on this computer: remote files open read-only.
- `powershell -Command` scripts must hold no double quote (powershell.exe parses those on its command line). Single-quote every path, doubling `'` and the curly quotes `‘ ’ ‚ ‛`.
- Windows PowerShell 5.1 reads a `.ps1` without a BOM in the ANSI code page, so `install.ps1` is UTF-8 with a BOM.
- On Windows the mod's home stays on Windows even with WSL: install with `install.ps1` (or `install.cmd`) in both modes.

## Done when

- Switching to the layout shows the five regions, with no errors in `herdr-app status`.
- In a git repo, Explorer colors a modified file yellow with `M`, an untracked one green with `U`, and dims ignored folders. A new file created from a terminal appears within a second or two.
- Clicking a file opens an italic preview tab; editing it shows the unsaved dot; Ctrl+S writes it. Appending to the file from a terminal while it is clean updates the editor, while it is dirty shows the conflict bar and the save is refused.
- Staging from the Changes group moves the file to Staged Changes; Commit with a message creates the commit; Undo Last Commit puts the message back in the box.
- The branch picker lists local and remote branches; choosing one checks it out and the status bar follows.
- Choosing another Herdr tab or space shows its terminal.
- `` Ctrl+` `` from a terminal shows the editor and back; Ctrl+Shift+S shows both.
- A remark on two picked diff rows appears in the agent's input as `` `path:7-8` — text `` and isn't sent.
- Commit with nothing staged lists the files and commits only those.
