// Everything the panels can do: git commands, file operations, and the dialogs that ask first.
// An action is `async (cx, args)`; args always carry { root, on, space } of the workspace.
import { notify, run, exec, openOverlay, panes, spaces, agents, focused, readTextFile, writeTextFile, window, settings } from "herdr";
import { tr } from "./i18n.js";
import {
  repoAt, gitOp, gitRun, markDirty, clip, joinPath, relPath, baseName, dirName, bump, showTerminal, showSide, forgetRoots,
  enqueue, tabLabel, leadPane, openFile, openTab, poke, showBeside, agentName, agentsAtWork, waiting, letterOf, onWindows, either, powershell, shownPath, winPath, normPath, under, psQuote, psList, psChunks, graphPrefs, setGraphPrefs,
} from "./common.js";
import { remarkText } from "./remark.js";
import { closable } from "./tabs.js";
import { setWorkflow } from "./ci.js";

// The commit box's text lives in the SCM view; actions read it and can clear or refill it.
export const scmBox = { message: "", clear: false, restore: null };

const repo = (a) => repoAt(a.root, a.on);
const ctx = (a) => ({ root: a.root, on: a.on ?? null, space: a.space });

// ---------------------------------------------------------------- dialogs

export function openDialog(spec) {
  const height = spec.kind === "pick" ? 440 : spec.kind === "confirm" ? (spec.detail ? 210 : 160) : 190;
  return openOverlay({ mod: "vscode", kind: "dialog", width: spec.width ?? 520, height: spec.height ?? height, props: { part: "dialog", ...spec } });
}

export function ask(a, { title, placeholder = "", value = "", hint = "", ok = "OK", action, args = {} }) {
  openDialog({ kind: "input", title, placeholder, value, hint, ok, action, args: { ...ctx(a), ...args } });
}

export function confirm(a, { title, detail = "", ok = tr("Confirm"), danger = false, files = null, action, args = {} }) {
  openDialog({ kind: "confirm", title, detail, ok, danger, files, ...(files ? { height: 218 + Math.min(files.length, 10) * 22 } : {}), action, args: { ...ctx(a), ...args } });
}

export function pick(a, { title, source, placeholder = tr("Type to filter"), action, args = {}, extra = {} }) {
  openDialog({ kind: "pick", title, source, placeholder, action, args: { ...ctx(a), ...args }, ...extra });
}

// A popup tall enough for its longest level (submenus open in place, with a way back).
export function openMenu(menu, a, at, width = 270) {
  const items = menuItems(menu, a);
  const size = (list, back) => list.filter((i) => i !== "-").length * 26 + (list.length - list.filter((i) => i !== "-").length) * 9 + (back ? 35 : 0) + 10;
  const height = Math.max(size(items, false), ...items.filter((i) => i?.submenu).map((i) => size(i.submenu, true)));
  openOverlay({ mod: "vscode", kind: "popup", width, height: Math.min(600, height), at: at ?? "pointer",
    props: { part: "menu", menu, args: a } });
}

export function perform(action, args) {
  const fn = ACTIONS[action];
  if (!fn) { notify({ title: "VSCode", body: tr("Unknown action {0}", action), level: "error" }); return; }
  enqueue((cx) => fn(cx, args));
}

// ---------------------------------------------------------------- git

async function commit(cx, a) {
  const r = repo(a), st = r.status;
  const message = (a.message ?? scmBox.message ?? "").trim();
  const amend = a.mode === "amend";
  if (!message && !amend) {
    notify({ title: tr("Enter a commit message"), level: "warning", timeout: 3000 });
    showSide("scm"); poke("scm-focus");
    return false;
  }
  if (st?.files.some((f) => f.conflict)) {
    notify({ title: tr("Resolve the conflicts first"), body: tr("Mark the files as resolved (+), then commit."), level: "warning" });
    return false;
  }
  const staged = st?.files.some((f) => !f.untracked && f.x !== ".");
  if (a.paths) {
    // Exactly what the dialog listed, in portions a command line can hold.
    for (let i = 0; i < a.paths.length; i += 200) {
      if (!(await gitOp(r, "Stage All", ["add", "-A", "--", ...a.paths.slice(i, i + 200)], { refresh: false }))) { markDirty(r); return false; }
    }
  } else if (a.mode === "all" || (a.mode !== "staged" && !amend && !staged)) {
    const busy = agentsAtWork(r);
    if (st?.files.length && (a.mode !== "all" || busy.length)) { commitAllAsk(a, message, st.files, busy); return false; }
    if (!(await gitOp(r, "Stage All", ["add", "-A"], { refresh: false }))) return false;
  }
  const args = ["commit"];
  if (amend) args.push("--amend");
  if (message) args.push("-m", message); else args.push("--no-edit");
  const done = await gitOp(r, "Commit", args, { timeout: 180000 });
  if (!done) return false;
  scmBox.clear = true;
  bump();
  if (a.then === "push") await push(cx, a);
  else if (a.then === "sync") await sync(cx, a);
  return true;
}

// Nothing is staged, so everything would go in, an agent's unfinished work too: show it first.
function commitAllAsk(a, message, files, busy) {
  const names = busy.map((x) => tr("“{0}”", agentName(x))).join(", ");
  confirm(a, {
    title: tr("Commit all changes ({0})?", files.length),
    detail: busy.length
      ? tr("Agents are working here right now: {0}. Their unfinished edits will be committed too.", names)
      : tr("Nothing is staged. To commit only some of the files, stage them with the + button in the Changes list."),
    ok: busy.length ? tr("Commit Anyway") : tr("Commit All"), danger: busy.length > 0, files: files.map((f) => ({ path: f.path, letter: letterOf(f) })),
    action: "git.commit", args: { mode: a.mode, then: a.then, message, paths: files.map((f) => f.path) },
  });
}

async function remotes(r) {
  const res = await gitRun(r, ["remote"], 10000).catch(() => null);
  return (res?.stdout ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
}

async function publish(cx, a) {
  const r = repo(a);
  const branch = r.status?.branch;
  if (!branch) { notify({ title: tr("Nothing to publish: there is no current branch"), level: "warning" }); return; }
  const list = a.remote ? [a.remote] : await remotes(r);
  if (!list.length) { notify({ title: tr("The repository has no remote"), body: tr("Add one: git remote add origin <url>"), level: "warning" }); return; }
  if (list.length > 1 && !a.remote) {
    pick(a, { title: tr("Publish “{0}” to…", branch), source: "remotes", action: "git.publish" });
    return;
  }
  await gitOp(r, "Publish Branch", ["push", "-u", list.includes("origin") && !a.remote ? "origin" : list[0], "HEAD"], { timeout: 180000, success: tr("Branch “{0}” published", branch) });
}

async function push(cx, a) {
  const r = repo(a);
  if (!r.status?.upstream) return publish(cx, a);
  await gitOp(r, "Push", ["push"], { timeout: 180000, success: tr("Push: done") });
}

async function pull(cx, a, rebase = false) {
  const r = repo(a);
  if (!r.status?.upstream) { notify({ title: tr("The branch has no upstream"), body: tr("Publish the branch first (Publish Branch)."), level: "warning" }); return null; }
  return gitOp(r, rebase ? "Pull (Rebase)" : "Pull", rebase ? ["pull", "--rebase"] : ["pull"], { timeout: 180000, success: rebase ? tr("Pull (rebase): done") : tr("Pull: done") });
}

async function sync(cx, a) {
  const r = repo(a);
  if (!r.status?.branch) { notify({ title: tr("No current branch (detached HEAD)"), level: "warning" }); return; }
  if (!r.status.upstream) return publish(cx, a);
  const pulled = await gitOp(r, "Pull", ["pull"], { timeout: 180000 });
  if (!pulled) return;
  const ahead = await gitRun(r, ["rev-list", "--count", "@{u}..HEAD"], 10000).catch(() => null);
  if (ahead?.code === 0 && Number(ahead.stdout.trim()) > 0) await gitOp(r, "Push", ["push"], { timeout: 180000 });
  notify({ title: tr("Synced"), level: "success", timeout: 3000 });
}

async function checkout(cx, a) {
  const r = repo(a);
  const ref = a.ref;
  if (!ref) return;
  let args = ["checkout", ref];
  if (a.kind === "remote") {
    const local = ref.split("/").slice(1).join("/");
    const exists = await gitRun(r, ["show-ref", "--verify", "--quiet", `refs/heads/${local}`], 10000).catch(() => null);
    args = exists?.code === 0 ? ["checkout", local] : ["checkout", "--track", ref];
  } else if (a.kind === "tag" || a.kind === "commit") {
    args = ["checkout", "--detach", ref];
  }
  await gitOp(r, "Checkout", args, { timeout: 60000, success: tr("Switched to {0}", args[args.length - 1]) });
}

async function deleteBranch(cx, a) {
  const r = repo(a);
  const res = await gitOp(r, "Delete Branch", ["branch", a.force ? "-D" : "-d", a.ref], { quiet: !a.force });
  if (!res) return;
  if (res.code !== 0) {
    if (/not fully merged/i.test(res.stderr)) {
      confirm(a, { title: tr("Branch “{0}” is not merged", a.ref), detail: tr("Delete it anyway? Commits that are on no other branch will become unreachable."), ok: tr("Force Delete"), danger: true, action: "git.branchDelete", args: { ref: a.ref, force: true } });
    } else {
      notify({ title: "Git: Delete Branch", body: clip(res.stderr || res.stdout), level: "error", timeout: 15000 });
    }
    return;
  }
  notify({ title: tr("Branch “{0}” deleted", a.ref), level: "success", timeout: 3000 });
}

async function undoCommit(cx, a) {
  const r = repo(a);
  const msg = await gitRun(r, ["log", "-1", "--format=%B"], 10000).catch(() => null);
  const parent = await gitRun(r, ["rev-parse", "--verify", "--quiet", "HEAD~1"], 10000).catch(() => null);
  const args = parent?.code === 0 ? ["reset", "--soft", "HEAD~1"] : ["update-ref", "-d", "HEAD"];
  const ok = await gitOp(r, "Undo Last Commit", args);
  if (ok && msg?.code === 0) { scmBox.restore = msg.stdout.trim(); bump(); }
}

const asFailure = (e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) });

// Each group of paths in one PowerShell; stops at the first that fails.
async function psEach(paths, on, script, { before = "", timeout = 60000 } = {}) {
  for (const group of psChunks(paths.map(winPath))) {
    const res = await powershell(`${before}foreach ($p in ${psList(group)}) { ${script} }`, { on, timeout });
    if (res.code !== 0) return res;
  }
  return { code: 0, stdout: "", stderr: "" };
}

// To the Trash (gio, on Linux and in WSL) or the Recycle Bin: true, or why it could not.
async function toTrash(paths) {
  try {
    const res = onWindows(null)
      ? await psEach(paths, null, "if ([IO.Directory]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } elseif ([IO.File]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
        { before: "Add-Type -AssemblyName Microsoft.VisualBasic; " })
      : await exec("gio", ["trash", "--", ...paths], { timeout: 30000 });
    return res.code === 0 ? true : clip(res.stderr || `exit ${res.code}`, 200);
  } catch (e) {
    return clip(String(e?.message ?? e), 200);
  }
}

// A link is removed, not what it points to.
async function deleteForever(r, paths) {
  const res = await either(r.on,
    () => exec("rm", ["-rf", "--", ...paths], { on: r.on, timeout: 30000 }),
    () => psEach(paths, r.on, "$i = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue; if (-not $i) { continue }; if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { $i.Delete() } else { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop }"),
  ).catch(asFailure);
  if (res.code !== 0) { notify({ title: tr("Couldn't delete"), body: clip(res.stderr), level: "error" }); return false; }
  return true;
}

// This computer's files go to the Trash; where there is none, the person is asked before they are
// deleted for good. Remote files are deleted (the dialog said so).
async function removePaths(r, abs, a) {
  if (!abs.length) return true;
  if (r.on) return deleteForever(r, abs);
  const trashed = await toTrash(abs);
  if (trashed === true) return true;
  confirm(a, {
    title: abs.length === 1 ? tr("Couldn't move “{0}” to the trash", baseName(abs[0])) : tr("Couldn't move files to the trash ({0})", abs.length),
    detail: tr("{0}\nDelete permanently?", trashed),
    ok: tr("Delete Permanently"), danger: true, action: "fs.deleteForever", args: { paths: abs },
  });
  return false;
}

async function discard(cx, a) {
  const r = repo(a);
  const tracked = a.tracked ?? [], untracked = a.untracked ?? [];
  if (tracked.length && !(await gitOp(r, "Discard Changes", ["restore", "--worktree", "--", ...tracked], { refresh: false }))) return;
  await removePaths(r, untracked.map((p) => joinPath(r.root, p)), a);
  markDirty(r);
}

function discardAsk(cx, a) {
  const n = (a.tracked?.length ?? 0) + (a.untracked?.length ?? 0);
  const one = n === 1 ? (a.tracked?.[0] ?? a.untracked?.[0]) : null;
  const detail = a.untracked?.length
    ? tr("Untracked files ({0}) will be {1}. Changes in tracked files will be lost.", a.untracked.length, a.on ? tr("deleted permanently") : tr("moved to the trash"))
    : tr("This can't be undone: changes in the working tree will be lost.");
  confirm(a, { title: one ? tr("Discard changes in “{0}”?", baseName(one)) : tr("Discard changes in {0} files?", n), detail, ok: tr("Discard Changes"), danger: true, action: "git.discard", args: { tracked: a.tracked ?? [], untracked: a.untracked ?? [] } });
}

async function stash(cx, a) {
  const args = ["stash", "push"];
  if (a.untracked) args.push("--include-untracked");
  if (a.value?.trim()) args.push("-m", a.value.trim());
  await gitOp(repo(a), "Stash", args, { success: tr("Changes stashed") });
}

// ---------------------------------------------------------------- files

// Windows refuses these in names; a double quote would also break a PowerShell command line.
const badName = (on, name) => onWindows(on) && /["<>|?*:]/.test(name);
const EXISTS = 3;

async function newEntry(cx, a, folder) {
  const typed = (a.value ?? "").trim(), name = onWindows(a.on) ? typed.replace(/\\/g, "/") : typed;
  if (!name) return;
  if (badName(a.on, name)) { notify({ title: tr("Invalid name"), body: tr("A name can't contain \" < > | ? * :"), level: "error" }); return; }
  const path = joinPath(a.dir, name.replace(/^\/+/, ""));
  const script = folder
    ? 'mkdir -p -- "$1"'
    : `[ -e "$1" ] && exit ${EXISTS}; mkdir -p -- "$(dirname -- "$1")" && : > "$1"`;
  const res = await either(a.on,
    () => exec("sh", ["-c", script, "vscode", path], { on: a.on, timeout: 15000 }),
    () => powershell(`$p = ${psQuote(winPath(path))}; ` + (folder
      ? "[void][IO.Directory]::CreateDirectory($p)"
      : `if ([IO.File]::Exists($p) -or [IO.Directory]::Exists($p)) { exit ${EXISTS} }; [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)); [IO.File]::WriteAllBytes($p, [byte[]]@())`),
      { on: a.on, timeout: 15000 }),
  ).catch(asFailure);
  if (res.code === EXISTS) res.stderr = tr("Already exists: {0}", shownPath(path, a.on));
  if (res.code !== 0) { notify({ title: folder ? tr("Couldn't create the folder") : tr("Couldn't create the file"), body: clip(res.stderr), level: "error" }); return; }
  poke("explorer-reveal", { path, root: a.root });
  markDirty(repoAt(a.root, a.on));
  if (!folder) openFile({ space: a.space, root: a.root, on: a.on }, path);
}

async function rename(cx, a) {
  const name = (a.value ?? "").trim();
  if (!name || name === baseName(a.path)) return;
  if (badName(a.on, name)) { notify({ title: tr("Invalid name"), body: tr("A name can't contain \" < > | ? * :"), level: "error" }); return; }
  const target = joinPath(dirName(a.path), name);
  // Windows names ignore case: a change of case alone goes through a temporary name.
  const res = await either(a.on,
    () => exec("sh", ["-c", `[ -e "$2" ] && exit ${EXISTS}; mv -- "$1" "$2"`, "vscode", a.path, target], { on: a.on, timeout: 15000 }),
    () => powershell(`$s = ${psQuote(winPath(a.path))}; $t = ${psQuote(winPath(target))}; $case = $s -ieq $t; ` +
      `if (-not $case -and ([IO.File]::Exists($t) -or [IO.Directory]::Exists($t))) { exit ${EXISTS} }; ` +
      "$d = [IO.Directory]::Exists($s); $tmp = $s + '.rename-' + [Guid]::NewGuid().ToString('N'); " +
      "if ($case) { if ($d) { [IO.Directory]::Move($s, $tmp); [IO.Directory]::Move($tmp, $t) } else { [IO.File]::Move($s, $tmp); [IO.File]::Move($tmp, $t) } } " +
      "elseif ($d) { [IO.Directory]::Move($s, $t) } else { [IO.File]::Move($s, $t) }", { on: a.on, timeout: 15000 }),
  ).catch(asFailure);
  if (res.code === EXISTS) res.stderr = tr("Already exists: {0}", shownPath(target, a.on));
  if (res.code !== 0) { notify({ title: tr("Couldn't rename"), body: clip(res.stderr), level: "error" }); return; }
  markDirty(repoAt(a.root, a.on));
}

async function insertPath(cx, a) {
  const tab = spaces().find((s) => s.active)?.tabs.find((t) => t.active);
  const list = panes().filter((p) => p.tab === tab?.id && p.terminal);
  const target = list.find((p) => p.focused) ?? list.find((p) => p.program?.agent) ?? list[0];
  if (!target) { notify({ title: tr("No terminal to insert into"), level: "warning" }); return; }
  showTerminal();
  await paste(cx, target, "`" + pathFor(target, a) + "` ");
}

// A path as the terminal's program would write it: from its own folder when it is in there.
function pathFor(target, a) {
  const cwd = normPath(target.cwd);
  return shownPath(cwd && under(a.path, cwd) ? relPath(cwd, a.path) || "." : a.path, a.on);
}

// Pastes into a terminal without Enter, through the clipboard, and puts the clipboard back.
async function paste(cx, target, text) {
  const old = cx.read_from_clipboard();
  cx.write_to_clipboard(text);
  run("pane.focus", { terminal: target.terminal });
  // terminal.paste goes to whichever terminal has the focus: never paste before it's this one.
  for (let i = 0; i < 12 && focused()?.terminal !== target.terminal; i++) await cx.sleep(80);
  const there = focused()?.terminal === target.terminal;
  if (there) {
    await cx.sleep(80);
    run("terminal.paste");
    await cx.sleep(450);
  } else notify({ title: tr("The terminal didn't get the focus"), body: tr("Nothing was inserted."), level: "warning" });
  if (old !== undefined) cx.write_to_clipboard(old);
}

// A remark on some lines goes into the agent's input, a line each, for the person to send.
async function remark(cx, a) {
  const target = panes().find((p) => p.terminal === a.terminal);
  if (!target) { notify({ title: tr("The agent is already closed"), body: tr("The remark was not inserted."), level: "warning" }); return; }
  showBeside();
  await paste(cx, target, remarkText({ ...a, path: pathFor(target, a), removed: tr("removed lines, numbered as before the edit") }) + "\n");
}

// The next agent that waits for the person, in any space.
function nextWaiting() {
  const list = waiting(), next = list[(list.findIndex((x) => x.focused) + 1) % list.length];
  if (!next || next.focused) { notify({ title: next ? tr("Nobody else is waiting") : tr("Nobody is waiting"), timeout: 2500 }); return; }
  showTerminal();
  run("pane.focus", { pane: next.pane });
}

// Opens the file manager on this computer, with the item selected where it can.
async function reveal(a) {
  if (a.on) return;
  const item = a.path && a.path !== a.dir ? a.path : null, folder = a.dir ?? dirName(a.path);
  const platform = window()?.platform;
  if (onWindows(null)) await exec("explorer", [item ? `/select,${winPath(item)}` : winPath(folder)]).catch(() => null);
  else if (platform === "macos") await exec("open", item ? ["-R", item] : [folder]).catch(() => null);
  else if (platform === "windows") {
    // WSL: Windows Explorer, given the path as Windows sees it.
    const res = await exec("sh", ["-c", 'w=$(wslpath -w "$1") || exit 1; if [ -n "$2" ]; then explorer.exe "/select,$w"; else explorer.exe "$w"; fi; exit 0', "vscode", item ?? folder, item ? "1" : ""]).catch(() => null);
    if (res?.code !== 0) await exec("xdg-open", [folder]).catch(() => null);
  } else await exec("xdg-open", [folder]).catch(() => null);
}

// Replaces every match in the given files: the text must not have changed since it was read.
async function replaceAll(cx, a) {
  let re;
  try { re = buildRegex(a.query, a.flags); }
  catch (e) { notify({ title: tr("Invalid regular expression"), body: clip(String(e?.message ?? e)), level: "error" }); return; }
  let files = 0, count = 0, failed = [];
  for (const rel of a.files) {
    const path = joinPath(a.root, rel);
    try {
      const text = await readTextFile(path, { on: a.on });
      if (text === null) continue;
      let n = 0;
      const next = text.replace(re, (...m) => { n++; return expand(a.replace, m); });
      if (!n) continue;
      await writeTextFile(path, next, text);
      files++; count += n;
    } catch (e) { failed.push(rel); }
  }
  markDirty(repoAt(a.root, a.on));
  poke("search-rerun");
  notify({ title: tr("Replaced: {0}, files: {1}", count, files), body: failed.length ? tr("Failed: {0}", failed.slice(0, 5).join(", ")) : "", level: failed.length ? "warning" : "success", timeout: 5000 });
}

export function buildRegex(query, { regex, word, matchCase } = {}) {
  let src = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (word) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  return new RegExp(src, `g${matchCase ? "" : "i"}u`);
}

// $1, $2, $& in a regex replacement, as VSCode expands them.
function expand(template, m) {
  const groups = m.slice(0, -2).filter((x) => typeof x !== "object");
  return template.replace(/\$(\$|&|\d{1,2})/g, (all, g) => (g === "$" ? "$" : g === "&" ? groups[0] : groups[Number(g)] ?? all));
}

// A changed file's diff: the index against HEAD when staged, else the working tree against the index.
export function openDiff(a) {
  const abs = joinPath(a.root, a.rel);
  // A file as one commit changed it.
  if (a.hash) {
    openTab(a.space, { id: `diff:c:${a.range ? `${a.parent}..` : ""}${a.hash}:${a.on ?? ""}:${abs}`, kind: "diff", path: abs, rel: a.rel, orig: a.orig ?? null, root: a.root, on: a.on ?? null, hash: a.hash, parent: a.parent ?? null, range: a.range ?? null,
      letter: a.letter ?? "M", title: `${baseName(abs)} (${a.hash.slice(0, 7)})` }, { preview: a.preview !== false });
    return;
  }
  const id = `diff:${a.staged ? "i" : "w"}:${a.on ?? ""}:${abs}`;
  openTab(a.space, { id, kind: "diff", path: abs, rel: a.rel, root: a.root, on: a.on ?? null, staged: Boolean(a.staged), untracked: Boolean(a.untracked), letter: a.letter ?? "M",
    title: `${baseName(abs)} (${a.staged ? "Index" : a.untracked ? "Untracked" : "Working Tree"})` }, { preview: a.preview !== false });
}

// ---------------------------------------------------------------- the table

export const ACTIONS = {
  "git.refresh": async (cx, a) => markDirty(repo(a)),
  "git.init": async (cx, a) => {
    const res = await exec("git", ["init"], { cwd: a.root, on: a.on, timeout: 15000 }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (res.code !== 0) notify({ title: "Git: Initialize Repository", body: clip(res.stderr || res.stdout), level: "error" });
    else notify({ title: tr("Repository created"), body: a.root, level: "success", timeout: 3000 });
    forgetRoots();
  },
  "git.commit": (cx, a) => commit(cx, a),
  "git.stage": (cx, a) => gitOp(repo(a), "Stage", ["add", "--", ...a.paths]),
  "git.unstage": (cx, a) => gitOp(repo(a), "Unstage", repo(a).status?.oid ? ["restore", "--staged", "--", ...a.paths] : ["rm", "--cached", "-q", "--", ...a.paths]),
  "git.stageAll": (cx, a) => gitOp(repo(a), "Stage All", ["add", "-A"]),
  "git.unstageAll": (cx, a) => gitOp(repo(a), "Unstage All", repo(a).status?.oid ? ["reset", "-q"] : ["rm", "--cached", "-r", "-q", "."]),
  "git.discardAsk": async (cx, a) => discardAsk(cx, a),
  "git.discard": (cx, a) => discard(cx, a),
  "git.discardAllAsk": async (cx, a) => {
    const files = repo(a).status?.files ?? [];
    const tracked = files.filter((f) => !f.untracked && !f.conflict && f.y !== ".").map((f) => f.path);
    const untracked = files.filter((f) => f.untracked).map((f) => f.path);
    if (!tracked.length && !untracked.length) return;
    discardAsk(cx, { ...a, tracked, untracked });
  },
  "git.pull": (cx, a) => pull(cx, a),
  "git.pullRebase": (cx, a) => pull(cx, a, true),
  "git.push": (cx, a) => push(cx, a),
  "git.pushForceAsk": async (cx, a) => confirm(a, { title: "Force push (with lease)?", detail: tr("The remote branch will be overwritten with your local history, unless someone changed it after your last fetch."), ok: "Force Push", danger: true, action: "git.pushForce" }),
  "git.pushForce": (cx, a) => gitOp(repo(a), "Force Push", ["push", "--force-with-lease"], { timeout: 180000, success: tr("Force push: done") }),
  "git.pushTags": (cx, a) => gitOp(repo(a), "Push Tags", ["push", "--tags"], { timeout: 180000, success: tr("Tags pushed") }),
  "git.sync": (cx, a) => sync(cx, a),
  "git.publish": (cx, a) => publish(cx, { ...a, remote: a.ref ?? a.remote }),
  "git.fetch": (cx, a) => gitOp(repo(a), "Fetch", ["fetch"], { timeout: 180000 }),
  "git.fetchPrune": (cx, a) => gitOp(repo(a), "Fetch (Prune)", ["fetch", "--prune"], { timeout: 180000 }),
  "git.fetchAll": (cx, a) => gitOp(repo(a), "Fetch All", ["fetch", "--all", "--prune"], { timeout: 180000 }),
  // VSCode's Fetch From All Remotes; unlike fetchAll above it removes no remote branches.
  "git.fetchAllRemotes": (cx, a) => gitOp(repo(a), "Fetch From All Remotes", ["fetch", "--all"], { timeout: 180000 }),
  "ci.workflow": async (cx, a) => setWorkflow(a.root, a.on, a.workflow),
  "graph.view": async (cx, a) => setGraphPrefs({ view: a.view }),
  "graph.filter": async (cx, a) => {
    const r = repo(a);
    setGraphPrefs({ refs: { ...graphPrefs().refs, [r.key]: a.refs } });
    r.graphDirty = true;
  },
  "git.copyMessage": async (cx, a) => {
    const res = await gitRun(repo(a), ["log", "-1", "--format=%B", a.hash, "--"], 10000);
    if (res.code === 0) cx.write_to_clipboard(res.stdout.trim());
    else notify({ title: "Git: Copy Commit Message", body: clip(res.stderr), level: "error" });
  },
  "git.cherryPickAsk": async (cx, a) => confirm(a, { title: tr("Cherry-pick {0} onto “{1}”?", a.hash.slice(0, 7), repo(a).status?.branch ?? "HEAD"), detail: a.subject ?? "", ok: "Cherry Pick", action: "git.cherryPick", args: { hash: a.hash } }),
  "git.cherryPick": (cx, a) => gitOp(repo(a), "Cherry Pick", ["cherry-pick", a.hash], { timeout: 120000, success: tr("Cherry-pick: done") }),
  "git.checkoutPick": async (cx, a) => pick(a, { title: tr("Switch to a branch or tag"), source: "refs", action: "git.checkout", extra: { create: true, tags: true } }),
  "git.checkout": (cx, a) => checkout(cx, a),
  "git.branchCreateAsk": async (cx, a) => {
    const from = a.from ?? (a.asFrom ? a.ref : null);
    ask(a, { title: from ? tr("New branch from “{0}”", from.length > 30 ? from.slice(0, 10) : from) : tr("New branch"), placeholder: tr("Branch name"), hint: tr("The branch will be created and checked out (git checkout -b)."), ok: tr("Create"), action: "git.branchCreate", args: { from } });
  },
  "git.branchCreate": (cx, a) => {
    const name = (a.value ?? "").trim().replace(/\s+/g, "-");
    if (!name) return;
    return gitOp(repo(a), "Create Branch", ["checkout", "-b", name, ...(a.from ? [a.from] : [])], { success: tr("Branch “{0}” created", name) });
  },
  "git.branchCreateFromPick": async (cx, a) => pick(a, { title: tr("Create a branch from…"), source: "refs", action: "git.branchCreateAsk", args: { asFrom: true }, extra: { tags: true } }),
  "git.branchRenameAsk": async (cx, a) => ask(a, { title: tr("Rename the current branch"), value: repo(a).status?.branch ?? "", ok: tr("Rename"), action: "git.branchRename" }),
  "git.branchRename": (cx, a) => a.value?.trim() && gitOp(repo(a), "Rename Branch", ["branch", "-m", a.value.trim().replace(/\s+/g, "-")]),
  "git.branchDeletePick": async (cx, a) => pick(a, { title: tr("Delete a branch"), source: "local", action: "git.branchDelete" }),
  "git.branchDelete": (cx, a) => deleteBranch(cx, a),
  "git.mergePick": async (cx, a) => pick(a, { title: tr("Merge a branch into “{0}”", repo(a).status?.branch ?? "HEAD"), source: "refs", action: "git.merge" }),
  "git.merge": (cx, a) => gitOp(repo(a), "Merge", ["merge", "--no-edit", a.ref], { timeout: 120000, success: tr("Branch “{0}” merged", a.ref) }),
  "git.rebasePick": async (cx, a) => pick(a, { title: tr("Rebase “{0}” onto…", repo(a).status?.branch ?? "HEAD"), source: "refs", action: "git.rebase" }),
  "git.rebase": (cx, a) => gitOp(repo(a), "Rebase", ["rebase", a.ref], { timeout: 120000, success: tr("Rebase onto “{0}”: done", a.ref) }),
  "git.mergeAbort": (cx, a) => gitOp(repo(a), "Abort Merge", ["merge", "--abort"]),
  "git.rebaseAbort": (cx, a) => gitOp(repo(a), "Abort Rebase", ["rebase", "--abort"]),
  "git.rebaseContinue": (cx, a) => gitOp(repo(a), "Continue Rebase", ["rebase", "--continue"], { timeout: 120000 }),
  "git.cherryPickAbort": (cx, a) => gitOp(repo(a), "Abort Cherry-Pick", ["cherry-pick", "--abort"]),
  "git.undoCommitAsk": async (cx, a) => confirm(a, { title: tr("Undo the last commit?"), detail: tr("The commit will be undone (git reset --soft HEAD~1). Its changes stay staged and the message returns to the input field."), ok: tr("Undo Commit"), action: "git.undoCommit" }),
  "git.undoCommit": (cx, a) => undoCommit(cx, a),
  "git.stashAsk": async (cx, a) => ask(a, { title: a.untracked ? tr("Stash (including untracked)") : "Stash", placeholder: tr("Message (optional)"), ok: "Stash", action: "git.stash", args: { untracked: Boolean(a.untracked) } }),
  "git.stash": (cx, a) => stash(cx, a),
  "git.stashPop": (cx, a) => gitOp(repo(a), "Pop Stash", ["stash", "pop", ...(a.ref ? [a.ref] : [])], { success: tr("Stash applied and dropped") }),
  "git.stashApply": (cx, a) => gitOp(repo(a), "Apply Stash", ["stash", "apply", ...(a.ref ? [a.ref] : [])], { success: tr("Stash applied") }),
  "git.stashPopPick": async (cx, a) => pick(a, { title: "Pop Stash", source: "stashes", action: "git.stashPop" }),
  "git.stashApplyPick": async (cx, a) => pick(a, { title: "Apply Stash", source: "stashes", action: "git.stashApply" }),
  "git.stashDropPick": async (cx, a) => pick(a, { title: "Drop Stash", source: "stashes", action: "git.stashDropAsk" }),
  "git.stashDropAsk": async (cx, a) => confirm(a, { title: tr("Delete {0}?", a.ref), detail: a.label ?? "", ok: tr("Delete"), danger: true, action: "git.stashDrop", args: { ref: a.ref } }),
  "git.stashDrop": (cx, a) => gitOp(repo(a), "Drop Stash", ["stash", "drop", a.ref]),
  "git.tagCreateAsk": async (cx, a) => ask(a, { title: a.hash ? tr("New tag on {0}", a.hash.slice(0, 7)) : tr("New tag on HEAD"), placeholder: tr("Tag name"), ok: tr("Create"), action: "git.tagCreate", args: { hash: a.hash ?? null } }),
  "git.tagCreate": (cx, a) => a.value?.trim() && gitOp(repo(a), "Create Tag", ["tag", a.value.trim(), ...(a.hash ? [a.hash] : [])], { success: tr("Tag “{0}” created", a.value.trim()) }),
  "git.tagDeletePick": async (cx, a) => pick(a, { title: tr("Delete a tag"), source: "tags", action: "git.tagDelete" }),
  "git.tagDelete": (cx, a) => gitOp(repo(a), "Delete Tag", ["tag", "-d", a.ref]),
  "git.showCommit": async (cx, a) => openTab(a.space, { id: `commit:${a.on ?? ""}:${a.root}:${a.hash}`, kind: "commit", root: a.root, on: a.on ?? null, hash: a.hash, path: a.root, title: `${a.hash.slice(0, 7)} ${a.subject ?? ""}`.trim() }),
  // All incoming or outgoing changes at once: a commit view of a range.
  "git.showChanges": async (cx, a) => openTab(a.space, { id: `changes:${a.on ?? ""}:${a.root}:${a.parent}..${a.hash}`, kind: "commit", root: a.root, on: a.on ?? null, hash: a.hash, parent: a.parent, range: a.range, path: a.root, title: a.title }),
  "change.diff": async (cx, a) => openDiff(a),
  "fs.newFileAsk": async (cx, a) => ask(a, { title: tr("New file"), placeholder: tr("name.extension (folders work too: src/new.ts)"), hint: tr("In folder: {0}", relPath(a.root, a.dir) || baseName(a.root)), ok: tr("Create"), action: "fs.newFile", args: { dir: a.dir } }),
  "fs.newFile": (cx, a) => newEntry(cx, a, false),
  "fs.newFolderAsk": async (cx, a) => ask(a, { title: tr("New folder"), placeholder: tr("folder name"), hint: tr("In folder: {0}", relPath(a.root, a.dir) || baseName(a.root)), ok: tr("Create"), action: "fs.newFolder", args: { dir: a.dir } }),
  "fs.newFolder": (cx, a) => newEntry(cx, a, true),
  "fs.renameAsk": async (cx, a) => ask(a, { title: tr("Rename"), value: baseName(a.path), ok: tr("Rename"), action: "fs.rename", args: { path: a.path } }),
  "fs.rename": (cx, a) => rename(cx, a),
  "fs.deleteAsk": async (cx, a) => confirm(a, { title: tr("Delete “{0}”?", baseName(a.path)), detail: !a.on ? tr("The file will be moved to the trash.") : tr("The file will be deleted permanently."), ok: tr("Delete"), danger: true, action: "fs.delete", args: { path: a.path } }),
  "fs.delete": async (cx, a) => { await removePaths(repoAt(a.root, a.on), [a.path], a); markDirty(repoAt(a.root, a.on)); poke("explorer-refresh"); },
  "fs.deleteForever": async (cx, a) => { await deleteForever(repoAt(a.root, a.on), a.paths ?? []); markDirty(repoAt(a.root, a.on)); poke("explorer-refresh"); },
  "fs.copyPath": async (cx, a) => cx.write_to_clipboard(shownPath(a.path, a.on)),
  "fs.copyRelative": async (cx, a) => cx.write_to_clipboard(shownPath(relPath(a.root, a.path), a.on)),
  "fs.reveal": (cx, a) => reveal(a),
  "fs.openTerminal": async (cx, a) => { showTerminal(); run("tab.new", { folder: shownPath(a.dir ?? dirName(a.path), a.on), space: a.space }); },
  "fs.insertPath": (cx, a) => insertPath(cx, a),
  "search.find": async (cx, a) => { showSide("search"); poke("search", { query: a.query ?? "", include: a.include }); },
  "fs.findInFolder": async (cx, a) => { showSide("search"); poke("search", { include: (relPath(a.root, a.path) || ".") + "/**" }); },
  "fs.open": async (cx, a) => openFile({ space: a.space, root: a.root, on: a.on }, a.path, { reveal: a.line ? { line: a.line, col: a.col ?? 1 } : null }),
  "editor.quickOpen": async (cx, a) => pick(a, { title: tr("Name — files   ·   > — commands   ·   @ — agents and tabs"), source: "files", placeholder: tr("File name (matches any part of the path)"), action: "fs.open", extra: { modes: true } }),
  "search.replaceAll": (cx, a) => replaceAll(cx, a),
  "view.terminal": async () => showTerminal(),
  "view.tab": async (cx, a) => { showTerminal(); run("tab.select", { id: a.tab }); },
  "tab.closeAsk": async (cx, a) => confirm(a, { title: tr("Close “{0}”?", a.name), detail: a.status === "done" ? tr("The agent has finished, but you haven't seen its answer yet.") : tr("The agent is still busy: its work will be interrupted."), ok: tr("Close Tab"), danger: true, action: "tab.close", args: { tab: a.tab } }),
  "tab.close": async (cx, a) => run("tab.close", { id: a.tab }),
  "tab.closeFinishedAsk": async (cx, a) => {
    const tabs = closable(a.space), all = panes(), more = tabs.length - 10;
    if (!tabs.length) return;
    const names = tabs.slice(0, 10).map((tab) => tr("“{0}”", tabLabel(tab, leadPane(tab, all)))).join(", ") + (more > 0 ? tr(" and {0} more", more) : "");
    confirm(a, { title: tr("Close finished tabs ({0})?", tabs.length), detail: tr("Their terminals will be closed: {0}.", names), ok: tr("Close All"), danger: true, action: "tab.closeFinished", args: { tabs: tabs.map((tab) => tab.id) } });
  },
  // Only those the dialog named, and only while they still rest.
  "tab.closeFinished": async (cx, a) => { for (const tab of closable(a.space)) if (a.tabs.includes(tab.id)) run("tab.close", { id: tab.id }); },
  "agent.next": async () => nextWaiting(),
  "agent.remark": (cx, a) => remark(cx, a),
  "agent.pick": async (cx, a) => pick(a, { title: tr("Who gets the remark"), source: "agents", placeholder: tr("Tab or space name"), action: "agent.picked" }),
  "agent.picked": async (cx, a) => poke("editor-cmd", { cmd: "remark-to", id: a.terminal, space: a.space }),
  "editor.cmd": async (cx, a) => poke("editor-cmd", { cmd: a.cmd, id: a.id, space: a.space }),
  "editor.reveal": async (cx, a) => { showSide("explorer"); poke("explorer-reveal", { path: a.path, root: a.root }); },
  "editor.openChanges": async (cx, a) => {
    const r = repo(a), rel = relPath(r.root, a.path), f = r.status?.files.find((x) => x.path === rel);
    openDiff({ ...a, root: r.root, rel, staged: false, untracked: Boolean(f?.untracked), preview: false });
  },
};

// ---------------------------------------------------------------- menus

export function menuItems(menu, a) {
  const r = a.root ? repoAt(a.root, a.on) : null;
  const st = r?.status;
  const I = (label, action, args = {}, extra = {}) => ({ label, action, args: { ...a, ...args }, ...extra });
  switch (menu) {
    case "scm": {
      const S = (label, submenu) => ({ label, submenu });
      const branchExtra = [
        ...(r?.state === "merge" ? ["-", I("Abort Merge", "git.mergeAbort", {}, { danger: true })] : []),
        ...(r?.state === "rebase" ? ["-", I("Continue Rebase", "git.rebaseContinue"), I("Abort Rebase", "git.rebaseAbort", {}, { danger: true })] : []),
        ...(r?.state === "cherry-pick" ? ["-", I("Abort Cherry-Pick", "git.cherryPickAbort", {}, { danger: true })] : []),
      ];
      return [
        I("Pull", "git.pull"), I("Push", "git.push"), I("Sync", "git.sync"), I("Fetch", "git.fetch"),
        "-",
        I("Checkout to…", "git.checkoutPick"),
        "-",
        S("Commit", [
          I("Commit", "git.commit", { mode: "smart" }), I("Commit Staged", "git.commit", { mode: "staged" }), I("Commit All", "git.commit", { mode: "all" }),
          I("Commit (Amend)", "git.commit", { mode: "amend" }), I("Commit & Push", "git.commit", { mode: "smart", then: "push" }), I("Commit & Sync", "git.commit", { mode: "smart", then: "sync" }),
          "-", I("Undo Last Commit", "git.undoCommitAsk"),
        ]),
        S("Changes", [I("Stage All Changes", "git.stageAll"), I("Unstage All Changes", "git.unstageAll"), I("Discard All Changes…", "git.discardAllAsk", {}, { danger: true })]),
        S("Pull, Push", [
          I("Sync", "git.sync"), "-", I("Pull", "git.pull"), I("Pull (Rebase)", "git.pullRebase"), "-",
          I("Push", "git.push"), I("Force Push…", "git.pushForceAsk", {}, { danger: true }), "-",
          I("Fetch", "git.fetch"), I("Fetch (Prune)", "git.fetchPrune"), I("Fetch From All Remotes", "git.fetchAll"),
        ]),
        S("Branch", [
          I("Merge Branch…", "git.mergePick"), I("Rebase Branch…", "git.rebasePick"), "-",
          I("Create Branch…", "git.branchCreateAsk"), I("Create Branch From…", "git.branchCreateFromPick"), "-",
          I("Rename Branch…", "git.branchRenameAsk"), I("Delete Branch…", "git.branchDeletePick"), "-", I("Publish Branch", "git.publish"),
          ...branchExtra,
        ]),
        S("Stash", [
          I("Stash", "git.stashAsk"), I("Stash (Include Untracked)", "git.stashAsk", { untracked: true }), "-",
          I("Apply Latest Stash", "git.stashApply"), I("Apply Stash…", "git.stashApplyPick"), "-",
          I("Pop Latest Stash", "git.stashPop"), I("Pop Stash…", "git.stashPopPick"), "-", I("Drop Stash…", "git.stashDropPick", {}, { danger: true }),
        ]),
        S("Tags", [I("Create Tag…", "git.tagCreateAsk"), I("Delete Tag…", "git.tagDeletePick"), "-", I("Push Tags", "git.pushTags")]),
        ...(branchExtra.length ? branchExtra : []),
      ];
    }
    case "commit": return [
      I("Commit", "git.commit", { mode: "smart" }), I("Commit (Amend)", "git.commit", { mode: "amend" }),
      I("Commit & Push", "git.commit", { mode: "smart", then: "push" }), I("Commit & Sync", "git.commit", { mode: "smart", then: "sync" }),
    ];
    case "explorer-item": {
      const dir = a.dir ? a.path : dirName(a.path);
      return [
        ...(!a.dir ? [I(tr("Open"), "fs.open"), "-"] : []),
        I(tr("New File…"), "fs.newFileAsk", { dir }), I(tr("New Folder…"), "fs.newFolderAsk", { dir }),
        ...(a.dir ? [I(tr("Find in Folder…"), "fs.findInFolder")] : []),
        "-",
        I(tr("Insert Path into Terminal"), "fs.insertPath"), I(tr("Open Terminal Here"), "fs.openTerminal", { dir }),
        I(tr("Reveal in File Manager"), "fs.reveal", { dir }),
        "-",
        I(tr("Copy Path"), "fs.copyPath"), I(tr("Copy Relative Path"), "fs.copyRelative"),
        "-",
        I(tr("Rename…"), "fs.renameAsk"), I(tr("Delete"), "fs.deleteAsk", {}, { danger: true }),
      ];
    }
    case "explorer": return [
      I(tr("New File…"), "fs.newFileAsk", { dir: a.root }), I(tr("New Folder…"), "fs.newFolderAsk", { dir: a.root }),
      I(tr("Go to File…"), "editor.quickOpen"),
      "-",
      I(tr("Open Terminal in Root"), "fs.openTerminal", { dir: a.root }), I(tr("Reveal in File Manager"), "fs.reveal", { dir: a.root }),
      I(tr("Copy Path"), "fs.copyPath", { path: a.root }),
    ];
    case "change": return [
      I(tr("Open Changes"), "change.diff"), I(tr("Open File"), "fs.open"),
      "-",
      ...(a.staged ? [I("Unstage", "git.unstage", { paths: [a.rel] })] : [I("Stage", "git.stage", { paths: [a.rel] })]),
      ...(!a.staged ? [I(tr("Discard Changes…"), "git.discardAsk", a.untracked ? { untracked: [a.rel] } : { tracked: [a.rel] }, { danger: true })] : []),
      "-",
      I(tr("Insert Path into Terminal"), "fs.insertPath"), I(tr("Copy Path"), "fs.copyPath"), I(tr("Copy Relative Path"), "fs.copyRelative"),
    ];
    case "editor-tab": {
      const E = (label, cmd, extra = {}) => I(label, "editor.cmd", { cmd }, extra);
      const file = a.kind === "file", diff = a.kind === "diff";
      return [
        E(tr("Close"), "close"), E(tr("Close Others"), "closeOthers"), E(tr("Close to the Right"), "closeRight"), E(tr("Close Saved"), "closeSaved"), E(tr("Close All"), "closeAll"),
        "-",
        ...(file ? [E(tr("Save"), "save"), E(tr("Save All"), "saveAll"), E(tr("Revert to Disk Version"), "revert"), E(tr("Pin Tab"), "pin"), "-"] : []),
        ...(file && r ? [I(tr("Open Changes"), "editor.openChanges")] : []),
        ...(diff ? [I(tr("Open File"), "fs.open")] : []),
        ...(file || diff ? [I(tr("Reveal in Explorer"), "editor.reveal"), I(tr("Insert Path into Terminal"), "fs.insertPath"), I(tr("Copy Path"), "fs.copyPath"), I(tr("Copy Relative Path"), "fs.copyRelative")] : []),
      ];
    }
    case "graph": return [
      I(tr("Open Changes"), "git.showCommit"),
      "-",
      I("Checkout (detached)", "git.checkout", { ref: a.hash, kind: "commit" }),
      I(tr("Create Branch from Here…"), "git.branchCreateAsk", { from: a.hash }), I(tr("Create Tag…"), "git.tagCreateAsk"),
      I("Cherry Pick…", "git.cherryPickAsk"),
      "-",
      I(tr("Copy Hash"), "fs.copyPath", { path: a.hash }), I(tr("Copy Message"), "git.copyMessage"),
    ];
    case "graph-changes": return [I(tr("Open Changes"), "git.showChanges")];
    case "graph-file": return [
      I(tr("Open Changes"), "change.diff", { preview: false }), I(tr("Open File"), "fs.open"),
      "-",
      I(tr("Insert Path into Terminal"), "fs.insertPath"), I(tr("Copy Path"), "fs.copyPath"), I(tr("Copy Relative Path"), "fs.copyRelative"),
    ];
    case "graph-more": {
      const tree = graphPrefs().view === "tree";
      return [I("View as List", "graph.view", { view: "list" }, { checked: !tree }), I("View as Tree", "graph.view", { view: "tree" }, { checked: tree })];
    }
    default: return [];
  }
}
