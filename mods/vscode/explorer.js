// The Explorer: the workspace's tree with git decorations, VSCode's single-click preview and
// double-click open, a context menu, drag to a terminal, and the open file revealed.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { theme, checking } from "herdr";
import { tr } from "./i18n.js";
import {
  icon, attach, workspace, repoOf, bus, listDirectory, listFolders, shownPath, joinPath, relPath, baseName, dirName, decorations, isIgnored, changedSince,
  gitColor, fileIcon, openFile, activeTab, iconButton, viewTitle, poked, markDirty,
} from "./common.js";
import { openMenu, perform } from "./actions.js";

const ROW = 22, INDENT = 8, PAD = 4, MAX_ROWS = 3000;

export class Explorer {
  constructor(view, cx) {
    this.view = view;
    this.lists = new Map();
    this.open = new Set();
    this.key = null;
    this.selected = null;
    this.rootClosed = false;
    this.loadedAt = 0;
    this.scroll = ScrollHandle.new();
    attach(this, view, cx);
  }

  // Reload only the folders whose entries changed (an agent may write files all the time).
  tick(cx) {
    if (!this.root || this.loading) return;
    const r = repoOf(this.ws), fs = r?.fs ?? 0, now = Date.now();
    const watched = Boolean(r?.watch && !r.watchBroken);
    if (now - this.loadedAt > (watched ? 60000 : 8000)) { this.fsSeen = fs; this.reload(cx); return; }
    if (fs === this.fsSeen || now - this.loadedAt < 1000) return;
    const changed = changedSince(r, this.fsSeen);
    this.fsSeen = fs;
    if (!changed) { this.reload(cx); return; }
    const folders = new Set();
    for (const abs of changed) {
      const rel = relPath(this.root, abs);
      if (rel === abs || rel.startsWith(".git/") || rel === ".git") continue;
      const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      if (this.lists.has(parent)) folders.add(parent);
    }
    if (folders.size) this.reload(cx, [...folders]);
  }

  storeKey() { return `expanded:${this.key}`; }
  restore() {
    try { return new Set(JSON.parse(localStorage.getItem(this.storeKey()) ?? "[]")); } catch { return new Set(); }
  }
  persist() { if (!checking()) localStorage.setItem(this.storeKey(), JSON.stringify([...this.open].slice(0, 400))); }

  visit(ws, cx) {
    this.key = JSON.stringify([ws.on, ws.root]);
    this.root = ws.root; this.on = ws.on;
    this.lists = new Map(); this.open = this.restore(); this.error = null; this.loadedAt = 0; this.selected = null;
    this.revealed = null;
    this.reload(cx);
  }

  shown(rel) {
    let i = rel.lastIndexOf("/");
    while (i > 0) {
      if (!this.open.has(rel.slice(0, i))) return false;
      i = rel.lastIndexOf("/", i - 1);
    }
    return true;
  }

  reload(cx, only = null) {
    const key = this.key, root = this.root, on = this.on;
    if (!root || checking()) return;
    this.loading = true;
    this.loadedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const rels = (only ?? ["", ...[...this.open].sort()]).filter((rel) => !rel || this.shown(rel));
        let failed = null;
        await listFolders(rels.map((rel) => joinPath(root, rel)), on, (i, res) => {
          const rel = rels[i];
          if (this.key !== key) return false;
          if (res.entries) this.lists.set(rel, res.entries);
          else if (!rel) failed = res.error;
          else { this.open.delete(rel); this.lists.delete(rel); }
        });
        if (failed) throw new Error(failed);
        if (this.key === key) this.error = null;
      } catch (e) {
        if (this.key === key) this.error = String(e?.message ?? e);
      } finally {
        if (this.key === key) { this.loading = false; this.loadedAt = Date.now(); }
        cx.notify();
      }
    });
  }

  loadFolder(rel, cx) {
    const key = this.key;
    cx.spawn(async (cx) => {
      try {
        const entries = await listDirectory(joinPath(this.root, rel), this.on);
        if (this.key === key) this.lists.set(rel, entries);
      } catch (e) {
        if (this.key === key) { this.open.delete(rel); this.error = String(e?.message ?? e); }
      }
      cx.notify();
    });
  }

  toggle(rel, cx) {
    if (this.open.has(rel)) this.open.delete(rel);
    else {
      this.open.add(rel);
      if (!this.lists.has(rel)) this.loadFolder(rel, cx);
    }
    this.persist();
    cx.notify();
  }

  // Opens the folders down to a path and selects it.
  reveal(abs, cx) {
    if (!this.root) return;
    const rel = relPath(this.root, abs);
    if (!rel || rel === abs) return;
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!this.open.has(dir)) this.open.add(dir);
      if (!this.lists.has(dir)) this.loadFolder(dir, cx);
    }
    this.selected = rel;
    this.scrollTo = rel;
    this.persist();
  }

  rows(rel, depth, out) {
    const entries = this.lists.get(rel);
    if (!entries) {
      if (rel) out.push({ path: `${rel}/…`, name: tr("Loading…"), loading: true, depth });
      return out;
    }
    for (const e of entries) {
      if (out.length >= MAX_ROWS) break;
      const path = rel ? `${rel}/${e.name}` : e.name, open = e.dir && this.open.has(path);
      out.push({ path, name: e.name, dir: e.dir, depth, open });
      if (open) this.rows(path, depth + 1, out);
    }
    return out;
  }

  click(row, e, cx) {
    this.selected = row.path;
    if (row.dir) this.toggle(row.path, cx);
    else {
      const abs = joinPath(this.root, row.path);
      this.revealed = abs;
      openFile(this.ws, abs, { preview: e.click_count < 2 });
    }
    cx.notify();
  }

  targetDir() {
    if (!this.selected) return this.root;
    const row = this.flat?.find((r) => r.path === this.selected);
    return joinPath(this.root, row?.dir ? this.selected : dirName(this.selected));
  }

  row(row, t, deco, ctx) {
    if (row.loading) {
      return h_flex().h(ROW).items_center().pl(PAD + row.depth * INDENT + 22).text_size(12).text_color(t.dim).child(row.name);
    }
    const abs = joinPath(this.root, row.path);
    const k = row.dir ? deco?.dirs.get(row.path) : deco?.files.get(row.path);
    const ignored = !k && isIgnored(deco, row.path);
    const color = k ? gitColor(k) : ignored ? gitColor("I") : t.foreground;
    const selected = this.selected === row.path, current = ctx.active === abs;
    const guides = [];
    for (let d = 0; d < row.depth; d++) guides.push(div().absolute().top(0).bottom(0).left(PAD + d * INDENT + 8).w(1).bg(t.border).opacity(0.7));
    return h_flex().id(`ex-${row.path}`).h(ROW).flex_none().w_full().relative().items_center().pr(10).cursor_pointer().text_size(13)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected && current, (el) => el.bg(t.hover))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((e, cx) => this.click(row, e, cx))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.selected = row.path;
        openMenu("explorer-item", { ...ctx.args, path: abs, dir: row.dir });
        cx.notify();
      })
      .drag_paths([shownPath(abs, this.on)], { on: this.on })
      .children(guides)
      .child(div().w(PAD + row.depth * INDENT).flex_none())
      .child(div().w(16).h(ROW).flex_none().flex().items_center().justify_center()
        .when(row.dir, (el) => el.child(icon(row.open ? "chevron-down" : "chevron-right", 14).text_color(t.muted))))
      .when(!row.dir, (el) => el.child(div().mr(6).flex_none().child(fileIcon(row.name, 16))))
      .when(row.dir, (el) => el.child(div().w(2).flex_none()))
      .child(div().flex_1().min_w(0).truncate().text_color(color).when(ignored, (el) => el.opacity(0.8)).child(row.name))
      .when(Boolean(k), (el) => el.child(row.dir
        ? div().w(14).flex_none().flex().justify_end().child(div().size(6).rounded_full().bg(color))
        : div().w(14).flex_none().text_right().text_size(11).font_medium().text_color(color).child(k)));
  }

  render(cx) {
    this.seen = bus.v;
    const ws = this.ws = workspace(cx);
    const t = theme();
    if (ws?.root && JSON.stringify([ws.on, ws.root]) !== this.key) this.visit(ws, cx);
    const args = { root: ws?.root ?? null, on: ws?.on ?? null, space: ws?.space ?? null };

    // Requests from other parts: reveal a new file, refresh after a delete.
    const reveal = poked("explorer-reveal");
    if (reveal && reveal.n !== this.revealPoke) {
      this.revealPoke = reveal.n;
      if (reveal.root === this.root) { this.reload(cx); this.reveal(reveal.path, cx); }
    }
    const refresh = poked("explorer-refresh");
    if (refresh && refresh.n !== this.refreshPoke) { this.refreshPoke = refresh.n; this.reload(cx); }

    // VSCode's autoReveal: the active editor's file is shown and selected.
    const act = ws?.space ? activeTab(ws.space) : null;
    const activePath = act?.kind === "file" ? act.path : null;
    if (activePath && activePath !== this.revealed && this.root) {
      this.revealed = activePath;
      this.reveal(activePath, cx);
    }

    const deco = decorations(repoOf(ws)?.status);
    const rows = this.rootClosed || !this.root ? [] : this.rows("", 0, []);
    this.flat = rows;
    if (this.scrollTo) {
      const i = rows.findIndex((r) => r.path === this.scrollTo);
      if (i >= 0) { this.scroll.scroll_to_item(i); this.scrollTo = null; }
    }
    const rootName = ws?.root ? baseName(ws.root) : "";
    const ctx = { active: activePath, args };
    const note = !ws ? tr("No active space") : !ws.root ? tr("Looking up the folder…") : this.error ? this.error
      : !this.lists.has("") ? tr("Loading…") : !rows.length && !this.rootClosed ? tr("The folder is empty") : null;

    return v_flex().id("vsc-explorer").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(viewTitle(t, "EXPLORER", [
        iconButton(t, "ex-quick", "search", tr("Go to File…"), () => perform("editor.quickOpen", args)),
        iconButton(t, "ex-more", "ellipsis", tr("More…"), () => ws?.root && openMenu("explorer", args)),
      ]))
      .child(h_flex().id("ex-root").h(22).flex_none().pl(2).pr(6).gap(1).items_center().cursor_pointer()
        .on_click((_e, cx) => { this.rootClosed = !this.rootClosed; cx.notify(); })
        .child(icon(this.rootClosed ? "chevron-right" : "chevron-down", 16).text_color(t.foreground))
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_bold().child(rootName.toUpperCase()))
        .when(Boolean(ws?.root), (el) => el
          .child(iconButton(t, "ex-new-file", "new-file", tr("New File…"), () => perform("fs.newFileAsk", { ...args, dir: this.targetDir() }), { size: 20, iconSize: 15 }))
          .child(iconButton(t, "ex-new-folder", "folder-plus", tr("New Folder…"), () => perform("fs.newFolderAsk", { ...args, dir: this.targetDir() }), { size: 20, iconSize: 15 }))
          .child(iconButton(t, "ex-refresh", "refresh", tr("Refresh"), (_e, cx) => { this.reload(cx); markDirty(repoOf(ws)); }, { size: 20, iconSize: 15 }))
          .child(iconButton(t, "ex-collapse", "collapse-all", tr("Collapse All Folders"), (_e, cx) => { this.open.clear(); this.persist(); cx.notify(); }, { size: 20, iconSize: 15 }))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("vsc-tree").size_full().overflow_y_scroll().track_scroll(this.scroll)
          .children(rows.map((row) => this.row(row, t, deco, ctx)))
          .when(rows.length >= MAX_ROWS, (el) => el.child(div().px(20).py(4).text_size(11.5).text_color(t.dim).child(tr("Showing the first {0} rows. Collapse folders you don't need", MAX_ROWS)))))
        .child(Scrollbar.vertical("vsc-tree").absolute().inset_0())
        .when(Boolean(note), (el) => el.child(div().absolute().top(6).left(20).right(12).text_size(12).text_color(t.dim).child(note))));
  }
}
