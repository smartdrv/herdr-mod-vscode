// The GRAPH section of Source Control, after VSCode's: which branches it shows, go to the current
// commit, fetch, pull, push, refresh, and commits that unfold into their files (a list or a tree).
import { div } from "gpui-kit";
import { h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, settings } from "herdr";
import { tr } from "./i18n.js";
import {
  icon, bump, baseName, dirName, joinPath, gitColor, fileIcon, iconButton, ops, READ, relativeTime, openFile, activeTab, graphPrefs, graphFilter,
} from "./common.js";
import { openMenu, perform, pick, openDiff } from "./actions.js";
import { lanes, withChanges, parseRefs, parseNameStatus, treeRows, shortRef, REF_COLORS } from "./graph-model.js";

const LANE = 11, ROW = 22, MAX_COLS = 7, PAGE = 400;
const DARK_TEXT = "#1e1e1e";
const CHANGES = { incoming: "Incoming Changes", outgoing: "Outgoing Changes" };

export class Graph {
  constructor(scm) {
    this.scm = scm;
    this.open = localStorage.getItem("graph.open") !== "false";
    this.height = Number(localStorage.getItem("graph.height")) || 260;
    this.scroll = VirtualListScrollHandle.new();
    this.expanded = new Set();
    this.closedDirs = new Set();
    this.hover = null;
    this.selected = null;
    this.pressed = null;
  }

  // ------------------------------------------------------------ data

  tick(cx) {
    const r = this.scm.r;
    if (!r || !r.status || !this.open || r.graphLoading) return;
    if (this.seeking && !r.graphDirty) this.seek(r, cx);
    // Unfolded incoming or outgoing changes get new files when a branch moves.
    for (const c of r.graph ?? []) if (c.kind && this.expanded.has(c.hash) && !r.commitFiles?.has(c.filesKey)) this.loadFiles(r, c, cx);
    if (r.graphDirty || Date.now() - r.graphAt > 60000) this.load(r, cx);
  }

  load(r, cx) {
    r.graphLoading = Date.now();
    r.graphDirty = false;
    cx.spawn(async () => {
      try {
        const git = (args) => exec("git", [...READ, ...args], { cwd: r.root, on: r.on, timeout: 30000 });
        const st = r.status, limit = r.graphLimit ?? PAGE;
        const [refList, baseConfig] = await Promise.all([
          git(["for-each-ref", "--format=%(refname)%1f%(symref)%1f%(objectname)", "refs/heads", "refs/remotes", "refs/tags"]),
          st.branch ? git(["config", "--get", `branch.${st.branch}.vscode-merge-base`]) : null,
        ]);
        const refs = (refList.code === 0 ? refList.stdout.split("\n") : []).filter(Boolean).map((line) => line.split("\x1f"));
        const known = new Map(refs), oids = new Map(refs.map(([full, , oid]) => [full, oid]));
        const find = (short) => (short ? [`refs/remotes/${short}`, `refs/heads/${short}`].find((full) => known.has(full)) ?? null : null);
        const current = st.branch ? `refs/heads/${st.branch}` : null;
        const upstream = find(st.upstream);
        // The base: what VSCode remembers for the branch, else the remote's default branch.
        let base = find(baseConfig?.code === 0 ? baseConfig.stdout.trim() : null) ?? (known.get("refs/remotes/origin/HEAD") || null) ?? find("origin/main") ?? find("origin/master");
        if (base === upstream || base === current || !known.has(base)) base = null;

        const filter = graphFilter(r);
        const chosen = Array.isArray(filter) ? filter.filter((full) => known.has(full)) : [];
        const revs = filter === "all" ? ["HEAD", "--branches", "--remotes", "--tags"]
          : chosen.length ? chosen : ["HEAD", ...[upstream, base].filter(Boolean)];

        const res = await git(["log", "--topo-order", "--decorate=full", "-n", String(limit + 1), "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s", ...revs, "--"]);
        if (res.code !== 0) {
          r.graph = [];
          r.graphMore = false;
          r.graphError = /does not have any commits|unknown revision|bad revision/i.test(res.stderr) ? tr("No commits yet") : res.stderr.trim();
          return;
        }
        const set = async (range) => {
          if (!upstream) return new Set();
          const out = await git(["rev-list", range, "--"]);
          return new Set(out.code === 0 ? out.stdout.split("\n").filter(Boolean) : []);
        };
        const [incoming, outgoing] = await Promise.all([set(`HEAD..${upstream}`), set(`${upstream}..HEAD`)]);
        const parted = incoming.size || outgoing.size ? await git(["merge-base", "HEAD", upstream]) : null;
        const colorOf = (full) => (full === current ? REF_COLORS.current : full === upstream ? REF_COLORS.upstream : full === base ? REF_COLORS.base : null);
        const lines = res.stdout.split("\n").filter(Boolean);
        const refColor = new Map([["incoming", REF_COLORS.upstream], ["outgoing", REF_COLORS.current]]);
        const commits = lines.slice(0, limit).map((line) => {
          const [hash, parents, author, at, d, subject] = line.split("\x1f");
          const refs = parseRefs(d).map((ref) => ({ ...ref, color: colorOf(ref.full) }));
          const rank = (ref) => (ref.color ? Object.values(REF_COLORS).indexOf(ref.color) : ref.kind === "tag" ? 3 : 4);
          refs.sort((a, b) => rank(a) - rank(b));
          if (hash === st.oid) refColor.set(hash, REF_COLORS.current);
          else if (refs[0]?.color) refColor.set(hash, refs[0].color);
          return { hash, parents: (parents ?? "").split(" ").filter(Boolean), author, at: Number(at), refs, subject: subject ?? "",
            head: hash === st.oid };
        });
        r.graph = lanes(withChanges(commits, { head: st.oid, upstream: oids.get(upstream), base: parted?.code === 0 ? parted.stdout.trim() : null, incoming, outgoing }), refColor);
        r.graphMore = lines.length > limit;
        r.graphError = null;
      } catch (e) {
        r.graphError = String(e?.message ?? e);
      } finally {
        r.graphLoading = 0;
        r.graphAt = Date.now();
        bump();
      }
    });
  }

  // A commit's files against its first parent; a commit never changes, so they are kept.
  loadFiles(r, c, cx) {
    const cache = r.commitFiles ??= new Map();
    const key = c.filesKey ?? c.hash, had = cache.get(key);
    if (had && !had.error) return;
    cache.set(key, { loading: true });
    cx.spawn(async () => {
      let next;
      try {
        const { hash, parent } = this.ends(c);
        const args = parent
          ? ["diff", "--no-ext-diff", "--name-status", "-z", "-M", parent, hash, "--"]
          : ["diff-tree", "--root", "-r", "--no-commit-id", "--name-status", "-z", c.hash, "--"];
        const res = await exec("git", [...READ, ...args], { cwd: r.root, on: r.on, timeout: 30000 });
        next = res.code === 0 ? { files: parseNameStatus(res.stdout) } : { error: res.stderr.trim() || `exit ${res.code}` };
      } catch (e) { next = { error: String(e?.message ?? e) }; }
      cache.set(key, next);
      bump();
    });
  }

  // What a row compares: a commit with its first parent, or all incoming or outgoing changes.
  ends(c) { return c.kind ? { hash: c.tip, parent: c.base } : { hash: c.hash, parent: c.parents[0] ?? null }; }

  // What the list shows, top to bottom. Keys name rows across redraws.
  rows(r) {
    const tree = graphPrefs().view === "tree", out = [];
    for (const c of r.graph ?? []) {
      out.push({ key: `c:${c.hash}`, c });
      if (!this.expanded.has(c.hash)) continue;
      const data = r.commitFiles?.get(c.filesKey ?? c.hash);
      if (!data?.files?.length) {
        out.push({ key: `n:${c.hash}`, c, note: data?.error ?? (data?.files ? tr("No changed files") : tr("Loading…")) });
        continue;
      }
      const list = tree ? treeRows(data.files, (dir) => this.closedDirs.has(`${c.hash}:${dir}`)) : data.files.map((file) => ({ file, depth: 0 }));
      for (const x of list) out.push({ ...x, c, tree, key: x.file ? `f:${c.hash}:${x.file.path}` : `d:${c.hash}:${x.dir}` });
    }
    if (r.graphMore) out.push({ key: "more", more: true });
    return out;
  }

  // ------------------------------------------------------------ actions

  fileArgs(row) {
    const { c, file } = row, r = this.scm.r;
    return this.scm.args({ rel: file.path, orig: file.orig ?? null, path: joinPath(r.root, file.path), letter: file.letter, ...this.ends(c), range: c.kind ?? null });
  }

  press(row, r, cx) {
    // A list reports no click count: the same row twice in a moment is a double click.
    const now = Date.now(), twice = this.pressed?.key === row.key && now - this.pressed.at < 400;
    this.pressed = { key: row.key, at: now };
    this.selected = row.key;
    if (row.more) { r.graphLimit = (r.graphLimit ?? PAGE) + PAGE; r.graphDirty = true; }
    else if (row.file) openDiff({ ...this.fileArgs(row), preview: !twice });
    else if (row.dir) this.toggle(this.closedDirs, `${row.c.hash}:${row.dir}`);
    else if (!row.note) {
      this.toggle(this.expanded, row.c.hash);
      if (this.expanded.has(row.c.hash)) this.loadFiles(r, row.c, cx);
    }
    cx.notify();
  }

  // Goes to the current commit, reading further back until the graph holds it.
  seek(r, cx) {
    const rows = this.rows(r), at = rows.findIndex((row) => row.c?.head);
    this.seeking = at < 0 && Boolean(r.graphMore);
    if (this.seeking) { r.graphLimit = (r.graphLimit ?? PAGE) * 2; r.graphDirty = true; return; }
    if (at < 0) return;
    this.selected = rows[at].key;
    this.scroll.scroll_to_item(at, "center");
    cx.notify();
  }

  toggle(set, key) { if (!set.delete(key)) set.add(key); }

  menu(row) {
    if (row.file) openMenu("graph-file", this.fileArgs(row));
    else if (row.c?.kind && !row.dir && !row.note) openMenu("graph-changes", this.changesArgs(row.c));
    else if (row.c && !row.dir && !row.note) openMenu("graph", this.scm.args({ hash: row.c.hash, subject: row.c.subject }));
  }

  changesArgs(c) { return this.scm.args({ ...this.ends(c), range: c.kind, title: CHANGES[c.kind] }); }

  showCommit(c) { if (c.kind) perform("git.showChanges", this.changesArgs(c)); else perform("git.showCommit", this.scm.args({ hash: c.hash, subject: c.subject })); }

  // ------------------------------------------------------------ rows

  lines(c, content) { return div().relative().w(Math.min(MAX_COLS, content) * LANE + 6).h(ROW).flex_none(); }

  commitRow(t, c) {
    const H = ROW, mid = H / 2;
    const x = (i) => 3 + i * LANE + LANE / 2;
    const parts = [];
    const vline = (i, top, bottom, color) => i < MAX_COLS && parts.push(div().absolute().left(x(i) - 1).w(2).top(top).h(bottom - top).bg(color));
    c.before.forEach((h, i) => { if (h && i !== c.col && !c.joins.includes(i)) vline(i, 0, H, c.beforeColors[i]); });
    if (c.had) vline(c.col, 0, mid, c.beforeColors[c.col]);
    if (c.parents.length) vline(c.col, mid, H, c.color);
    // A line that ends here (from above) or starts here (downwards) turns into the commit's row.
    const turn = (i, color, down) => {
      const right = i > c.col, a = Math.min(i, c.col), b = Math.max(i, c.col);
      if (b >= MAX_COLS) return;
      let el = div().absolute().left(right ? x(a) : x(a) - 1).w(x(b) - x(a) + 1).border_color(color);
      el = down ? el.top(mid - 1).h(mid + 1).border_t(2) : el.top(0).h(mid + 1).border_b(2);
      el = right ? el.border_r(2) : el.border_l(2);
      el = down ? (right ? el.rounded_tr(6) : el.rounded_tl(6)) : (right ? el.rounded_br(6) : el.rounded_bl(6));
      parts.push(el);
    };
    for (const j of c.joins) turn(j, c.beforeColors[j], false);
    for (const f of c.forks) turn(f, c.afterColors[f] ?? c.color, true);
    if (c.col < MAX_COLS) {
      const ring = (size, border) => div().absolute().left(x(c.col) - size / 2).top(mid - size / 2).size(size).rounded_full().bg(t.chrome).border(border).border_color(c.color);
      if (c.kind) parts.push(ring(12, 1.5).border_dashed(), div().absolute().left(x(c.col) - 2).top(mid - 2).size(4).rounded_full().bg(c.color));
      else if (c.head) parts.push(ring(12, 3));
      else if (c.parents.length > 1) parts.push(ring(10, 2));
      else parts.push(div().absolute().left(x(c.col) - 4).top(mid - 4).size(8).rounded_full().bg(c.color));
    }
    if (c.kind) {
      return this.shell(t, `c:${c.hash}`).tooltip(tr("{0}, commits: {1}\n{2} ↔ {3}", CHANGES[c.kind], c.count, c.base.slice(0, 10), c.tip.slice(0, 10)))
        .child(this.lines(c, c.width).children(parts))
        .child(div().flex_1().min_w(0).truncate().child(CHANGES[c.kind]));
    }
    const wide = (this.scm.size?.width ?? 300) >= 420;
    // Narrow: the first ref by name, the others as icons, as VSCode does.
    const pills = c.refs.slice(0, 4).map((ref, i) => {
      const named = i < (wide ? 3 : 1);
      return h_flex().h(16).px(named ? 5 : 3).gap(3).flex_none().items_center().rounded(8)
        .bg(ref.color ?? t.raised).text_color(ref.color ? DARK_TEXT : t.foreground).text_size(10.5).font_medium()
        .child(icon(ref.kind === "remote" ? "cloud" : ref.kind === "tag" ? "tag" : ref.kind === "head" ? "target" : "git-branch", 11))
        .when(named, (el) => el.child(div().min_w(0).max_w(wide ? 120 : 90).truncate().child(ref.name)));
    });
    const when = relativeTime(c.at);
    const about = [c.subject, `${c.author}, ${when === new Date(c.at * 1000).toLocaleDateString() ? "" : `${when}, `}${new Date(c.at * 1000).toLocaleString()}`,
      ...(c.refs.length ? [c.refs.map((ref) => ref.name).join(", ")] : []), c.hash.slice(0, 10)].join("\n");
    return this.shell(t, `c:${c.hash}`).tooltip(about)
      .child(this.lines(c, c.width).children(parts))
      .child(div().flex_1().min_w(70).truncate().text_color(t.foreground).when(c.head, (el) => el.font_semibold()).child(c.subject))
      .child(h_flex().flex_none().gap(3).children(pills))
      .when(wide, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${c.author.split(" ")[0]} · ${relativeTime(c.at)}`)));
  }

  shell(t, key) {
    return h_flex().id(`gr-${key}`).h(ROW).w_full().pr(8).gap(6).items_center().cursor_pointer().text_size(12.5)
      .when(this.selected === key || this.shown === key, (el) => el.bg(t.selected))
      .when(this.selected !== key && this.shown !== key, (el) => el.hover((s) => s.bg(t.hover)));
  }

  // A row under an unfolded commit: the graph's lines go on to its left.
  childRow(t, row) {
    const { c, file, dir } = row;
    const lines = this.lines(c, c.width).children(c.after.slice(0, MAX_COLS).flatMap((h, i) => (h
      ? [div().absolute().left(3 + i * LANE + LANE / 2 - 1).w(2).top(0).h(ROW).bg(c.afterColors[i])] : [])));
    const el = this.shell(t, row.key).child(lines);
    if (row.note) return el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(row.note));
    const indent = div().w(row.depth * 8).flex_none();
    if (dir) return el.child(indent).child(icon(row.closed ? "chevron-right" : "chevron-down", 14).text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(row.label));
    const name = baseName(file.path), gone = file.letter === "D";
    return el.when(row.tree, (e) => e.child(indent)).child(fileIcon(name, 16))
      .child(div().flex_none().max_w(200).truncate().text_color(gone ? t.muted : t.foreground).when(gone, (e) => e.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(row.tree ? "" : dirName(file.path)))
      .child(div().w(14).flex_none().text_right().text_size(11.5).font_medium().text_color(gitColor(file.letter)).child(file.letter));
  }

  // ------------------------------------------------------------ view

  title(t, r, rows, height) {
    const a = this.scm.args(), st = r.status, busy = ops.size > 0, filter = graphFilter(r);
    const current = st.branch ? `refs/heads/${st.branch}` : null;
    const shown = !Array.isArray(filter) || filter.includes(current);
    const head = rows.some((row) => row.c?.head);
    const label = filter === "all" ? "All" : filter === "auto" ? "Auto" : shortRef(filter[0]) + (filter.length > 1 ? ` +${filter.length - 1}` : "");
    const button = (id, glyph, text, action, disabled = false) => iconButton(t, id, glyph, text, action, { size: 22, iconSize: 15, disabled });
    return h_flex().id("graph-title").h(24).flex_none().pl(4).pr(8).gap(1).items_center().border_t(1).border_color(t.border).cursor_pointer()
      .on_click((_e, cx) => { if (this.dragged) return; this.open = !this.open; localStorage.setItem("graph.open", String(this.open)); if (this.open) r.graphDirty = true; cx.notify(); })
      .on_mouse_down("left", (e) => { this.dragged = false; if (this.open) this.drag = { y: e.position.y, h: height }; })
      .child(icon(this.open ? "chevron-down" : "chevron-right", 16))
      .child(div().flex_none().text_size(11).font_bold().child("GRAPH"))
      .when(this.open, (el) => el
        .child(h_flex().flex_1().min_w(0).pl(6).justify_end().child(h_flex().id("graph-refs").h(20).min_w(0).flex_shrink(1).px(4).gap(4).items_center().rounded(5).cursor_pointer().text_color(t.muted).text_size(12)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tr("Which branches the graph shows"))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => pick(a, { title: tr("Branches and tags in the graph"), source: "graph-refs", action: "graph.filter", extra: { multi: true, selected: Array.isArray(filter) ? filter : [filter] } }))
          .child(icon("git-branch", 14)).child(div().min_w(0).truncate().child(label))))
        .child(button("graph-current", "target", tr("Go to Current Commit"), (_e, cx) => this.seek(r, cx), !head && !(shown && r.graphMore)))
        .child(button("graph-fetch", "git-fetch", "Fetch From All Remotes", () => perform("git.fetchAllRemotes", a), busy))
        .child(button("graph-pull", "git-pull", "Pull", () => perform("git.pull", a), busy || !shown || !st.upstream))
        .child(button("graph-push", "git-push", st.upstream ? "Push" : "Publish Branch", () => perform("git.push", a), busy || !shown || !st.branch))
        .child(button("graph-refresh", "refresh", tr("Refresh Graph"), () => { r.graphDirty = true; bump(); }))
        .child(button("graph-more", "ellipsis", tr("More…"), () => openMenu("graph-more", a, "pointer", 180))));
  }

  // The button over the hovered row. Rows of a virtual list take no handlers, so it lies above them.
  hoverActions(t, rows) {
    const h = this.hover, row = h && rows.find((x) => x.key === h.key);
    if (!row || row.more || row.note || row.dir) return null;
    const b = row.file
      ? iconButton(t, "graph-row-open", "open-file", tr("Open File"), () => { const a = this.fileArgs(row); openFile(a, a.path); }, { size: 20, iconSize: 15 })
      : iconButton(t, "graph-row-open", "git-compare", tr("Open Changes"), () => this.showCommit(row.c), { size: 20, iconSize: 15 });
    return div().absolute().top(h.top + 1).right(row.file ? 26 : 8).rounded(5).bg(t.raised).child(b);
  }

  view(t, r, total) {
    const rows = this.rows(r);
    const height = Math.max(90, Math.min(this.height, total - 200));
    const tab = activeTab(this.scm.ws.space);
    this.shown = tab?.kind === "diff" && tab.hash ? `f:${tab.range ?? tab.hash}:${tab.rel}` : null;
    const title = this.title(t, r, rows, height);
    if (!this.open) return [title];
    const byKey = (key) => rows.find((row) => row.key === key);
    const zoom = settings().zoom ?? 1;
    const list = div().id("graph-box").h(height).flex_none().relative().overflow_hidden()
      .on_mouse_move((e, cx) => {
        const y = this.scroll.offset().y / zoom, i = Math.floor((e.local_position.y / zoom + y) / ROW), key = rows[i]?.key ?? null;
        if (key === (this.hover?.key ?? null)) return;
        this.hover = key ? { key, top: i * ROW - y } : null;
        cx.notify();
      })
      .on_hover((over, cx) => { if (!over && this.hover) { this.hover = null; cx.notify(); } })
      .on_scroll_wheel((_e, cx) => { if (this.hover) { this.hover = null; cx.notify(); } })
      .child(v_virtual_list("scm-graph", rows.length, ROW, (i) => rows[i].key,
        (range) => rows.slice(range.start, range.end).map((row) => (row.more
          ? this.shell(t, row.key).pl(20).text_color(t.muted).child(r.graphLoading ? tr("Loading…") : tr("Load More…"))
          : row.file || row.dir || row.note ? this.childRow(t, row) : this.commitRow(t, row.c)))).size_full()
        .track_scroll(this.scroll)
        .on_item_click((key, cx) => { const row = byKey(key); if (row) this.press(row, r, cx); })
        .on_item_secondary_click((key) => { const row = byKey(key); if (row) this.menu(row); }))
      .child(Scrollbar.vertical("scm-graph").viewport_from_layout().absolute().inset_0())
      .when(!rows.length, (el) => el.child(div().absolute().top(6).left(20).text_size(12).text_color(t.dim).child(r.graphError ?? (r.graphLoading ? tr("Loading…") : tr("No commits")))));
    const actions = this.hoverActions(t, rows);
    return [title, actions ? list.child(actions) : list];
  }

  // The section's height follows its title while it is dragged.
  dragMove(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") { this.drag = null; return; }
    const next = Math.round(this.drag.h - (e.position.y - this.drag.y) / (settings().zoom ?? 1));
    if (Math.abs(next - this.height) >= 2) { this.dragged = true; this.height = Math.max(90, next); cx.notify(); }
  }

  dragEnd() { if (this.drag) { this.drag = null; localStorage.setItem("graph.height", String(this.height)); } }
}
