// Search across files with ripgrep: match case, whole word and regex toggles, include and
// exclude globs, results grouped by file, replace in a file or everywhere.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { theme, exec, checking } from "herdr";
import { tr, lang } from "./i18n.js";
import { foundRu } from "./ru.js";
import {
  icon, attach, workspace, bus, baseName, dirName, joinPath, fileIcon, iconButton, viewTitle, badge, poked, byteToIndex,
  openFile, clip, isDark, BLUE } from "./common.js";
import { perform, confirm } from "./actions.js";

const ROW = 22, MAX_MATCHES = 5000;
const found = (total, files) => (lang() === "ru" ? foundRu(total, files) : `${total} ${total === 1 ? "result" : "results"} in ${files} ${files === 1 ? "file" : "files"}`);

export class Search {
  constructor(view, cx) {
    this.view = view;
    this.flags = { matchCase: false, word: false, regex: false };
    this.showReplace = false;
    this.showFilters = false;
    this.closed = new Set();
    this.token = 0;
    this.runToken = 0;
    this.results = null;
    this.inputs = {};
    for (const [key, placeholder] of [["query", "Search"], ["replace", "Replace"], ["include", "files to include (e.g. src/**, *.ts)"], ["exclude", "files to exclude (e.g. *.test.ts, dist/**)"]]) {
      const state = InputState.new({ placeholder });
      state.on("change", (_e, cx) => { if (key === "replace") cx.notify(); else this.schedule(cx); });
      state.on("submit", (_e, cx) => this.run(cx));
      state.on("focus", (_e, cx) => { this.focused = key; cx.notify(); });
      state.on("blur", (_e, cx) => { if (this.focused === key) this.focused = null; cx.notify(); });
      this.inputs[key] = state;
    }
    attach(this, view, cx);
  }

  schedule(cx) {
    const token = ++this.token;
    cx.timer.after(350, (cx) => { if (token === this.token) this.run(cx); });
  }

  globs(text, negate) {
    return text.split(",").map((s) => s.trim()).filter(Boolean).flatMap((g) => {
      let glob = g.replace(/^\.\//, "");
      if (!/[*?[\]{}]/.test(glob) && (glob.endsWith("/") || !glob.includes("."))) glob = glob.replace(/\/$/, "") + "/**";
      return ["-g", (negate ? "!" : "") + glob];
    });
  }

  run(cx) {
    const ws = this.ws;
    const q = this.inputs.query.value();
    this.token++;
    if (!q || !ws?.root) { this.results = null; this.error = null; cx.notify(); return; }
    const run = ++this.runToken;
    this.running = true;
    this.error = null;
    const args = ["--json", "--path-separator", "/", "--max-columns", "500", "--max-columns-preview", "--max-count", "300", "--hidden", "-g", "!.git",
      ...(this.flags.matchCase ? ["-s"] : ["-i"]), ...(this.flags.word ? ["-w"] : []), ...(this.flags.regex ? [] : ["-F"]),
      ...this.globs(this.inputs.include.value(), false), ...this.globs(this.inputs.exclude.value(), true), "-e", q, "--", "."];
    const root = ws.root, on = ws.on;
    this.searched = { root, on, q };
    cx.spawn(async (cx) => {
      try {
        let res;
        try { res = await exec("rg", args, { cwd: root, on, timeout: 30000 }); }
        catch (e) {
          if (!/not found|no such file/i.test(String(e))) throw e;
          res = null;
        }
        const files = new Map();
        let total = 0, truncated = false;
        if (res && res.code !== 127) {
          if (res.code === 2 && !res.stdout) throw new Error(res.stderr.trim().split("\n").slice(0, 3).join("\n"));
          for (const line of res.stdout.split("\n")) {
            if (!line.startsWith('{"type":"match"')) continue;
            if (total >= MAX_MATCHES) { truncated = true; break; }
            let m;
            try { m = JSON.parse(line).data; } catch { continue; }
            const rel = (m.path?.text ?? "").replace(/^\.\//, "");
            const text = (m.lines?.text ?? "").replace(/\r?\n$/, "");
            const ranges = (m.submatches ?? []).map((s) => [byteToIndex(text, s.start), byteToIndex(text, s.end)]);
            if (!files.has(rel)) files.set(rel, []);
            files.get(rel).push({ line: m.line_number, text, ranges });
            total += Math.max(1, ranges.length);
          }
        } else {
          // No ripgrep there: git grep, without submatch positions.
          const g = await exec("git", ["grep", "-n", "-I", "--no-color", ...(this.flags.matchCase ? [] : ["-i"]), ...(this.flags.word ? ["-w"] : []), ...(this.flags.regex ? ["-E"] : ["-F"]), "-e", q],
            { cwd: root, on, timeout: 30000 });
          for (const line of g.stdout.split("\n")) {
            const m = /^(.*?):(\d+):(.*)$/.exec(line);
            if (!m) continue;
            if (total >= MAX_MATCHES) { truncated = true; break; }
            const at = this.flags.matchCase ? m[3].indexOf(q) : m[3].toLowerCase().indexOf(q.toLowerCase());
            if (!files.has(m[1])) files.set(m[1], []);
            files.get(m[1]).push({ line: Number(m[2]), text: m[3], ranges: at >= 0 && !this.flags.regex ? [[at, at + q.length]] : [] });
            total++;
          }
        }
        if (run !== this.runToken) return;
        this.results = [...files].map(([rel, matches]) => ({ rel, matches })).sort((a, b) => a.rel.localeCompare(b.rel));
        this.total = total;
        this.truncated = truncated;
      } catch (e) {
        if (run === this.runToken) { this.error = clip(String(e?.message ?? e), 300); this.results = []; }
      } finally {
        if (run === this.runToken) this.running = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  toggle(flag, cx) { this.flags[flag] = !this.flags[flag]; this.run(cx); }

  field(t, key, extra = []) {
    const on = this.focused === key;
    return h_flex().id(`sf-${key}`).h(26).flex_1().min_w(0).pl(6).pr(2).gap(1).items_center().rounded(2)
      .bg(t.background).border_1().border_color(on ? BLUE : t.input)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().flex_1().min_w(0).child(Input.new(this.inputs[key]).w_full().text_size(13).text_color(t.foreground)))
      .children(extra);
  }

  flag(t, id, label, tip, on, action) {
    return div().id(id).h(20).min_w(20).px(3).flex_none().flex().items_center().justify_center().rounded(3).cursor_pointer()
      .text_size(11).font_medium().text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(isDark() ? "#2489db82" : "#0078d433").border_1().border_color(BLUE))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .tooltip(tip).on_click(action).child(label);
  }

  rows(t) {
    const out = [];
    for (const f of this.results ?? []) {
      out.push({ kind: "file", f, key: `f:${f.rel}` });
      if (!this.closed.has(f.rel)) f.matches.forEach((m, i) => out.push({ kind: "match", f, m, key: `m:${f.rel}:${i}` }));
    }
    return out;
  }

  // Rows of a virtual list carry no handlers: the list's on_item_click gets the row's key.
  clickRow(key, cx) {
    const row = this.byKey?.get(key);
    if (!row) return;
    if (row.kind === "file") {
      this.closed.has(row.f.rel) ? this.closed.delete(row.f.rel) : this.closed.add(row.f.rel);
      cx.notify();
      return;
    }
    const [s, e] = row.m.ranges[0] ?? [0, 0];
    openFile(this.ws, joinPath(this.searched?.root ?? this.ws.root, row.f.rel), { preview: true, reveal: { line: row.m.line, col: s + 1, len: e - s } });
  }

  fileRow(t, f) {
    const closed = this.closed.has(f.rel);
    const n = f.matches.reduce((s, m) => s + Math.max(1, m.ranges.length), 0);
    return h_flex().h(ROW).w_full().pl(4).pr(8).gap(4).items_center().cursor_pointer().text_size(13)
      .hover((s) => s.bg(t.hover))
      .child(icon(closed ? "chevron-right" : "chevron-down", 16).text_color(t.muted))
      .child(fileIcon(baseName(f.rel), 16))
      .child(div().flex_none().max_w(180).truncate().child(baseName(f.rel)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dirName(f.rel)))
      .child(badge(t, n, t.raised).text_color(t.foreground));
  }

  matchRow(t, f, m, i) {
    const [s, e] = m.ranges[0] ?? [0, 0];
    const lead = m.text.slice(0, s).replace(/^\s+/, "");
    const before = lead.length > 26 ? "…" + lead.slice(-26) : lead;
    const hit = m.text.slice(s, e), after = m.text.slice(e, e + 200);
    const replace = this.showReplace ? this.inputs.replace.value() : null;
    const hl = isDark() ? "#ea5c0055" : "#ea5c0040";
    return h_flex().h(ROW).w_full().pl(38).pr(8).items_center().cursor_pointer().text_size(13).overflow_x_hidden()
      .hover((st) => st.bg(t.hover))
      .child(div().flex_none().whitespace_nowrap().text_color(t.muted).child(before))
      .when(Boolean(hit) && replace === null, (el) => el.child(div().flex_none().whitespace_nowrap().bg(hl).rounded(2).child(hit)))
      .when(Boolean(hit) && replace !== null, (el) => el
        .child(div().flex_none().whitespace_nowrap().bg(isDark() ? "#f8514933" : "#f8514922").line_through().child(hit))
        .child(div().flex_none().whitespace_nowrap().bg(isDark() ? "#2ea04333" : "#2ea04322").child(replace)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(after));
  }

  replaceIn(files) {
    const s = this.searched;
    if (!s) return;
    perform("search.replaceAll", { root: s.root, on: s.on, space: this.ws?.space, files, query: s.q, replace: this.inputs.replace.value(), flags: { ...this.flags } });
  }

  replaceAll() {
    const s = this.searched;
    if (!s || !this.results?.length) return;
    const files = this.results.map((f) => f.rel);
    confirm({ root: s.root, on: s.on, space: this.ws?.space }, {
      title: tr("Replace all? Matches: {0}, files: {1}", this.total, files.length),
      detail: tr("“{0}” → “{1}”. Files changed since the search will be skipped.", s.q, this.inputs.replace.value()),
      ok: tr("Replace"), danger: true, action: "search.replaceAll",
      args: { files, query: s.q, replace: this.inputs.replace.value(), flags: { ...this.flags } },
    });
  }

  render(cx) {
    this.seen = bus.v;
    this.ws = workspace(cx);
    const t = theme();
    const focus = poked("search-focus");
    if (focus && focus.n !== this.focusSeen) { this.focusSeen = focus.n; cx.timer.after(60, () => this.inputs.query.focus()); }
    const req = poked("search");
    if (req && req.n !== this.reqSeen) {
      this.reqSeen = req.n;
      cx.timer.after(10, (cx) => {
        if (req.include !== undefined) { this.inputs.include.set_value(req.include ?? ""); this.showFilters = Boolean(req.include) || this.showFilters; }
        if (req.query) this.inputs.query.set_value(req.query);
        this.inputs.query.focus();
        this.run(cx);
      });
    }
    // Another project: search it again with the same query.
    if (this.searched && this.ws?.root && this.searched.root !== this.ws.root && !this.running && this.inputs.query.value()) cx.timer.after(10, (cx) => this.run(cx));
    const rerun = poked("search-rerun");
    if (rerun && rerun.n !== this.rerunSeen) { this.rerunSeen = rerun.n; if (this.searched) cx.timer.after(10, (cx) => this.run(cx)); }

    const rows = this.rows(t);
    this.byKey = new Map(rows.map((r) => [r.key, r]));
    const summary = this.error ? this.error
      : this.running && !this.results ? tr("Searching…")
      : this.results ? (this.total ? found(this.total, this.results.length) + (this.truncated ? tr(" (not all shown)") : "") : tr("Nothing found"))
      : "";
    return v_flex().id("vsc-search").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(viewTitle(t, "SEARCH", [
        iconButton(t, "s-refresh", "refresh", tr("Search Again"), (_e, cx) => this.run(cx)),
        iconButton(t, "s-clear", "clear", tr("Clear Results"), (_e, cx) => { this.inputs.query.set_value(""); this.results = null; this.searched = null; cx.notify(); }),
        iconButton(t, "s-collapse", "collapse", tr("Collapse All"), (_e, cx) => { for (const f of this.results ?? []) this.closed.add(f.rel); cx.notify(); }),
      ]))
      .child(h_flex().pl(4).pr(10).gap(2).items_start()
        .child(div().id("s-toggle-replace").w(16).h(this.showReplace ? 56 : 26).flex_none().flex().items_center().justify_center().rounded(3).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip(tr("Show Replace"))
          .on_click((_e, cx) => { this.showReplace = !this.showReplace; cx.notify(); })
          .child(icon(this.showReplace ? "chevron-down" : "chevron-right", 14)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(this.field(t, "query", [
            this.flag(t, "s-case", "Aa", tr("Match Case"), this.flags.matchCase, (_e, cx) => this.toggle("matchCase", cx)),
            this.flag(t, "s-word", "ab", tr("Match Whole Word"), this.flags.word, (_e, cx) => this.toggle("word", cx)),
            this.flag(t, "s-regex", ".*", tr("Use Regular Expression"), this.flags.regex, (_e, cx) => this.toggle("regex", cx)),
          ]))
          .when(this.showReplace, (el) => el.child(h_flex().gap(2).items_center()
            .child(this.field(t, "replace"))
            .child(iconButton(t, "s-replace-all", "replace-all", tr("Replace All"), () => this.replaceAll(), { size: 24, disabled: !this.results?.length }))))))
      .child(h_flex().px(10).pt(2).justify_end()
        .child(iconButton(t, "s-details", "ellipsis", tr("File Filters"), (_e, cx) => { this.showFilters = !this.showFilters; cx.notify(); }, { size: 20, active: this.showFilters })))
      .when(this.showFilters, (el) => el.child(v_flex().pl(22).pr(10).gap(4).pb(2)
        .child(div().text_size(11).text_color(t.dim).child("files to include"))
        .child(this.field(t, "include"))
        .child(div().text_size(11).text_color(t.dim).child("files to exclude"))
        .child(this.field(t, "exclude"))))
      .child(h_flex().h(22).flex_none().px(20).items_center().text_size(12).text_color(this.error ? (t.ansi1 ?? t.foreground) : t.dim)
        .when(this.running, (el) => el.child(icon("spinner", 12).spin(900).mr(6)))
        .child(div().flex_1().min_w(0).truncate().child(summary)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("vsc-results", rows.length, ROW, (i) => rows[i].key,
          (range) => rows.slice(range.start, range.end).map((row, k) => row.kind === "file" ? this.fileRow(t, row.f) : this.matchRow(t, row.f, row.m, range.start + k))).size_full()
          .on_item_click((key, cx) => this.clickRow(key, cx)))
        .child(Scrollbar.vertical("vsc-results").viewport_from_layout().absolute().inset_0()));
  }
}
