// Shared by every part of the VSCode layout: where we are, the repo and its git
// status, listings, file kinds, the open editors, and a queue for work that must
// outlive a popup.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  spaces, panes, agents, focused, exec, theme, settings, window, shared, setShared, run, layout,
  notify, watchFolder, props, checking, readTextFile,
} from "herdr";
import { tr } from "./i18n.js";
import { normPath, winPath, isAbsPath, samePath, under, baseName, dirName, joinPath, relPath, psQuote, psList, psError, psChunks } from "./paths.js";

export { normPath, winPath, isAbsPath, samePath, under, baseName, dirName, joinPath, relPath, psQuote, psList, psChunks };

export const ROOT = "mods/vscode";
// VSCode's own blue (Dark Modern): buttons, badges, the active view and tab.
export const BLUE = "#0078d4";
export const icon = (name, size = 16) => svg(`${ROOT}/icons/${name}.svg`).size(size).flex_none();

// ---------------------------------------------------------------- layout

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// The center is a row of two: the terminal (`main`) and the editor. One of them shows, or both
// when the person asked for them side by side (kept in shared("vscode.beside")).
export function center() {
  const tree = layout();
  const shows = (id) => { const node = findNode(tree, id); return Boolean(node) && !node.hidden; };
  return { terminal: shows("main"), editor: shows("editor") };
}
export const beside = () => Boolean(shared("vscode.beside"));
function setCenter(terminal, editor) {
  const now = center();
  // Together, so that the terminals are resized once.
  if (terminal !== now.terminal) run(terminal ? "layout.show" : "layout.hide", { id: "main" });
  if (editor !== now.editor) run(editor ? "layout.show" : "layout.hide", { id: "editor" });
}
export const showEditor = () => setCenter(beside(), true);
export const showTerminal = () => setCenter(true, beside() && center().editor);
export const hideEditor = () => setCenter(true, false);
export const toggleEditor = () => (center().editor ? hideEditor() : showEditor());
export function showBeside() {
  setShared("vscode.beside", true);
  setCenter(true, true);
}
export function toggleBeside() {
  const now = center();
  if (!now.terminal || !now.editor) { showBeside(); return; }
  setShared("vscode.beside", false);
  hideEditor();
}
export function sideState() {
  const side = findNode(layout(), "side");
  return { view: side?.active ?? "explorer", hidden: Boolean(side?.hidden), exists: Boolean(side) };
}
export function showSide(view) {
  const side = findNode(layout(), "side");
  if (!side) return;
  if (side.active !== view) run("layout.select", { stack: "side", child: view });
  if (side.hidden) run("layout.show", { id: "side" });
}
export function toggleSide(view) {
  const s = sideState();
  if (!s.exists) return;
  if (!s.hidden && s.view === view) run("layout.hide", { id: "side" });
  else showSide(view);
}

// A one-shot request every copy sees (focus the search box, say): a counter in shared state.
export function poke(name, value = {}) {
  setShared(`vscode.poke.${name}`, { ...value, n: Date.now() + Math.random() });
}
export const poked = (name) => shared(`vscode.poke.${name}`) ?? null;

// ---------------------------------------------------------------- redraws

// Module data (git status, listings) is not Herdr's live data: a change bumps
// this counter and each copy's timer redraws it once.
export const bus = { v: 0 };
export const bump = () => { bus.v++; };

// Work started from a popup must outlive the popup, so it runs in a layout copy.
const runner = { queue: [], owner: null };
export function enqueue(task) { runner.queue.push(task); }

function drain(cx) {
  while (runner.queue.length) {
    const task = runner.queue.shift();
    cx.spawn(async (cx) => {
      try { await task(cx); }
      catch (e) { notify({ title: "VSCode", body: clip(String(e?.message ?? e)), level: "error" }); }
      finally { bump(); }
    });
  }
}

// Every part calls this from init: redraw on module data, drive the repo, run queued work.
export function attach(part, view, cx, every = 350) {
  part.seen = -1;
  if (checking()) return;
  const overlay = Boolean(props()?.overlay);
  cx.timer.every(every, (cx) => {
    if (!overlay && (!runner.owner || runner.owner.closed)) runner.owner = view;
    if (runner.owner === view) drain(cx);
    if (!overlay && part.ws) drive(view, cx, repoOf(part.ws));
    part.tick?.(cx);
    if (part.seen !== bus.v) cx.notify();
  });
}

// ---------------------------------------------------------------- workspace

export function location() {
  const space = spaces().find((s) => s.active);
  if (!space) return null;
  const f = focused(), tab = space.tabs.find((t) => t.active);
  const all = panes();
  let pane = f?.pane ? all.find((p) => p.pane === f.pane) : null;
  if (!pane?.cwd || pane.tab !== tab?.id) pane = all.find((p) => p.tab === tab?.id && p.cwd) ?? pane;
  return { space: space.id, name: space.name, on: space.machine ?? null, cwd: normPath(pane?.cwd || space.folder || null), tab: tab?.id ?? null };
}

// ---------------------------------------------------------------- agents

// As the shipped tab strip: a tab Herdr named follows its agent's live title.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
export function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}
export const leadPane = (tab, all) => all.find((p) => p.tab === tab.id && p.program?.agent) ?? all.find((p) => p.tab === tab.id);

export function agentName(a) {
  const tab = spaces().find((s) => s.id === a.space)?.tabs.find((x) => x.id === a.tab);
  return tab ? tabLabel(tab, panes().find((p) => p.pane === a.pane)) : a.title;
}

// Agents that wait for the person, the longest waiting first: those that ask, then those that finished.
export function waiting() {
  const list = agents(), since = (a, b) => (a.since ?? 0) - (b.since ?? 0);
  return ["blocked", "done"].flatMap((status) => list.filter((a) => a.status === status).sort(since));
}

// Agents in the middle of something in this repository.
export function agentsAtWork(r) {
  const all = panes(), machine = new Map(spaces().map((s) => [s.id, s.machine ?? null]));
  return agents().filter((a) => (a.status === "working" || a.status === "blocked") && machine.get(a.space) === r.on
    && under(normPath(all.find((p) => p.pane === a.pane)?.cwd ?? null), r.root));
}

// ---------------------------------------------------------------- platform

// Linux, macOS, and Windows with WSL (Herdr's "This computer" is then the distro) run
// commands with sh, env and the Unix tools. Plain Windows has git and PowerShell instead.
// A remote machine is taken for Windows once it turns out to have no sh.
const winMachines = new Set();
export function onWindows(on) {
  if (!on) return window()?.platform === "windows" && !settings()?.wsl;
  return winMachines.has(on);
}
const noUnix = (e) => /cannot start (sh|env|rm)\b|program not found/i.test(String(e?.message ?? e));

export async function either(on, unix, windows) {
  if (onWindows(on)) return windows();
  try { return await unix(); }
  catch (e) {
    if (!on || !noUnix(e)) throw e;
    winMachines.add(on);
    return windows();
  }
}

// Windows PowerShell 5.1 is on every Windows. Our scripts hold no double quote: powershell.exe
// reads those on its command line itself.
export async function powershell(script, { on = null, timeout = 30000 } = {}) {
  if (script.includes('"')) throw new Error(tr("PowerShell: the character \" is not allowed in a path"));
  const res = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ProgressPreference = 'SilentlyContinue'; " + script], { on, timeout });
  return { ...res, stderr: psError(res.stderr) };
}

// A path as the machine's own programs and people write it: C:\proj on Windows.
export const shownPath = (p, on) => (onWindows(on) && typeof p === "string" ? p.replace(/\//g, "\\") : p);

const roots = new Map(), lastRoot = new Map();
export function forgetRoots() { roots.clear(); bump(); }

// The workspace: the active space, and the repo (or folder) its focused terminal is in.
export function workspace(cx) {
  const loc = location();
  if (!loc) return null;
  if (!loc.cwd) return { ...loc, root: null, git: false };
  const key = JSON.stringify([loc.on, loc.cwd]);
  let r = roots.get(key);
  const now = Date.now();
  if (!r) { r = { root: null, git: false, at: 0, pending: 0 }; roots.set(key, r); }
  const stale = now - r.at > 30000 && !(r.pending && now - r.pending < 15000);
  if (stale && !checking()) {
    r.pending = now; r.at = now;
    cx.spawn(async () => {
      let root = loc.cwd, git = false;
      try {
        const out = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on, timeout: 10000 });
        if (out.code === 0 && out.stdout.trim()) { root = normPath(out.stdout.trim()); git = true; }
      } catch {}
      const changed = r.root !== root || r.git !== git;
      r.root = root; r.git = git; r.pending = 0; r.at = Date.now();
      if (changed) bump();
    });
  }
  if (r.root) lastRoot.set(loc.space, { root: r.root, git: r.git, on: loc.on });
  // While a new folder resolves, keep showing the repo it is in.
  const prev = lastRoot.get(loc.space);
  const fallback = !r.root && prev && prev.on === loc.on && under(loc.cwd, prev.root) ? prev : null;
  return { ...loc, root: r.root ?? fallback?.root ?? null, git: r.root ? r.git : fallback?.git ?? false };
}

export const clip = (s, n = 600) => { s = String(s ?? "").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };

// ---------------------------------------------------------------- git

export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const repos = new Map();

export function repoOf(ws) {
  if (!ws?.root || !ws.git) return null;
  return repoAt(ws.root, ws.on);
}

export function repoAt(root, on) {
  const key = JSON.stringify([on ?? null, root]);
  let r = repos.get(key);
  if (!r) {
    r = { key, root, on: on ?? null, status: null, error: null, dirty: true, at: 0, scanning: 0, last: 0, cost: 0,
      fs: 0, changes: [], watch: null, watchBroken: false, graph: null, graphDirty: true, graphAt: 0, graphLoading: 0, state: null };
    repos.set(key, r);
  }
  return r;
}

// Paths changed since a watcher counter value, or null when everything may have (too old, or the root).
export function changedSince(r, fs) {
  if (!r || fs === undefined || fs === null) return null;
  const batches = r.changes.filter((b) => b.fs > fs);
  if (!batches.length) return new Set();
  if (batches[0].fs !== fs + 1) return null;
  const out = new Set();
  for (const b of batches) for (const p of b.paths) { if (samePath(p, r.root)) return null; out.add(p); }
  return out;
}

// How the graph shows: its files as a "list" or a "tree", and per repo which refs: "auto", "all" or full ref names.
export const graphPrefs = () => shared("vscode.graph") ?? {};
export const graphFilter = (r) => graphPrefs().refs?.[r.key] ?? "auto";
export const setGraphPrefs = (next) => setShared("vscode.graph", { ...graphPrefs(), ...next });

export function markDirty(r) { if (r) { r.dirty = true; r.graphDirty = true; bump(); } }

// Keep the shown repo fresh: rescan when its files change, else every 10 s while the window is used.
export function drive(view, cx, r) {
  if (!r) return;
  const now = Date.now();
  if (r.scanning && now - r.scanning > 60000) r.scanning = 0;
  if (r.graphLoading && now - r.graphLoading > 60000) r.graphLoading = 0;
  const active = window()?.active !== false;
  const due = r.dirty || !r.at || (active && now - r.at > 10000);
  if (due && !r.scanning && now - r.last >= Math.min(8000, 250 + r.cost * 3)) scanStatus(r, cx);
  if (!r.on && !r.watchBroken && (!r.watch || r.watch.done || r.watch.owner.closed)) watchRepo(view, cx, r);
  for (const other of repos.values()) {
    if (other !== r && other.watch) { other.watch.pending?.cancel?.(); other.watch = null; }
  }
}

function scanStatus(r, cx) {
  r.scanning = Date.now(); r.last = r.scanning; r.dirty = false;
  cx.spawn(async () => {
    const started = Date.now();
    try {
      const res = await exec("git", [...READ, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--ignored=matching", "--no-renames"],
        { cwd: r.root, on: r.on, timeout: 60000 });
      if (res.code !== 0) throw new Error(res.stderr || "git status failed");
      const before = r.status;
      r.status = parseStatus(res.stdout);
      r.error = null;
      if (!before || before.oid !== r.status.oid || before.ahead !== r.status.ahead || before.behind !== r.status.behind || before.upstream !== r.status.upstream) r.graphDirty = true;
      r.state = await repoState(r);
    } catch (e) {
      r.error = clip(String(e?.message ?? e), 300);
    } finally {
      r.cost = Date.now() - started; r.scanning = 0; r.at = Date.now();
      bump();
    }
  });
}

// A merge, rebase or cherry-pick under way: Git keeps these files only meanwhile.
const STATE_FILES = ["MERGE_HEAD", "rebase-merge/head-name", "rebase-apply/head-name", "CHERRY_PICK_HEAD"];
async function repoState(r) {
  const res = await exec("git", ["rev-parse", ...STATE_FILES.flatMap((f) => ["--git-path", f])], { cwd: r.root, on: r.on, timeout: 10000 }).catch(() => null);
  if (res?.code !== 0) return null;
  const files = res.stdout.split(/\r?\n/).filter(Boolean).map((p) => { const n = normPath(p); return isAbsPath(n) ? n : joinPath(r.root, n); });
  if (files.length !== STATE_FILES.length) return null;
  const has = await Promise.all(files.map((f) => readTextFile(f, { on: r.on }).then((t) => t !== null, () => false)));
  return has[0] ? "merge" : has[1] || has[2] ? "rebase" : has[3] ? "cherry-pick" : null;
}

function watchRepo(view, cx, r) {
  const w = { owner: view, done: false, pending: null };
  r.watch = w;
  cx.spawn(async () => {
    try {
      while (r.watch === w && !view.closed) {
        w.pending = watchFolder(r.root);
        const paths = await w.pending;
        if (r.watch !== w) break;
        if (paths.length) {
          r.dirty = true; r.fs++;
          r.changes.push({ fs: r.fs, paths: paths.length > 500 ? [r.root] : paths.map(normPath) });
          if (r.changes.length > 30) r.changes.shift();
          bump();
        }
      }
    } catch {
      r.watchBroken = true;
    } finally {
      w.done = true;
    }
  });
}

export function parseStatus(out) {
  const s = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, files: [], ignored: [] };
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    if (e.startsWith("# ")) {
      const [k, ...v] = e.slice(2).split(" ");
      if (k === "branch.oid") s.oid = v[0] === "(initial)" ? null : v[0];
      else if (k === "branch.head") s.branch = v[0] === "(detached)" ? null : v.join(" ");
      else if (k === "branch.upstream") s.upstream = v.join(" ");
      else if (k === "branch.ab") { s.ahead = Math.abs(parseInt(v[0], 10)) || 0; s.behind = Math.abs(parseInt(v[1], 10)) || 0; }
      continue;
    }
    const type = e[0];
    if (type === "1") {
      const f = e.split(" ");
      s.files.push({ x: f[1][0], y: f[1][1], path: f.slice(8).join(" ") });
    } else if (type === "2") {
      const f = e.split(" ");
      s.files.push({ x: f[1][0], y: f[1][1], path: f.slice(9).join(" "), orig: parts[i + 1] });
      i++;
    } else if (type === "u") {
      const f = e.split(" ");
      s.files.push({ x: "U", y: "U", xy: f[1], path: f.slice(10).join(" "), conflict: true });
    } else if (type === "?") {
      s.files.push({ x: "?", y: "?", path: e.slice(2), untracked: true });
    } else if (type === "!") {
      s.ignored.push(e.slice(2).replace(/\/$/, ""));
    }
  }
  return s;
}

// What a changed file is, as VSCode letters it.
export function letterOf(f, side) {
  if (f.conflict) return "C";
  if (f.untracked) return "U";
  const c = side === "index" ? f.x : side === "tree" ? f.y : (f.y !== "." ? f.y : f.x);
  if (c === "A") return "A";
  if (c === "D") return "D";
  if (c === "R") return "R";
  if (c === "T") return "T";
  return "M";
}

const RANK = { I: 0, M: 1, T: 1, R: 2, A: 2, U: 2, D: 3, C: 4 };

// Per path and per folder decorations for the explorer, computed once per scan.
export function decorations(st) {
  if (!st) return null;
  if (st._deco) return st._deco;
  const files = new Map(), dirs = new Map();
  for (const f of st.files) {
    const k = letterOf(f);
    files.set(f.path, k);
    let i = f.path.lastIndexOf("/");
    while (i > 0) {
      const d = f.path.slice(0, i);
      const prev = dirs.get(d);
      if (!prev || RANK[k] > RANK[prev]) dirs.set(d, k);
      i = d.lastIndexOf("/");
    }
  }
  st._deco = { files, dirs, ignored: new Set(st.ignored) };
  return st._deco;
}

export function isIgnored(deco, path) {
  if (!deco || !deco.ignored.size) return false;
  let p = path;
  for (;;) {
    if (deco.ignored.has(p)) return true;
    const i = p.lastIndexOf("/");
    if (i <= 0) return false;
    p = p.slice(0, i);
  }
}

export const isDark = () => settings()?.dark !== false;

export function gitColor(k) {
  const d = isDark();
  switch (k) {
    case "M": case "T": return d ? "#e2c08d" : "#895503";
    case "A": case "U": case "R": return d ? "#73c991" : "#587c0c";
    case "D": return d ? "#c74e39" : "#ad0707";
    case "C": return d ? "#e4676b" : "#ad0707";
    case "I": return d ? "#8c8c8c" : "#8e8e90";
    default: return theme().foreground;
  }
}

// Network and history commands never ask on a terminal or open an editor.
// Windows has no env: the editor is set for the command instead, and Git Credential Manager
// asks for a login in its own window.
export function gitRun(r, args, timeout = 30000) {
  const opts = { cwd: r.root, on: r.on, timeout };
  return either(r.on,
    () => exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_EDITOR=true", "GIT_MERGE_AUTOEDIT=no", "git", ...args], opts),
    () => exec("git", ["-c", "core.editor=true", ...args], opts));
}

export const ops = new Set();

// One git command the person asked for: a spinner while it runs, a toast if it fails.
export async function gitOp(r, label, args, { timeout = 30000, success = null, refresh = true, quiet = false } = {}) {
  const op = { label, since: Date.now() };
  ops.add(op); bump();
  try {
    const res = await gitRun(r, args, timeout);
    if (res.code !== 0) {
      if (!quiet) notify({ title: `Git: ${label}`, body: clip(res.stderr || res.stdout || `exit ${res.code}`), level: "error", timeout: 15000 });
      return quiet ? res : null;
    }
    if (success) notify({ title: success, level: "success", timeout: 3500 });
    return res;
  } catch (e) {
    if (!quiet) notify({ title: `Git: ${label}`, body: clip(String(e?.message ?? e)), level: "error", timeout: 15000 });
    return null;
  } finally {
    ops.delete(op);
    if (refresh) markDirty(r);
    else bump();
  }
}

// ---------------------------------------------------------------- files

const PER_FOLDER = 2000;

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const sorted = (list) => list.sort((a, b) => Number(b.dir) - Number(a.dir) || byName(a, b));
const asArray = (x) => (Array.isArray(x) ? x : Array.isArray(x?.value) ? x.value : x == null ? [] : [x]);

async function listUnix(path, on) {
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt ' + PER_FOLDER + ' ] && break; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "vscode", path], { on, timeout: 15000 });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return sorted(out);
}

// Windows: one PowerShell for every folder asked (it takes a while to start). As Herdr's Files
// panel does it: a link counts as a folder when its target is one; OneDrive's folders are folders.
async function listWindows(paths, on, each) {
  let i = 0;
  for (const group of psChunks(paths.map(winPath))) {
    const res = await powershell("$out = @(foreach ($p in " + psList(group) + ") { try { $items = @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First " + (PER_FOLDER + 1) +
      " | ForEach-Object { @{ name = $_.Name; dir = [bool]($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0]))))) } }); @{ ok = $true; items = $items } }" +
      " catch { @{ ok = $false; error = $_.Exception.Message } } }); ConvertTo-Json -InputObject $out -Compress -Depth 6", { on, timeout: 30000 });
    if (res.code !== 0) throw new Error(res.stderr || "Cannot list this folder");
    const list = asArray(JSON.parse(res.stdout || "[]"));
    for (let k = 0; k < group.length; k++, i++) {
      const x = list[k];
      if (each(i, x?.ok ? { entries: sorted(asArray(x.items).map((e) => ({ name: String(e.name), dir: Boolean(e.dir) }))) } : { error: x?.error || "Cannot list this folder" }) === false) return;
    }
  }
}

// Lists folders in order; each(i, { entries } | { error }) as each one arrives, and false stops.
export async function listFolders(paths, on, each) {
  await either(on, async () => {
    for (let i = 0; i < paths.length; i++) {
      let res;
      try { res = { entries: await listUnix(paths[i], on) }; }
      catch (e) {
        if (on && noUnix(e)) throw e;
        res = { error: String(e?.message ?? e) };
      }
      if (each(i, res) === false) return;
    }
  }, () => listWindows(paths, on, each));
}

export async function listDirectory(path, on) {
  let out = null;
  await listFolders([path], on, (_i, res) => { out = res; });
  if (!out || out.error) throw new Error(out?.error || "Cannot list this folder");
  return out.entries;
}

// Seti-like file icons: a glyph or a small picture in the file type's color.
const BY_EXT = {
  md: ["M↓", "#519aba"], mdx: ["M↓", "#519aba"], markdown: ["M↓", "#519aba"],
  json: ["{}", "#cbcb41"], jsonc: ["{}", "#cbcb41"], json5: ["{}", "#cbcb41"],
  ts: ["TS", "#519aba"], mts: ["TS", "#519aba"], cts: ["TS", "#519aba"], tsx: ["⚛", "#519aba"], jsx: ["⚛", "#519aba"],
  js: ["JS", "#cbcb41"], mjs: ["JS", "#cbcb41"], cjs: ["JS", "#cbcb41"],
  vue: ["V", "#8dc149"], svelte: ["S", "#e37933"],
  go: ["GO", "#519aba"], mod: ["GO", "#e37933"], sum: ["GO", "#6d8086"],
  py: ["PY", "#519aba"], pyi: ["PY", "#519aba"], ipynb: ["PY", "#e37933"],
  rs: ["RS", "#dea584"], java: ["J", "#cc3e44"], kt: ["K", "#a074c4"], rb: ["RB", "#cc3e44"], php: ["P", "#a074c4"],
  c: ["C", "#519aba"], h: ["H", "#a074c4"], cc: ["C+", "#519aba"], cpp: ["C+", "#519aba"], hpp: ["H", "#a074c4"],
  cs: ["C#", "#8dc149"], swift: ["S", "#e37933"], lua: ["L", "#519aba"], dart: ["D", "#519aba"], ex: ["EX", "#a074c4"], exs: ["EX", "#a074c4"],
  sql: ["DB", "#f55385"], graphql: ["◈", "#f55385"], gql: ["◈", "#f55385"], proto: ["P", "#519aba"],
  html: ["<>", "#e37933"], htm: ["<>", "#e37933"], xml: ["<>", "#e37933"], svg: ["◇", "#a074c4"],
  css: ["#", "#519aba"], scss: ["#", "#f55385"], sass: ["#", "#f55385"], less: ["#", "#519aba"],
  yml: ["!", "#a074c4"], yaml: ["!", "#a074c4"], toml: ["⚙", "#6d8086"], ini: ["⚙", "#6d8086"], conf: ["⚙", "#6d8086"], cfg: ["⚙", "#6d8086"], env: ["⚙", "#cbcb41"],
  sh: [">_", "#8dc149"], bash: [">_", "#8dc149"], zsh: [">_", "#8dc149"], fish: [">_", "#8dc149"], ps1: [">_", "#519aba"],
  txt: ["≡", "#6d8086"], log: ["≡", "#6d8086"], csv: ["≡", "#8dc149"], tsv: ["≡", "#8dc149"], pdf: ["P", "#cc3e44"],
  lock: ["lock", "#6d8086"], bak: ["≡", "#6d8086"],
  png: ["image", "#a074c4"], jpg: ["image", "#a074c4"], jpeg: ["image", "#a074c4"], gif: ["image", "#a074c4"], webp: ["image", "#a074c4"], ico: ["image", "#a074c4"], bmp: ["image", "#a074c4"],
};
const PICTURES = new Set(["lock", "image", "git", "docker", "file"]);

export function fileKind(name) {
  const n = name.toLowerCase();
  if (n === "dockerfile" || n.startsWith("dockerfile.") || n.startsWith("docker-compose") || n === ".dockerignore" || n.endsWith(".dockerfile")) return ["docker", "#519aba"];
  if (n.startsWith(".git") && !n.includes("/")) return ["git", "#e37933"];
  if (n === "makefile" || n === "gnumakefile") return ["M", "#e37933"];
  if (n === "license" || n.startsWith("license.") || n === "licence") return ["≡", "#cbcb41"];
  if (n === "package-lock.json" || n === "yarn.lock" || n === "pnpm-lock.yaml" || n === "go.sum" || n === "cargo.lock") return ["lock", "#6d8086"];
  if (n.startsWith(".env")) return ["⚙", "#cbcb41"];
  if (n.endsWith(".d.ts")) return ["TS", "#6d8086"];
  const ext = n.includes(".") ? n.split(".").pop() : "";
  return BY_EXT[ext] ?? ["file", isDark() ? "#8a8f98" : "#6d8086"];
}

export function fileIcon(name, size = 16) {
  const [glyph, color] = fileKind(name);
  const box = div().w(size).h(size).flex_none().flex().items_center().justify_center().text_color(color);
  if (PICTURES.has(glyph)) return box.child(icon(glyph, Math.round(size * 0.86)).text_color(color));
  const scale = glyph === "{}" ? 0.74 : glyph === ">_" || glyph === "<>" ? 0.62 : glyph.length > 1 ? 0.56 : 0.78;
  return box.text_size(size * scale).font_bold().line_height(`${size}px`).child(glyph);
}

const LANGS = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", js: "js",
  py: "python", pyi: "python", rs: "rust", rb: "ruby", sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  yml: "yaml", yaml: "yaml", toml: "yaml", md: "markdown", mdx: "markdown", markdown: "markdown",
  json: "json", jsonc: "json", json5: "json", html: "html", htm: "html", vue: "html", svelte: "html", xml: "html", svg: "html",
  css: "css", scss: "css", less: "css", sql: "sql", lua: "lua", c: "cpp", h: "cpp", cc: "cpp", cpp: "cpp", hpp: "cpp",
  java: "java", scala: "scala", proto: "proto", go: "go", kt: "kotlin", swift: "swift",
};
const LANG_NAMES = {
  ts: "TypeScript", tsx: "TypeScript JSX", js: "JavaScript", jsx: "JavaScript JSX", mjs: "JavaScript", cjs: "JavaScript",
  py: "Python", rs: "Rust", rb: "Ruby", sh: "Shell Script", bash: "Shell Script", zsh: "Shell Script", go: "Go",
  yml: "YAML", yaml: "YAML", toml: "TOML", md: "Markdown", mdx: "MDX", json: "JSON", jsonc: "JSON with Comments",
  html: "HTML", vue: "Vue", css: "CSS", scss: "SCSS", sql: "SQL", lua: "Lua", c: "C", h: "C", cpp: "C++", java: "Java",
  kt: "Kotlin", swift: "Swift", xml: "XML", svg: "XML", txt: "Plain Text", proto: "Protocol Buffers", dockerfile: "Dockerfile",
};
export function language(name) {
  const n = name.toLowerCase();
  if (n === "dockerfile" || n.startsWith("dockerfile.")) return { id: "bash", name: "Dockerfile" };
  if (n === "makefile") return { id: "make", name: "Makefile" };
  const ext = n.includes(".") ? n.split(".").pop() : "";
  return { id: LANGS[ext] ?? (ext || "text"), name: LANG_NAMES[ext] ?? (ext ? ext.toUpperCase() : "Plain Text"), ext };
}

// VSCode's Dark+/Light+ token colors.
export function syntaxColors() {
  return isDark()
    ? { keyword: "#569cd6", string: "#ce9178", comment: "#6a9955", function: "#dcdcaa", type: "#4ec9b0", number: "#b5cea8",
        constant: "#4fc1ff", variable: "#9cdcfe", operator: "#d4d4d4", punctuation: "#d4d4d4", boolean: "#569cd6", "string.escape": "#d7ba7d",
        heading: "#569cd6", strong: "#569cd6", code: "#ce9178", quote: "#6a9955", list: "#6796e6", link: "#4daafc" }
    : { keyword: "#0000ff", string: "#a31515", comment: "#008000", function: "#795e26", type: "#267f99", number: "#098658",
        constant: "#0070c1", variable: "#001080", operator: "#000000", punctuation: "#000000", boolean: "#0000ff", "string.escape": "#ee0000",
        heading: "#800000", strong: "#000080", code: "#a31515", quote: "#008000", list: "#0451a5", link: "#0451a5" };
}

// ---------------------------------------------------------------- open editors

// Per space: { tabs: [{ id, kind, path, root, on, title, preview, staged, hash, reveal }], active }.
const EDITORS = "vscode.editors";
export const allEditors = () => (shared(EDITORS) ?? {});
export const spaceEditors = (space) => allEditors()[space] ?? { tabs: [], active: null };
export function setSpaceEditors(space, next) {
  setShared(EDITORS, { ...allEditors(), [space]: next });
}

// Drops the open editors of spaces closed on this computer (other machines' may just be offline).
export function pruneEditors() {
  const all = allEditors(), live = new Set(spaces().map((s) => s.id));
  const stale = Object.keys(all).filter((id) => !id.includes("/") && !live.has(id));
  if (!stale.length || !live.size) return;
  const next = { ...all };
  for (const id of stale) delete next[id];
  setShared(EDITORS, next);
}

export function fileTabId(on, path) { return `file:${on ?? ""}:${path}`; }

// Opens (or shows) a tab. A preview tab (single click) is replaced by the next preview.
export function openTab(space, tab, { preview = false, reveal = null, show = true } = {}) {
  if (!space) return;
  const cur = spaceEditors(space);
  let tabs = cur.tabs.slice();
  const at = tabs.findIndex((t) => t.id === tab.id);
  if (at >= 0) {
    if (!preview && tabs[at].preview) tabs[at] = { ...tabs[at], preview: false };
  } else {
    const fresh = { ...tab, preview };
    const old = preview ? tabs.findIndex((t) => t.preview) : -1;
    if (old >= 0) tabs[old] = fresh;
    else {
      const after = tabs.findIndex((t) => t.id === cur.active);
      tabs.splice(after >= 0 ? after + 1 : tabs.length, 0, fresh);
    }
  }
  if (reveal) tabs = tabs.map((t) => (t.id === tab.id ? { ...t, reveal: { ...reveal, n: Date.now() } } : t));
  setSpaceEditors(space, { tabs, active: tab.id });
  if (show) showEditor();
}

export function openFile(ws, abs, opts = {}) {
  if (!ws?.space || !abs) return;
  openTab(ws.space, { id: fileTabId(ws.on, abs), kind: "file", path: abs, root: ws.root, on: ws.on, title: baseName(abs) }, opts);
}

export function activeTab(space) {
  const cur = spaceEditors(space);
  return cur.tabs.find((t) => t.id === cur.active) ?? null;
}

// ---------------------------------------------------------------- small UI pieces

export function iconButton(t, id, name, label, action, { size = 22, active = false, disabled = false, iconSize = 16 } = {}) {
  return h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(5)
    .text_color(disabled ? t.dim : active ? t.foreground : t.muted)
    .when(active, (el) => el.bg(t.selected))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .tooltip(label).accessibility_label(label)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => { if (!disabled) action(e, cx); })
    .child(icon(name, iconSize));
}

// The 35 px view title: "EXPLORER", actions on the right.
export function viewTitle(t, title, actions = []) {
  return h_flex().h(35).flex_none().pl(20).pr(8).gap(2).items_center()
    .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(title))
    .children(actions);
}

export function badge(t, text, color) {
  return div().h(16).min_w(16).px(5).flex_none().flex().items_center().justify_center().rounded(8)
    .bg(color ?? BLUE).text_color("#ffffff").text_size(10).font_medium().child(String(text));
}

// UTF-8 byte offset (ripgrep's) to a JS string index.
export function byteToIndex(text, bytes) {
  let b = 0, i = 0;
  while (i < text.length && b < bytes) {
    const c = text.codePointAt(i);
    b += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    i += c >= 0x10000 ? 2 : 1;
  }
  return i;
}

export function relativeTime(sec) {
  const d = Date.now() / 1000 - sec;
  if (d < 60) return tr("just now");
  if (d < 3600) return tr("{0} min ago", Math.floor(d / 60));
  if (d < 86400) return tr("{0} h ago", Math.floor(d / 3600));
  if (d < 86400 * 30) return tr("{0} d ago", Math.floor(d / 86400));
  return new Date(sec * 1000).toLocaleDateString();
}
