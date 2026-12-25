// The editor area: VSCode's tabs (italic preview tabs, a dot for unsaved), breadcrumbs, a code
// editor that saves with Ctrl+S without overwriting what an agent wrote meanwhile, Markdown
// preview, and read-only diff, commit and GitHub Actions log views.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input, Scrollbar, v_virtual_list, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { theme, settings, readTextFile, writeTextFile, focused, exec, checking, run, appHome, notify, agents, spaces } from "herdr";
import { tr, lang } from "./i18n.js";
import {
  icon, attach, workspace, repoOf, repoAt, bus, bump, baseName, relPath, joinPath, fileIcon, language, syntaxColors,
  spaceEditors, setSpaceEditors, allEditors, showTerminal, showEditor, hideEditor, center, agentName, iconButton, poked, markDirty, READ,
  gitColor, decorations, clip, openFile, isDark, BLUE, relativeTime, changedSince, pruneEditors, activeTab, under,
  either, powershell, psQuote, winPath } from "./common.js";
import { openMenu, perform, openDiff } from "./actions.js";
import { fileLines, diffLines, lineSpan } from "./remark.js";
import { jobLog } from "./ci.js";

// Open documents by tab id. The status bar reads the active one's language and line endings.
export const docs = new Map();
export const editorInfo = { active: null };

function detectIndent(text) {
  const lines = text.split("\n", 400);
  let tabs = 0, spaces = 0;
  const widths = {};
  for (const line of lines) {
    if (line.startsWith("\t")) tabs++;
    else {
      const m = /^( +)\S/.exec(line);
      if (m) { spaces++; const n = m[1].length; for (const w of [2, 4, 8]) if (n % w === 0) widths[w] = (widths[w] ?? 0) + 1; }
    }
  }
  if (tabs > spaces) return { tabs: true, size: 4 };
  const size = (widths[4] ?? 0) >= (widths[2] ?? 0) * 0.8 && widths[4] ? 4 : widths[2] ? 2 : 4;
  return { tabs: false, size };
}

function offsetOf(text, line, col) {
  let off = 0;
  for (let l = 1; l < line; l++) {
    const i = text.indexOf("\n", off);
    if (i < 0) break;
    off = i + 1;
  }
  const end = text.indexOf("\n", off);
  return Math.min(off + Math.max(0, (col ?? 1) - 1), end < 0 ? text.length : end);
}

// Pictures: image() only draws files from Herdr's folder, so a picture is shown from a copy in
// data/vscode/images. The copy's name holds the file's time and size: a changed file gets a new
// name, and Herdr doesn't draw the old one from its cache.
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?)$/i;
const IMAGES = "data/vscode/images";
const IMAGE_MB = 50;
const COPY_SH = `set -e
[ -f "$1" ] || exit 3
v=$(stat -c %Y-%s "$1" 2>/dev/null || stat -f %m-%z "$1")
[ "\${v##*-}" -le "$5" ] || exit 4
mkdir -p "$2"
n="$3-$v.$4"
if [ ! -f "$2/$n" ]; then
  cp "$1" "$2/$n.tmp" && mv "$2/$n.tmp" "$2/$n"
  find "$2" -type f \\( -name "$3-*" -o -mtime +7 \\) ! -name "$n" -exec rm -f {} +
fi
printf %s "$n"`;

async function imageCopy(path, on) {
  if (on) throw new Error(tr("The picture is on another machine and can't be shown"));
  let hash = 5381;
  for (const c of path) hash = (hash * 33 + c.codePointAt(0)) % 0xffffffffffff;
  const key = hash.toString(16), ext = path.split(".").pop().toLowerCase(), max = IMAGE_MB * 1024 * 1024;
  const dir = joinPath(appHome(), IMAGES);
  const res = await either(null,
    () => exec("sh", ["-c", COPY_SH, "sh", path, dir, key, ext, String(max)]),
    () => powershell(`$s = Get-Item -LiteralPath ${psQuote(winPath(path))} -Force -ErrorAction SilentlyContinue; if (-not $s) { exit 3 }; if ($s.Length -gt ${max}) { exit 4 }; ` +
      `$d = ${psQuote(winPath(dir))}; $n = '${key}-' + $s.LastWriteTimeUtc.Ticks + '-' + $s.Length + '.${ext}'; $t = Join-Path $d $n; ` +
      `if (-not (Test-Path -LiteralPath $t)) { $null = New-Item -ItemType Directory -Force -Path $d; Copy-Item -LiteralPath $s.FullName -Destination $t -ErrorAction Stop; ` +
      `Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Name -ne $n -and $_.Name -like '${key}-*' } | Remove-Item -Force -ErrorAction SilentlyContinue }; [Console]::Out.Write($n)`));
  if (res.code === 3) throw new Error(tr("File not found (deleted or moved)"));
  if (res.code === 4) throw new Error(tr("The picture is over {0} MB, too big for the editor", IMAGE_MB));
  if (res.code !== 0) throw new Error(tr("Couldn't open the picture: {0}", clip(res.stderr, 200)));
  return `${IMAGES}/${res.stdout.trim()}`;
}

// Where a picture is drawn: `scale` null fits it to the area (never enlarged), `pan` moves its
// centre off the area's centre and stops at the picture's edges.
const IMAGE_PAD = 24, SCALE_MIN = 0.05, SCALE_MAX = 32;
function imageBox(doc) {
  const { width: vw, height: vh } = doc.view, { width: nw, height: nh } = doc.natural;
  const fit = Math.min(1, Math.max(1, vw - IMAGE_PAD * 2) / nw, Math.max(1, vh - IMAGE_PAD * 2) / nh);
  const scale = doc.scale ?? fit, w = nw * scale, h = nh * scale;
  const stop = (v, room) => Math.max(-room, Math.min(room, v));
  const x = stop(doc.pan?.x ?? 0, Math.max(0, (w - vw) / 2)), y = stop(doc.pan?.y ?? 0, Math.max(0, (h - vh) / 2));
  return { fit, scale, w, h, x, y, left: (vw - w) / 2 + x, top: (vh - h) / 2 + y, movable: w > vw || h > vh };
}

const isSvg = (doc) => doc?.lang?.ext === "svg";

const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbered rows for a unified diff, with a header row per file for multi-file patches.
function diffRows(lines) {
  let old = 0, next = 0;
  const rows = [];
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const m = / b\/(.*)$/.exec(line);
      rows.push({ kind: "file", text: m ? m[1] : line.slice(11) });
      continue;
    }
    if (/^(index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to|dissimilarity)/.test(line)) continue;
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; rows.push({ kind: "@", text: line }); continue; }
    const k = line[0];
    if (k === "-") rows.push({ kind: "-", old: old++, text: untab(line.slice(1)) || " " });
    else if (k === "+") rows.push({ kind: "+", next: next++, text: untab(line.slice(1)) || " " });
    else if (k === " ") rows.push({ kind: " ", old: old++, next: next++, text: untab(line.slice(1)) || " " });
    else if (line.startsWith("Binary files")) rows.push({ kind: "note", text: tr("Binary file changed") });
    else if (line && !line.startsWith("\\")) rows.push({ kind: "note", text: line });
  }
  return rows.slice(0, 20000);
}

export class EditorPart {
  constructor(view, cx) {
    this.view = view;
    this.tabScroll = ScrollHandle.new();
    this.diffScroll = VirtualListScrollHandle.new();
    this.picked = null; // rows picked in a diff: { id, a, b, dragging }
    this.remark = null; // the remark being written: { id, at: { path, from, to, removed, version } }
    this.remarkTo = null; // the agent chosen for it, else the nearest one
    this.hoverTab = null;
    this.checkedAt = 0;
    this.ticks = 0;
    attach(this, view, cx);
    // An editor state ends with the view that made it: after a layout change this one makes its own, unsaved text included.
    for (const doc of docs.values()) {
      if (!doc.state) continue;
      const draft = doc.dirty ? doc.draft : null;
      this.makeState(doc, doc.disk);
      if (draft === null) continue;
      doc.setting = true;
      doc.state.set_value(draft);
      doc.setting = false;
      doc.dirty = true;
    }
    if (!checking()) {
      try {
        cx.bind_keys([
          { keystroke: "ctrl-s", action: "vscode::Save", context: "VscEditor" },
          { keystroke: "cmd-s", action: "vscode::Save", context: "VscEditor" },
          { keystroke: "ctrl-w", action: "vscode::Close", context: "VscEditor" },
          { keystroke: "alt-z", action: "vscode::Wrap", context: "VscEditor" },
          { keystroke: "ctrl-shift-v", action: "vscode::Preview", context: "VscEditor" },
          { keystroke: "ctrl-`", action: "vscode::Terminal", context: "VscEditor" },
          { keystroke: "ctrl-@", action: "vscode::Terminal", context: "VscEditor" }, // the same key, Ctrl+ё, on a Russian layout
          { keystroke: "ctrl-shift-m", action: "vscode::Remark", context: "VscEditor" },
        ]);
      } catch {}
    }
  }

  get space() { return this.ws?.space ?? null; }

  // ------------------------------------------------------------ data

  tick(cx) {
    if (++this.ticks % 40 === 0) pruneEditors();
    // Forget documents whose tabs are gone (a preview replaced, a tab closed elsewhere).
    const open = new Set();
    for (const s of Object.values(allEditors())) for (const tab of s?.tabs ?? []) open.add(tab.id);
    for (const [id, doc] of docs) {
      if (!open.has(id) && !doc.dirty) { doc.state?.release(); docs.delete(id); }
    }
    // Pick up what an agent wrote to the shown file.
    const doc = editorInfo.active;
    if (!doc || doc.tab.kind !== "file" || !(doc.state || doc.image) || this.reading || !center().editor) return;
    const r = repoOf(this.ws), fs = r?.fs ?? 0, watched = Boolean(r?.watch && !r.watchBroken);
    const changed = fs !== this.fsSeen ? changedSince(r, this.fsSeen) : new Set();
    this.fsSeen = fs;
    if ((changed === null || changed.has(doc.tab.path)) || Date.now() - this.checkedAt > (watched ? 15000 : 3000)) this.checkDisk(doc, cx);
  }

  ensure(tab, cx) {
    let doc = docs.get(tab.id);
    if (doc) { doc.tab = tab; return doc; }
    doc = { tab, loading: true, dirty: false, error: null, conflict: null };
    docs.set(tab.id, doc);
    if (checking()) return doc;
    cx.spawn(async (cx) => {
      try {
        if (tab.kind === "file") await this.loadFile(doc);
        else if (tab.kind === "diff") await this.loadDiff(doc);
        else if (tab.kind === "commit") await this.loadCommit(doc);
        else if (tab.kind === "log") await this.loadLog(doc, cx);
      } catch (e) {
        doc.error = tr("Couldn't open: {0}", clip(String(e?.message ?? e), 200));
      } finally {
        doc.loading = false;
        bump();
        cx.notify();
      }
    });
    return doc;
  }

  async loadFile(doc) {
    const tab = doc.tab;
    if (IMAGE.test(tab.path)) {
      try { doc.image = await imageCopy(tab.path, tab.on); } catch (e) { doc.error = String(e?.message ?? e); }
      return;
    }
    let text;
    try { text = await readTextFile(tab.path, { on: tab.on }); }
    catch (e) {
      doc.error = /mib|large|limit|size/i.test(String(e)) ? tr("The file is over 1 MB, too big for the editor") : tr("Couldn't read the file: {0}", clip(String(e?.message ?? e), 200));
      return;
    }
    if (text === null) { doc.error = tr("File not found (deleted or moved)"); return; }
    if (text.includes("\0")) { doc.error = tr("Binary file, can't be shown as text"); return; }
    this.makeState(doc, text);
  }

  // A log of a GitHub Actions job: plain text to read, select and copy.
  async loadLog(doc, cx) {
    const log = await jobLog(doc.tab, cx);
    Object.assign(doc, { steps: log.at, trouble: log.error });
    this.makeState(doc, log.text);
  }

  makeState(doc, text) {
    const log = doc.tab.kind === "log";
    const lang = language(log ? "log.txt" : baseName(doc.tab.path));
    const indent = detectIndent(text);
    const big = text.length > 700000, readonly = log || Boolean(doc.tab.on) || big;
    const s = settings();
    const state = EditorState.new({
      language: lang.id, value: text, readonly,
      font_family: s.font_family, font_size: s.font_size,
      soft_wrap: lang.id === "markdown", tab_size: indent.size, hard_tabs: indent.tabs, syntax: syntaxColors(),
    });
    Object.assign(doc, {
      state, disk: text, base: state.value(), lang, indent, eol: text.includes("\r\n") ? "CRLF" : "LF",
      wrap: lang.id === "markdown", readonly, big, preview: false, dirty: false,
    });
    state.on("change", (_e, cx) => this.changed(doc, cx));
  }

  changed(doc, cx) {
    if (doc.setting || !doc.state) return;
    const text = doc.state.value(), dirty = text !== doc.base;
    if (dirty) doc.draft = text;
    if (dirty && doc.tab.preview) this.pin(doc.tab.id);
    if (dirty !== doc.dirty) { doc.dirty = dirty; cx.notify(); }
  }

  async checkDisk(doc, cx) {
    this.reading = true;
    this.checkedAt = Date.now();
    try {
      if (doc.image) {
        // A failed copy (the file is being rewritten, or is gone) keeps the last picture.
        const path = await imageCopy(doc.tab.path, doc.tab.on).catch(() => doc.image);
        if (doc.image && path !== doc.image) { doc.image = path; cx.notify(); }
        if (!doc.state) return;
      }
      const text = await readTextFile(doc.tab.path, { on: doc.tab.on }).catch(() => undefined);
      if (text === undefined) return;
      if (text === null) { if (!doc.deleted) { doc.deleted = true; cx.notify(); } return; }
      doc.deleted = false;
      if (text === doc.disk) return;
      if (!doc.dirty) this.replaceText(doc, text);
      else doc.conflict = { kind: "external" };
      cx.notify();
    } finally {
      this.reading = false;
    }
  }

  replaceText(doc, text) {
    const sel = doc.state.selected_range();
    doc.setting = true;
    doc.state.set_value(text);
    doc.setting = false;
    doc.disk = text;
    doc.base = doc.state.value();
    doc.dirty = false;
    doc.conflict = null;
    const n = doc.base.length;
    try { doc.state.set_selected_range({ start: Math.min(sel.start, n), end: Math.min(sel.end, n) }); } catch {}
  }

  async save(doc, cx, overwrite = false) {
    if (!doc?.state || doc.saving || doc.tab.kind === "log") return;
    if (doc.readonly) { doc.conflict = { kind: "readonly" }; cx.notify(); return; }
    doc.saving = true;
    cx.notify();
    let text = doc.state.value();
    if (doc.eol === "CRLF") text = text.replace(/\r?\n/g, "\r\n");
    try {
      let expected = doc.disk;
      if (overwrite) expected = await readTextFile(doc.tab.path, { on: doc.tab.on }).catch(() => null);
      await writeTextFile(doc.tab.path, text, expected);
      doc.disk = text;
      doc.base = doc.state.value();
      doc.dirty = false;
      doc.conflict = null;
      doc.deleted = false;
      markDirty(repoOf(this.ws));
    } catch (e) {
      doc.conflict = { kind: "save", message: clip(String(e?.message ?? e), 200) };
    } finally {
      doc.saving = false;
      cx.notify();
    }
  }

  async revert(doc, cx) {
    const text = await readTextFile(doc.tab.path, { on: doc.tab.on }).catch(() => null);
    if (text === null) return;
    this.replaceText(doc, text);
    cx.notify();
  }

  async loadDiff(doc) {
    const tab = doc.tab;
    let lines;
    if (tab.untracked) {
      const text = await readTextFile(tab.path, { on: tab.on }).catch(() => null);
      if (text === null) lines = [tr("Couldn't read the file")];
      else if (text.includes("\0")) lines = ["Binary files differ"];
      else {
        const all = text.replace(/\n$/, "").split("\n");
        lines = [`@@ -0,0 +1,${all.length} @@`, ...all.slice(0, 8000).map((l) => `+${l}`)];
      }
    } else {
      const plain = ["--no-ext-diff", "--no-textconv", "--no-color"];
      const args = !tab.hash ? ["diff", ...plain, ...(tab.staged ? ["--cached"] : []), "--", tab.rel]
        : tab.parent ? ["diff", ...plain, "-M", tab.parent, tab.hash, "--", ...(tab.orig ? [tab.orig] : []), tab.rel]
        : ["show", ...plain, "--format=", tab.hash, "--", tab.rel];
      const res = await exec("git", [...READ, ...args],
        { cwd: tab.root, on: tab.on, timeout: 30000 });
      if (res.code !== 0) throw new Error(res.stderr);
      lines = res.stdout ? res.stdout.replace(/\n$/, "").split("\n") : [];
      if (!lines.some((l) => l.startsWith("@@") || l.startsWith("Binary"))) lines = [tab.hash ? tr("The content hasn't changed (a rename or permissions)") : tab.staged ? tr("No staged changes") : tr("No changes in the working tree")];
    }
    this.setRows(doc, lines);
    doc.rows = doc.rows.filter((r) => r.kind !== "file");
  }

  async loadCommit(doc) {
    const tab = doc.tab;
    if (tab.range) {
      const res = await exec("git", [...READ, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", tab.parent, tab.hash, "--"], { cwd: tab.root, on: tab.on, timeout: 30000 });
      if (res.code !== 0) throw new Error(res.stderr);
      this.setRows(doc, res.stdout ? res.stdout.replace(/\n$/, "").split("\n") : [tr("No changed files")]);
      return;
    }
    const res = await exec("git", [...READ, "show", "--no-ext-diff", "--no-color", "--diff-merges=first-parent", "--format=%H%x1f%an <%ae>%x1f%at%x1f%P%x1f%B%x1e", tab.hash],
      { cwd: tab.root, on: tab.on, timeout: 30000 });
    if (res.code !== 0) throw new Error(res.stderr);
    const cut = res.stdout.indexOf("\x1e");
    const [hash, author, at, parents, message] = res.stdout.slice(0, cut).split("\x1f");
    doc.commit = { hash, author, at: Number(at), parents: (parents ?? "").split(" ").filter(Boolean), message: (message ?? "").trim() };
    this.setRows(doc, res.stdout.slice(cut + 1).replace(/^\n+/, "").replace(/\n$/, "").split("\n"));
  }

  setRows(doc, lines) {
    doc.rows = diffRows(lines);
    doc.longest = Math.max(0, ...doc.rows.slice(0, 5000).map((r) => r.text.length));
    doc.gutter = Math.max(3, String(Math.max(0, ...doc.rows.map((r) => Math.max(r.old ?? 0, r.next ?? 0)))).length);
  }

  // ------------------------------------------------------------ tabs

  activate(id) {
    const cur = spaceEditors(this.space);
    if (cur.active !== id) setSpaceEditors(this.space, { ...cur, active: id });
  }

  pin(id) {
    const cur = spaceEditors(this.space);
    if (cur.tabs.some((t) => t.id === id && t.preview)) setSpaceEditors(this.space, { ...cur, tabs: cur.tabs.map((t) => (t.id === id ? { ...t, preview: false } : t)) });
  }

  close(ids, cx, force = false) {
    const cur = spaceEditors(this.space);
    const dirty = ids.filter((id) => docs.get(id)?.dirty);
    if (dirty.length && !force) { this.asking = { ids, dirty }; cx.notify(); return; }
    const gone = new Set(ids);
    const tabs = cur.tabs.filter((t) => !gone.has(t.id));
    let active = cur.active;
    if (gone.has(active)) {
      const at = cur.tabs.findIndex((t) => t.id === active);
      const after = cur.tabs.slice(at + 1).find((t) => !gone.has(t.id)), before = cur.tabs.slice(0, at).reverse().find((t) => !gone.has(t.id));
      active = (after ?? before)?.id ?? null;
    }
    for (const id of ids) { const doc = docs.get(id); if (doc) { doc.state?.release(); docs.delete(id); } }
    setSpaceEditors(this.space, { tabs, active });
    if (!tabs.length) hideEditor();
    this.asking = null;
    cx.notify();
  }

  command(cmd, id, cx) {
    const cur = spaceEditors(this.space);
    const doc = docs.get(id ?? cur.active);
    switch (cmd) {
      case "close": return this.close([id ?? cur.active].filter(Boolean), cx);
      case "closeOthers": return this.close(cur.tabs.filter((t) => t.id !== id).map((t) => t.id), cx);
      case "closeRight": { const at = cur.tabs.findIndex((t) => t.id === id); return this.close(cur.tabs.slice(at + 1).map((t) => t.id), cx); }
      case "closeSaved": return this.close(cur.tabs.filter((t) => !docs.get(t.id)?.dirty).map((t) => t.id), cx);
      case "closeAll": return this.close(cur.tabs.map((t) => t.id), cx);
      case "save": return doc && this.save(doc, cx);
      case "saveAll": for (const t of cur.tabs) { const d = docs.get(t.id); if (d?.dirty) this.save(d, cx); } return;
      case "revert": return doc && this.revert(doc, cx);
      case "wrap": if (doc?.state) { doc.wrap = !doc.wrap; doc.state.set_soft_wrap(doc.wrap); cx.notify(); } return;
      case "preview":
        if (isSvg(doc)) return this.previewSvg(doc, cx);
        if (doc?.lang?.id === "markdown") { doc.preview = !doc.preview; cx.notify(); } return;
      case "pin": return this.pin(id);
      case "remark": return this.openRemark(cx);
      case "remark-to": this.remarkTo = id; this.remarkInput?.focus(); cx.notify(); return;
    }
  }

  // ------------------------------------------------------------ remarks to an agent

  // The lines a remark would be about: the selection in a file, the picked rows in a diff.
  remarkPlace(tab, doc) {
    if (tab.kind === "file") {
      const sel = doc.state.selected_range();
      return { path: tab.path, ...fileLines(doc.state.value(), sel.start, sel.end) };
    }
    if (this.picked?.id !== tab.id) return null;
    const lines = diffLines(doc.rows ?? [], this.picked.a, this.picked.b);
    if (!lines) return null;
    const version = tab.hash ? tr("commit {0}", tab.hash.slice(0, 7)) : tab.staged ? "staged" : null;
    return { path: lines.file ? joinPath(tab.root, lines.file) : tab.path, from: lines.from, to: lines.to, removed: lines.removed, version };
  }

  openRemark(cx) {
    const tab = activeTab(this.space), doc = tab && docs.get(tab.id);
    if (!doc || doc.loading || doc.error || tab.kind === "log" || (tab.kind === "file" && !doc.state)) return;
    if (doc.dirty) { notify({ title: tr("Save the file first (Ctrl+S)"), body: tr("The agent reads it from disk, so the line numbers may not match."), level: "warning", timeout: 5000 }); return; }
    const at = this.remarkPlace(tab, doc);
    if (!at) { notify({ title: tr("Select lines"), body: tr("Click a changed line or drag over several."), timeout: 4000 }); return; }
    if (!this.remarkInput || this.remarkLang !== lang()) {
      this.remarkLang = lang();
      this.remarkInput = InputState.new({ placeholder: tr("Remark to the agent. Enter inserts it into the terminal") });
      this.remarkInput.on("submit", (_e, cx) => this.sendRemark(cx));
    }
    this.remark = { id: tab.id, at };
    this.remarkInput.focus();
    cx.notify();
  }

  closeRemark(cx) {
    this.remark = null;
    this.picked = null;
    docs.get(activeTab(this.space)?.id)?.state?.focus();
    cx.notify();
  }

  // The chosen agent, else the shown tab's, else the one last active in this space or anywhere.
  remarkAgent() {
    const on = activeTab(this.space)?.on ?? null, tab = focused()?.tab;
    const machine = new Map(spaces().map((s) => [s.id, s.machine ?? null]));
    const list = agents().filter((a) => machine.get(a.space) === on);
    const near = (a) => (a.tab === tab ? 2 : a.space === this.space ? 1 : 0);
    return list.find((a) => a.address === this.remarkTo) ?? list.sort((x, y) => near(y) - near(x) || Number(y.focused) - Number(x.focused) || y.seq - x.seq)[0] ?? null;
  }

  sendRemark(cx) {
    const text = this.remarkInput.value().trim(), agent = this.remarkAgent(), tab = activeTab(this.space);
    if (!text || !this.remark) return;
    if (!agent) { notify({ title: tr("No agent to insert the remark for"), level: "warning" }); return; }
    perform("agent.remark", { at: this.remark.at, path: this.remark.at.path, version: this.remark.at.version, text, terminal: agent.address, root: tab?.root, on: tab?.on ?? null, space: this.space });
    this.remarkInput.set_value("");
    this.remark = null;
    this.picked = null;
    this.remarkTo = null;
    cx.notify();
  }

  remarkBar(t, tab) {
    const { at } = this.remark, agent = this.remarkAgent();
    return h_flex().id("ed-remark").flex_none().h(40).px(12).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(12.5)
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.closeRemark(cx); } })
      .child(icon("comment", 16).text_color(BLUE))
      .child(div().id("ed-remark-at").flex_none().max_w(260).truncate().text_color(t.muted).tooltip(at.path).child(`${baseName(at.path)}:${lineSpan(at)}${at.removed ? tr(" (removed)") : ""}`))
      .child(div().flex_1().min_w(80).h(28).px(8).flex().items_center().rounded(3).border_1().border_color(BLUE).bg(t.background)
        .child(Input.new(this.remarkInput).w_full().text_size(13).text_color(t.foreground)))
      .child(h_flex().id("ed-remark-to").flex_none().max_w(220).h(26).px(8).gap(5).items_center().rounded(4).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tr("Who gets the remark?")).on_click(() => perform("agent.pick", { root: tab.root, on: tab.on ?? null, space: this.space }))
        .child(icon("terminal", 14)).child(div().min_w(0).truncate().child(agent ? agentName(agent) : tr("no agent"))).child(icon("chevron-down", 12)))
      .child(h_flex().id("ed-remark-send").flex_none().h(26).px(12).items_center().rounded(4).cursor_pointer().bg(BLUE).text_color("#ffffff").hover((s) => s.opacity(0.88))
        .on_click((_e, cx) => this.sendRemark(cx)).child(tr("Insert")))
      .child(iconButton(t, "ed-remark-close", "close", tr("Close (Esc)"), (_e, cx) => this.closeRemark(cx)));
  }

  // An SVG opens as text; its preview draws the version saved on disk.
  previewSvg(doc, cx) {
    if (doc.preview) { doc.preview = false; doc.image = null; cx.notify(); return; }
    cx.spawn(async (cx) => {
      try { doc.image = await imageCopy(doc.tab.path, doc.tab.on); doc.preview = true; }
      catch (e) { notify({ title: tr("SVG Preview"), body: String(e?.message ?? e) }); }
      cx.notify();
    });
  }

  // The wheel zooms around the pointer; what is under it stays there.
  zoomImage(doc, e, cx) {
    if (!doc.view || !doc.natural) return;
    const z = settings().zoom ?? 1, b = imageBox(doc);
    const factor = e.delta_lines ? 1.2 ** Math.sign(e.delta_lines.y) : Math.exp(e.delta.y * 0.005);
    const scale = Math.max(Math.min(b.fit, SCALE_MIN), Math.min(SCALE_MAX, b.scale * factor));
    if (scale === b.scale) return;
    const px = (e.local_position?.x ?? doc.view.width * z / 2) / z - doc.view.width / 2;
    const py = (e.local_position?.y ?? doc.view.height * z / 2) / z - doc.view.height / 2;
    const k = scale / b.scale;
    doc.scale = scale;
    doc.pan = { x: px - (px - b.x) * k, y: py - (py - b.y) * k };
    const next = imageBox(doc);
    doc.pan = { x: next.x, y: next.y };
    cx.notify();
  }

  imageView(t, doc) {
    const size = (s) => { const z = settings().zoom ?? 1; return { width: s.width / z, height: s.height / z }; };
    const b = doc.view && doc.natural ? imageBox(doc) : null;
    const reset = (_e, cx) => { doc.scale = null; doc.pan = null; cx.notify(); };
    return div().id("ed-image").relative().flex_1().min_h(0).w_full().overflow_hidden()
      .on_size_change((s, cx) => { doc.view = size(s); cx.notify(); })
      .on_scroll_wheel((e, cx) => { cx.stop_propagation(); this.zoomImage(doc, e, cx); })
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count === 2) reset(e, cx);
        else if (b?.movable) { this.imageDrag = { doc, from: e.position, x: b.x, y: b.y }; cx.notify(); }
      })
      .on_window_mouse_move((e, cx) => {
        const d = this.imageDrag;
        if (!d) return;
        if (d.doc !== doc || e.pressed_button !== "left") { this.imageDrag = null; cx.notify(); return; }
        const z = settings().zoom ?? 1;
        doc.pan = { x: d.x + (e.position.x - d.from.x) / z, y: d.y + (e.position.y - d.from.y) / z };
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => { if (this.imageDrag) { this.imageDrag = null; cx.notify(); } })
      .when(Boolean(b?.movable), (el) => (this.imageDrag ? el.cursor_grabbing() : el.cursor_grab()))
      // An unseen copy with no limits tells the picture's own size.
      .child(div().id(`ed-image-size-${doc.image}`).absolute().top(0).left(0).flex_none().opacity(0)
        .on_size_change((s, cx) => { if (s.width && s.height) { doc.natural = size(s); cx.notify(); } })
        .child(image(doc.image).flex_none()))
      .when(Boolean(b), (el) => el
        .child(image(doc.image).absolute().left(b.left).top(b.top).w(b.w).h(b.h))
        .child(div().id("ed-image-scale").absolute().right(12).bottom(12).h(22).px(8).flex().items_center().rounded(4).cursor_pointer()
          .bg(t.raised).border_1().border_color(t.border).text_size(12).text_color(t.muted).hover((s) => s.text_color(t.foreground))
          .tooltip(tr("Fit to window (double-click the picture)")).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(reset).child(`${Math.round(b.scale * 100)}%`)));
  }

  // ------------------------------------------------------------ drawing

  tabItem(t, tab, active, i) {
    const doc = docs.get(tab.id);
    const hover = this.hoverTab === tab.id;
    const name = tab.kind === "file" ? baseName(tab.path) : tab.title;
    const status = tab.kind === "file" ? this.decoFor(tab.path) : null;
    const lead = tab.kind === "file" ? fileIcon(name, 16)
      : tab.kind === "diff" ? icon("git-compare", 14).text_color(gitColor(tab.letter ?? "M"))
      : tab.kind === "log" ? icon("github-actions", 15).text_color(BLUE)
      : icon("commit", 15).text_color(BLUE);
    return h_flex().id(`ed-tab-${i}`).relative().h(35).pl(10).pr(5).gap(6).items_center().flex_none().cursor_pointer()
      .bg(active ? t.background : t.chrome).border_r(1).border_color(t.border)
      .text_color(active ? t.foreground : t.muted).text_size(13)
      .when(!active, (el) => el.border_b(1))
      .on_hover((h, cx) => { if (h) this.hoverTab = tab.id; else if (this.hoverTab === tab.id) this.hoverTab = null; cx.notify(); })
      .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); this.close([tab.id], cx); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openMenu("editor-tab", { id: tab.id, kind: tab.kind, path: tab.path, root: tab.root, on: tab.on, space: this.space, rel: tab.rel, staged: tab.staged, untracked: tab.untracked }); })
      .on_click((e, cx) => { this.activate(tab.id); if (e.click_count >= 2) this.pin(tab.id); showEditor(); cx.notify(); })
      .when(active, (el) => el.child(div().absolute().top(0).left(0).right(0).h(1).bg(BLUE)))
      .child(div().flex_none().child(lead))
      .child(div().max_w(220).truncate().when(Boolean(tab.preview), (el) => el.italic())
        .when(Boolean(status), (el) => el.text_color(gitColor(status))).child(name))
      .child(div().id(`ed-close-${i}`).size(20).flex_none().flex().items_center().justify_center().rounded(4)
        .hover((s) => s.bg(t.hover))
        .tooltip(doc?.dirty ? tr("Unsaved. Close") : tr("Close (Ctrl+W)"))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.close([tab.id], cx); })
        .child(doc?.dirty && !hover
          ? div().size(8).rounded_full().bg(active ? t.foreground : t.muted)
          : icon("close", 14).text_color(active || hover ? t.foreground : t.chrome)));
  }

  decoFor(abs) {
    const r = repoOf(this.ws);
    if (!r?.status || !under(abs, r.root)) return null;
    return decorations(r.status).files.get(relPath(r.root, abs)) ?? null;
  }

  crumbs(t, tab) {
    const root = tab.root ?? "";
    if (tab.kind === "log") return h_flex().id("ed-crumbs").h(22).flex_none().px(16).gap(3).items_center().text_size(12.5).overflow_x_hidden().bg(t.background)
      .child(icon("github-actions", 14).text_color(BLUE)).child(div().flex_none().text_color(t.muted).child(tab.about))
      .child(icon("chevron-right", 12).text_color(t.dim)).child(div().flex_none().child(tab.title));
    const rel = tab.kind === "commit" ? "" : relPath(root, tab.path);
    const parts = rel && rel !== tab.path ? rel.split("/") : [tab.path];
    const sep = () => icon("chevron-right", 12).text_color(t.dim);
    const items = [];
    parts.forEach((p, i) => {
      if (i) items.push(sep());
      const last = i === parts.length - 1;
      items.push(h_flex().gap(4).items_center().flex_none().text_color(last ? t.foreground : t.muted)
        .when(last && tab.kind === "file", (el) => el.child(fileIcon(p, 14)))
        .child(p));
    });
    return h_flex().id("ed-crumbs").h(22).flex_none().px(16).gap(3).items_center().text_size(12.5).overflow_x_hidden().bg(t.background)
      .when(tab.kind === "commit", (el) => el.child(icon("commit", 14).text_color(BLUE)).child(div().text_color(t.muted).child(tab.range ? `${tab.title} · ${tab.parent.slice(0, 7)} ↔ ${tab.hash.slice(0, 7)}` : tr("Commit {0}", tab.hash?.slice(0, 10)))))
      .when(tab.kind !== "commit", (el) => el.children(items))
      .when(tab.kind === "diff", (el) => el.child(div().ml(6).text_color(t.dim).child(tab.hash ? `· ${tab.parent ? tab.parent.slice(0, 7) : "∅"} ↔ ${tab.hash.slice(0, 7)}` : tab.staged ? "· HEAD ↔ Index" : tab.untracked ? tr("· new file") : "· Index ↔ Working Tree")));
  }

  actions(t, tab, doc) {
    const a = { root: tab?.root, on: tab?.on, space: this.space };
    const out = [];
    if (tab?.kind === "file" && doc?.lang?.id === "markdown")
      out.push(iconButton(t, "ed-preview", doc.preview ? "code" : "preview", doc.preview ? tr("Show Source (Ctrl+Shift+V)") : tr("Preview Markdown (Ctrl+Shift+V)"), (_e, cx) => this.command("preview", tab.id, cx), { active: doc.preview }));
    if (tab?.kind === "file" && isSvg(doc))
      out.push(iconButton(t, "ed-preview", doc.preview ? "code" : "preview", doc.preview ? tr("Show Source (Ctrl+Shift+V)") : tr("Preview SVG (Ctrl+Shift+V)"), (_e, cx) => this.command("preview", tab.id, cx), { active: doc.preview }));
    if (tab?.kind === "log") out.push(iconButton(t, "ed-web", "globe", tr("Open on GitHub"), (_e, cx) => cx.open_url(tab.url)));
    if (doc?.state)
      out.push(iconButton(t, "ed-wrap", "wrap", doc.wrap ? tr("Word Wrap: on (Alt+Z)") : tr("Word Wrap: off (Alt+Z)"), (_e, cx) => this.command("wrap", tab.id, cx), { active: doc.wrap }));
    if (tab?.kind === "file" && this.decoFor(tab.path) && this.decoFor(tab.path) !== "D") {
      const r = repoOf(this.ws), rel = relPath(r.root, tab.path);
      const f = r.status.files.find((x) => x.path === rel);
      out.push(iconButton(t, "ed-changes", "git-compare", tr("Open Changes"), () => openDiff({ ...a, root: r.root, rel, staged: false, untracked: Boolean(f?.untracked), letter: this.decoFor(tab.path), preview: false })));
    }
    if (tab?.kind === "diff") {
      out.push(iconButton(t, "ed-open-file", "open-file", tr("Open File"), () => openFile({ space: this.space, root: tab.root, on: tab.on }, tab.path)));
      if (!tab.hash) out.push(tab.staged
        ? iconButton(t, "ed-unstage", "minus", "Unstage", () => perform("git.unstage", { ...a, paths: [tab.rel] }))
        : iconButton(t, "ed-stage", "plus", "Stage", () => perform("git.stage", { ...a, paths: [tab.rel] })));
    }
    if (tab && tab.kind !== "log" && (tab.kind !== "file" || doc?.state))
      out.push(iconButton(t, "ed-remark-open", "comment", tab.kind === "file" ? tr("Remark to the agent on the selected lines (Ctrl+Shift+M)") : tr("Remark to the agent: click a line or drag over several (Ctrl+Shift+M)"), (_e, cx) => this.openRemark(cx), { active: this.remark?.id === tab.id }));
    if (!center().terminal) out.push(iconButton(t, "ed-terminal", "terminal", tr("Show Terminal (Ctrl+`)"), () => hideEditor()));
    out.push(iconButton(t, "ed-more", "ellipsis", tr("More…"), () => tab && openMenu("editor-tab", { id: tab.id, kind: tab.kind, path: tab.path, root: tab.root, on: tab.on, space: this.space, rel: tab.rel, staged: tab.staged, untracked: tab.untracked })));
    return out;
  }

  // Rows of a virtual list take no handlers: the row under the pointer is worked out from its place.
  pickRow(e, height, count) {
    const zoom = settings().zoom ?? 1;
    return Math.max(0, Math.min(count - 1, Math.floor(((e.local_position?.y ?? 0) / zoom + this.diffScroll.offset().y) / height)));
  }

  pickEnd(cx) {
    if (!this.picked?.dragging) return;
    this.picked = { ...this.picked, dragging: false };
    if (this.remarkPlace(activeTab(this.space), docs.get(this.picked.id))) this.openRemark(cx);
    else { this.picked = null; cx.notify(); }
  }

  diffView(t, doc, size) {
    const id = doc.tab.id, picked = this.picked?.id === id ? this.picked : null;
    const height = Math.ceil(size * 1.5), cw = size * 0.6;
    const gutter = Math.ceil(doc.gutter * cw) + 10;
    const width = Math.max(400, doc.longest * cw + gutter * 2 + 40);
    const add = isDark() ? "#2ea04326" : "#2ea04322", del = isDark() ? "#f8514926" : "#f8514922";
    const row = (r, i) => {
      const on = picked && i >= Math.min(picked.a, picked.b) && i <= Math.max(picked.a, picked.b);
      if (r.kind === "file") return h_flex().w_full().h(height).px(12).gap(8).items_center().bg(t.raised).border_t(1).border_color(t.border)
        .child(fileIcon(baseName(r.text), 15)).child(div().font_medium().child(r.text));
      if (r.kind === "@") return div().w_full().h(height).px(12).flex().items_center().bg(isDark() ? "#3794ff14" : "#0078d40f").text_color(t.dim).child(r.text);
      if (r.kind === "note") return div().w_full().h(height).px(12).flex().items_center().text_color(t.dim).child(r.text);
      return h_flex().w_full().h(height).items_center()
        .when(r.kind === "+", (e) => e.bg(add)).when(r.kind === "-", (e) => e.bg(del)).when(Boolean(on), (e) => e.bg(isDark() ? "#0078d466" : "#0078d440"))
        .child(div().w(gutter).flex_none().pr(6).text_right().text_color(t.dim).child(r.old === undefined ? "" : String(r.old)))
        .child(div().w(gutter).flex_none().pr(6).text_right().text_color(t.dim).child(r.next === undefined ? "" : String(r.next)))
        .child(div().w(16).flex_none().text_color(r.kind === "+" ? gitColor("A") : r.kind === "-" ? gitColor("D") : t.dim).child(r.kind === " " ? "" : r.kind))
        .child(div().flex_1().min_w(0).whitespace_nowrap().child(r.text));
    };
    const rows = doc.rows ?? [];
    return div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .child(div().id("ed-diff-x").size_full().overflow_x_scrollbar()
        .on_mouse_down("left", (e, cx) => {
          const at = this.pickRow(e, height, rows.length);
          this.picked = { id, a: e.modifiers?.shift && picked ? picked.a : at, b: at, dragging: true };
          cx.notify();
        })
        .on_window_mouse_move((e, cx) => {
          if (!this.picked?.dragging) return;
          if (e.pressed_button !== "left") { this.pickEnd(cx); return; }
          const at = this.pickRow(e, height, rows.length);
          if (at !== this.picked.b) { this.picked = { ...this.picked, b: at }; cx.notify(); }
        })
        .on_window_mouse_up("left", (_e, cx) => this.pickEnd(cx))
        .child(div().w(width).min_w_full().h_full().child(v_virtual_list("ed-diff", rows.length, height, (i) => String(i), (range) => rows.slice(range.start, range.end).map((r, k) => row(r, range.start + k))).track_scroll(this.diffScroll).size_full())))
      .child(Scrollbar.vertical("ed-diff").viewport_from_layout().absolute().inset_0());
  }

  commitHeader(t, doc) {
    const c = doc.commit;
    if (!c) return div();
    const [subject, ...rest] = c.message.split("\n");
    return v_flex().flex_none().px(16).py(10).gap(4).border_b(1).border_color(t.border).bg(t.background)
      .child(div().text_size(14).font_semibold().child(subject ?? ""))
      .when(rest.join("\n").trim().length > 0, (el) => el.child(div().text_size(12.5).text_color(t.muted).line_height("18px").child(rest.join("\n").trim())))
      .child(h_flex().gap(10).text_size(12).text_color(t.dim)
        .child(div().child(c.author))
        .child(div().child(relativeTime(c.at)))
        .child(div().font_family(settings().font_family ?? "JetBrains Mono").child(c.hash.slice(0, 12))));
  }

  conflictBar(t, doc) {
    const c = doc.conflict;
    if (!c && !doc.deleted) return null;
    const button = (id, label, action) => div().id(id).h(22).px(10).flex().items_center().rounded(3).cursor_pointer()
      .bg(t.raised).border_1().border_color(t.input).text_size(12).hover((s) => s.bg(t.hover)).on_click(action).child(label);
    const text = doc.deleted && !c ? tr("The file was deleted on disk. Saving will create it again.")
      : c.kind === "external" ? tr("The file changed on disk (for example, an agent edited it), and you have unsaved edits.")
      : c.kind === "readonly" ? (doc.big ? tr("The file is too big to edit, so it is read-only.") : tr("The file is on another machine, so it is read-only."))
      : /changed outside|stale|expected/i.test(c.message ?? "") ? tr("Not saved: the file changed on disk (for example, an agent edited it). Your edits are still in the editor.")
      : tr("Couldn't save: {0}", c.message ?? "");
    return h_flex().flex_none().min_h(30).px(12).py(4).gap(8).items_center().bg(isDark() ? "#4b3b0a" : "#fff4ce").text_size(12.5)
      .child(icon("warning", 16).text_color("#cca700"))
      .child(div().flex_1().min_w(0).child(text))
      .when(c?.kind === "external" || c?.kind === "save", (el) => el
        .child(button("ed-overwrite", tr("Overwrite with My Edits"), (_e, cx) => this.save(doc, cx, true)))
        .child(button("ed-reload", tr("Load from Disk"), (_e, cx) => this.revert(doc, cx))))
      .child(button("ed-dismiss", tr("Dismiss"), (_e, cx) => { doc.conflict = null; doc.deleted = false; cx.notify(); }));
  }

  askDialog(t) {
    const ask = this.asking;
    const names = ask.dirty.map((id) => baseName(docs.get(id)?.tab.path ?? id));
    const button = (id, label, primary, action) => div().id(id).h(28).px(14).flex().items_center().rounded(4).cursor_pointer()
      .bg(primary ? BLUE : t.raised).text_color(primary ? "#ffffff" : t.foreground).border_1().border_color(primary ? BLUE : t.input)
      .text_size(12.5).hover((s) => s.opacity(0.88)).on_click(action).child(label);
    return div().absolute().inset_0().bg("#00000066").flex().items_center().justify_center()
      .child(v_flex().id("ed-ask").w(440).p(18).gap(12).rounded(6).bg(t.popover).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().gap(10).items_center().child(icon("warning", 20).text_color("#cca700"))
          .child(div().flex_1().text_size(14).font_semibold().child(names.length === 1 ? tr("Save changes to “{0}”?", names[0]) : tr("Save changes to {0} files?", names.length))))
        .child(div().text_color(t.muted).child(tr("Your changes will be lost if you don't save them.")))
        .child(h_flex().justify_end().gap(8)
          .child(button("ed-ask-cancel", tr("Cancel"), false, (_e, cx) => { this.asking = null; cx.notify(); }))
          .child(button("ed-ask-drop", tr("Don't Save"), false, (_e, cx) => this.close(ask.ids, cx, true)))
          .child(button("ed-ask-save", tr("Save"), true, (_e, cx) => {
            cx.spawn(async (cx) => {
              for (const id of ask.dirty) await this.save(docs.get(id), cx);
              if (ask.dirty.every((id) => !docs.get(id)?.dirty)) this.close(ask.ids, cx, true);
            });
          }))));
  }

  empty(t) {
    const line = (id, label, keys, action) => h_flex().id(id).gap(16).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(action)
      .child(div().w(220).text_right().child(label)).child(div().w(160).text_color(t.dim).child(keys));
    const a = { root: this.ws?.root, on: this.ws?.on ?? null, space: this.space };
    return v_flex().size_full().items_center().justify_center().gap(10).bg(t.background).text_color(t.muted).text_size(13)
      .child(icon("files", 72).text_color(t.border).mb(14))
      .child(line("em-terminal", center().terminal ? tr("Hide Editor") : tr("Show Terminal"), "Ctrl+`", () => hideEditor()))
      .child(line("em-quick", tr("Go to File"), tr("Palette: Go to File"), () => perform("editor.quickOpen", a)))
      .child(line("em-palette", tr("All Commands"), "Ctrl+Shift+P", () => run("app.palette")));
  }

  render(cx) {
    this.seen = bus.v;
    const ws = this.ws = workspace(cx);
    const t = theme();
    const s = settings();
    const size = s.font_size ?? 14;

    // A different tab or space chosen elsewhere (the tab strip, the agents list) shows its terminal.
    const f = focused();
    const where = `${f?.space ?? ""}|${f?.tab ?? ""}`;
    if (this.where !== undefined && where !== this.where) showTerminal();
    this.where = where;

    const cmd = poked("editor-cmd");
    // Editor state changes only between frames: run requests from other parts in a task.
    if (cmd && cmd.n !== this.cmdSeen) { this.cmdSeen = cmd.n; if (cmd.space === this.space) cx.timer.after(1, (cx) => this.command(cmd.cmd, cmd.id, cx)); }

    const state = this.space ? spaceEditors(this.space) : { tabs: [], active: null };
    const tab = state.tabs.find((x) => x.id === state.active) ?? state.tabs[0] ?? null;
    const doc = tab ? this.ensure(tab, cx) : null;
    editorInfo.active = doc;

    if (doc?.state && tab.reveal && tab.reveal.n !== doc.revealed) {
      doc.revealed = tab.reveal.n;
      // A log opens at the chosen step, else where its error is.
      const log = tab.kind === "log", reveal = log ? { line: doc.steps.get(tab.reveal.step) ?? doc.trouble ?? 1 } : tab.reveal;
      const go = (line) => {
        if (!doc.state) return;
        const off = offsetOf(doc.state.value(), line, reveal.col);
        try { doc.state.set_selected_range({ start: off, end: off + (reveal.len ?? 0) }); } catch {}
        doc.state.focus();
      };
      // The editor scrolls no further than it must, so the lines that follow a log's place come into view first.
      if (log) cx.timer.after(1, () => go(reveal.line + 12));
      cx.timer.after(log ? 80 : 1, () => go(reveal.line));
    }
    if (tab && this.activeSeen !== tab.id) {
      this.activeSeen = tab.id;
      const i = state.tabs.findIndex((x) => x.id === tab.id);
      if (i >= 0) this.tabScroll.scroll_to_item(i);
      if (doc?.state) this.checkedAt = 0;
    }

    const root = v_flex().id("vsc-editor").size_full().min_h(0).bg(t.background).text_color(t.foreground).relative()
      .key_context("VscEditor")
      .on_action("vscode::Save", (_e, cx) => doc && this.save(doc, cx))
      .on_action("vscode::Close", (_e, cx) => tab && this.close([tab.id], cx))
      .on_action("vscode::Wrap", (_e, cx) => tab && this.command("wrap", tab.id, cx))
      .on_action("vscode::Preview", (_e, cx) => tab && this.command("preview", tab.id, cx))
      .on_action("vscode::Remark", (_e, cx) => this.openRemark(cx))
      .on_action("vscode::Terminal", () => hideEditor());
    if (!state.tabs.length) return root.child(this.empty(t));

    let body;
    if (!doc || doc.loading) body = div().p(20).text_color(t.dim).child(tr("Loading…"));
    else if (doc.error) body = v_flex().size_full().items_center().justify_center().gap(8).text_color(t.muted).child(icon("info", 28).text_color(t.dim)).child(doc.error);
    else if (tab.kind === "file" && doc.image)
      body = this.imageView(t, doc);
    else if (tab.kind === "file" && doc.preview)
      body = v_flex().id("ed-md").flex_1().min_h(0).overflow_y_scrollbar().px(40).py(24)
        .child(div().max_w(900).child(TextView.markdown(`ed-md-${tab.id}`, doc.state.value()).selectable(true).text_size(Math.max(13, size * 0.85))));
    else if (tab.kind === "file" || tab.kind === "log")
      body = Editor.new(doc.state).font_family(s.font_family ?? "JetBrains Mono").text_size(size).flex_1().min_h(0);
    else body = v_flex().flex_1().min_h(0).when(tab.kind === "commit", (el) => el.child(this.commitHeader(t, doc))).child(this.diffView(t, doc, Math.max(12, size * 0.8)));

    const bar = doc ? this.conflictBar(t, doc) : null;
    return root
      .child(h_flex().h(35).flex_none().bg(t.chrome)
        .child(h_flex().id("ed-tab-strip").flex_1().min_w(0).h_full().overflow_x_scroll().track_scroll(this.tabScroll)
          .on_scroll_wheel((e, cx) => { /* wheel scrolls the strip sideways */ })
          .children(state.tabs.map((x, i) => this.tabItem(t, x, x.id === tab.id, i)))
          .child(div().flex_1().h_full().border_b(1).border_color(t.border)))
        .child(h_flex().h_full().flex_none().px(6).gap(2).items_center().border_b(1).border_color(t.border).children(this.actions(t, tab, doc))))
      .child(this.crumbs(t, tab))
      .when(Boolean(bar), (el) => el.child(bar))
      .child(body)
      .when(this.remark?.id === tab.id, (el) => el.child(this.remarkBar(t, tab)))
      .when(Boolean(this.asking), (el) => el.child(this.askDialog(t)));
  }
}
