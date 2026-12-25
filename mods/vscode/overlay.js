// Popups and dialogs: a context menu, a text prompt, a confirmation, and a filtered picker.
// They never run work themselves: the choice goes to `perform`, which runs it in a layout copy.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { props, closeOverlay, theme, checking, exec, run, spaces, panes, agents } from "herdr";
import { tr } from "./i18n.js";
import { icon, repoAt, gitRun, baseName, dirName, joinPath, fileIcon, gitColor, tabLabel, leadPane, agentName, BLUE } from "./common.js";
import { menuItems, perform } from "./actions.js";
import { workflowsOf } from "./ci.js";

const close = () => { const id = props()?.overlay; if (id) closeOverlay(id); };

export class Menu {
  constructor(view, cx) {
    const p = props() ?? {};
    this.levels = [{ label: null, items: menuItems(p.menu, p.args ?? {}) }];
    this.at = -1;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  get items() { return this.levels[this.levels.length - 1].items; }

  choose(item, cx) {
    if (!item || item === "-" || item.disabled) return;
    if (item.submenu) { this.levels.push({ label: item.label, items: item.submenu }); this.at = -1; cx?.notify(); return; }
    close();
    perform(item.action, item.args);
  }

  back(cx) {
    if (this.levels.length > 1) { this.levels.pop(); this.at = -1; cx?.notify(); }
  }

  move(by) {
    const n = this.items.length;
    if (!n) return;
    let i = this.at;
    for (let k = 0; k < n; k++) {
      i = (i + by + n) % n;
      if (this.items[i] !== "-") { this.at = i; return; }
    }
  }

  render() {
    const t = theme();
    return v_flex().id("vsc-menu").track_focus(this.focus).size_full().min_h(0).p(4).bg(t.popover).text_size(12.5).text_color(t.foreground)
      .overflow_y_scrollbar()
      .on_key_down((e, cx) => {
        if (e.key === "escape") { if (this.levels.length > 1) this.back(cx); else close(); }
        else if (e.key === "down") this.move(1);
        else if (e.key === "up") this.move(-1);
        else if (e.key === "left") this.back(cx);
        else if (e.key === "enter" || e.key === "right") this.choose(this.items[this.at], cx);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .when(this.levels.length > 1, (el) => el
        .child(h_flex().id("menu-back").h(26).flex_none().px(6).gap(6).rounded(4).items_center().cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.back(cx))
          .child(icon("chevron-left", 14)).child(div().font_medium().child(this.levels[this.levels.length - 1].label)))
        .child(div().h(9).flex_none().flex().items_center().child(div().h(1).w_full().bg(t.border))))
      .children(this.items.map((item, i) => item === "-"
        ? div().h(9).flex_none().flex().items_center().child(div().h(1).w_full().bg(t.border))
        : h_flex().id(`menu-${i}`).h(26).flex_none().px(10).rounded(4).items_center().cursor_pointer()
          .text_color(item.disabled ? t.dim : item.danger ? (t.ansi1 ?? t.foreground) : t.foreground)
          .when(i === this.at, (el) => el.bg(BLUE).text_color("#ffffff"))
          .hover((s) => s.bg(BLUE).text_color("#ffffff"))
          .on_click((_e, cx) => this.choose(item, cx))
          .when(item.checked !== undefined, (el) => el.child(div().w(22).flex_none().when(item.checked, (e) => e.child(icon("check", 14)))))
          .child(div().flex_1().min_w(0).truncate().child(item.label))
          .when(Boolean(item.submenu), (el) => el.child(icon("chevron-right", 14)))));
  }
}

const STATUS = { blocked: "needs an answer", done: "done", working: "working" };
const byUrgency = (x, y) => (STATUS[y.status] ? 1 : 0) - (STATUS[x.status] ? 1 : 0) || Object.keys(STATUS).indexOf(x.status) - Object.keys(STATUS).indexOf(y.status);

// Every tab of every space, those with something going on first.
function places() {
  const all = panes();
  return spaces().flatMap((s) => s.tabs.map((tab) => ({ status: tab.status, label: tabLabel(tab, leadPane(tab, all)), desc: s.name, note: tr(STATUS[tab.status] ?? ""), icon: "terminal", action: "view.tab", args: { tab: tab.id } })))
    .sort(byUrgency);
}

// What a picker lists, loaded when it opens.
async function load(source, p) {
  const a = p.args ?? {};
  const r = a.root ? repoAt(a.root, a.on) : null;
  const lines = (res) => (res?.code === 0 ? res.stdout.split("\n").filter(Boolean) : []);
  if (source === "refs" || source === "local") {
    const kinds = source === "local" ? ["refs/heads"] : ["refs/heads", "refs/remotes", ...(p.tags ? ["refs/tags"] : [])];
    const res = await gitRun(r, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%1f%(refname:short)%1f%(objectname:short)%1f%(subject)%1f%(committerdate:relative)", ...kinds], 15000);
    const current = r.status?.branch;
    const items = [];
    for (const line of lines(res)) {
      const [full, short, hash, subject, when] = line.split("\x1f");
      if (/^refs\/remotes\/[^/]+\/HEAD$/.test(full)) continue;
      const kind = full.startsWith("refs/heads/") ? "local" : full.startsWith("refs/tags/") ? "tag" : "remote";
      if (source === "local" && short === current) continue;
      items.push({ label: short, desc: `${hash} · ${subject ?? ""}`, detail: when, icon: kind === "remote" ? "cloud" : kind === "tag" ? "tag" : "git-branch",
        note: short === current ? tr("current") : kind === "remote" ? "remote" : kind === "tag" ? tr("tag") : "", args: { ref: short, kind } });
    }
    items.sort((x, y) => Number(y.label === current) - Number(x.label === current));
    if (p.create) items.unshift(
      { label: tr("Create New Branch…"), icon: "plus", action: "git.branchCreateAsk", args: {} },
      { label: tr("Create New Branch from…"), icon: "plus", action: "git.branchCreateFromPick", args: {} });
    return items;
  }
  if (source === "graph-refs") {
    const refs = await load("refs", { ...p, tags: true });
    const full = { local: "refs/heads/", remote: "refs/remotes/", tag: "refs/tags/" };
    return [
      { label: "Auto", desc: tr("The current branch, its upstream and the base branch"), icon: "target", value: "auto", alone: true },
      { label: "All", desc: tr("All branches and tags"), icon: "git-branch", value: "all", alone: true },
      ...refs.map((item) => ({ ...item, value: full[item.args.kind] + item.args.ref })),
    ];
  }
  if (source === "remotes") {
    const res = await gitRun(r, ["remote", "-v"], 10000);
    const seen = new Map();
    for (const line of lines(res)) { const [name, url] = line.split(/\s+/); if (!seen.has(name)) seen.set(name, url); }
    return [...seen].map(([name, url]) => ({ label: name, desc: url, icon: "cloud", args: { ref: name } }));
  }
  if (source === "stashes") {
    const res = await gitRun(r, ["stash", "list", "--format=%gd%x1f%s%x1f%cr"], 10000);
    return lines(res).map((line) => { const [ref, subject, when] = line.split("\x1f"); return { label: ref, desc: subject, detail: when, icon: "archive", args: { ref, label: subject } }; });
  }
  if (source === "tags") {
    const res = await gitRun(r, ["tag", "--sort=-creatordate"], 10000);
    return lines(res).map((name) => ({ label: name, icon: "tag", args: { ref: name } }));
  }
  if (source === "workflows") {
    return [{ label: tr("All workflows"), icon: "github-actions", args: { workflow: null } },
      ...workflowsOf(r).map((w) => ({ label: w.name, note: w.state === "active" ? "" : tr("disabled"), icon: "github-actions", args: { workflow: w.id } }))];
  }
  if (source === "agents") {
    return agents().map((x) => ({ status: x.status, label: agentName(x), desc: x.space_name, note: tr(STATUS[x.status] ?? ""), icon: "terminal", args: { terminal: x.address } })).sort(byUrgency);
  }
  if (source === "files") {
    const res = r
      ? await gitRun(r, ["-c", "core.quotepath=false", "ls-files", "-co", "--exclude-standard"], 30000)
      : await exec("rg", ["--files", "--path-separator", "/", "--hidden", "-g", "!.git"], { cwd: a.root, on: a.on, timeout: 30000 }).catch(() => null);
    return lines(res).slice(0, 60000).map((rel) => ({ label: baseName(rel), desc: dirName(rel), file: true, key: rel.toLowerCase(), args: { path: joinPath(a.root, rel) } }));
  }
  return [];
}

function score(item, q) {
  if (!q) return 1;
  const label = item.label.toLowerCase(), key = item.key ?? `${label} ${(item.desc ?? "").toLowerCase()}`;
  if (label === q) return 100;
  if (label.startsWith(q)) return 80;
  if (label.includes(q)) return 60;
  if (key.includes(q)) return 40;
  let i = 0;
  for (const ch of key) if (ch === q[i]) i++;
  return i === q.length ? 10 : 0;
}

export class Dialog {
  constructor(view, cx) {
    const p = this.p = props() ?? {};
    this.view = view;
    this.focus = cx.focus_handle();
    this.at = 0;
    this.items = null;
    this.text = p.value ?? "";
    this.checked = new Set(p.selected ?? []);
    if (p.kind === "input" || p.kind === "pick") {
      this.input = InputState.new({ placeholder: p.placeholder ?? "", value: this.text });
      if (this.text) this.input.set_selected_range({ start: 0, end: this.text.length });
      this.input.on("change", (_e, cx) => {
        this.text = this.input.value();
        this.at = 0;
        // Go to File is the one search: ">" goes on in Herdr's own palette, "@" lists tabs.
        if (p.modes && this.text.startsWith(">")) { close(); run("app.palette"); return; }
        cx.notify();
      });
      this.input.on("submit", () => this.submit());
      this.input.focus();
      cx.timer.after(300, () => this.input?.focus());
    } else {
      this.focus.focus();
    }
    if (p.kind === "pick" && !checking()) {
      cx.spawn(async (cx) => {
        try { this.items = await load(p.source, p); }
        catch (e) { this.items = []; this.error = String(e?.message ?? e); }
        cx.notify();
      });
    }
  }

  shown() {
    const tabs = this.p.modes && this.text.startsWith("@");
    const items = tabs ? places() : this.items;
    if (!items) return [];
    const q = this.text.slice(tabs ? 1 : 0).trim().toLowerCase();
    if (!q) return items.slice(0, 300);
    return items.map((item) => [item, score(item, q)]).filter(([, s]) => s > 0)
      .sort((x, y) => y[1] - x[1] || x[0].label.length - y[0].label.length).slice(0, 300).map(([item]) => item);
  }

  // A picker of several: a click checks a row, Enter or the button takes the checked ones.
  check(item) {
    if (item.alone) this.checked = new Set([item.value]);
    else {
      for (const other of this.items) if (other.alone) this.checked.delete(other.value);
      if (!this.checked.delete(item.value)) this.checked.add(item.value);
      if (!this.checked.size) this.checked.add(this.items[0].value);
    }
    this.touched = true;
  }

  submit(item) {
    const p = this.p;
    if (p.multi) {
      // Enter after typing or the arrows, with nothing clicked, takes the highlighted row alone.
      const row = !this.touched && (this.at || this.text) ? this.shown()[this.at] : null;
      if (row) this.checked = new Set([row.value]);
      const values = [...this.checked];
      close();
      perform(p.action, { ...(p.args ?? {}), refs: ["auto", "all"].includes(values[0]) ? values[0] : values });
      return;
    }
    if (p.kind === "pick") {
      const chosen = item ?? this.shown()[this.at];
      if (!chosen) return;
      close();
      perform(chosen.action ?? p.action, { ...(p.args ?? {}), ...(chosen.args ?? {}) });
      return;
    }
    close();
    perform(p.action, { ...(p.args ?? {}), value: this.text });
  }

  render() {
    const t = theme(), p = this.p;
    const button = (id, text, primary, action, danger = false) => h_flex().id(id).h(28).px(14).items_center().rounded(4).cursor_pointer()
      .bg(primary ? (danger ? "#c72e2e" : BLUE) : t.raised).text_color(primary ? "#ffffff" : t.foreground)
      .border_1().border_color(primary ? (danger ? "#c72e2e" : BLUE) : t.input).text_size(12.5)
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const root = v_flex().id("vsc-dialog").track_focus(this.focus).size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (p.kind === "confirm" && e.key === "enter") this.submit();
        else if (p.kind === "pick" && (e.key === "down" || e.key === "up")) {
          const n = this.shown().length;
          if (n) this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
        } else return;
        cx.stop_propagation(); cx.notify();
      });
    const field = () => div().h(30).px(8).flex().items_center().rounded(3).border_1().border_color(BLUE).bg(t.background)
      .child(Input.new(this.input).w_full().text_size(13).text_color(t.foreground));
    if (p.kind === "confirm") {
      return root.p(18).gap(12)
        .child(h_flex().gap(10).items_center()
          .child(icon(p.danger ? "warning" : "info", 20).text_color(p.danger ? "#cca700" : BLUE))
          .child(div().flex_1().text_size(14).font_semibold().child(p.title ?? tr("Are you sure?"))))
        .when(Boolean(p.detail), (el) => el.child(div().when(!p.files, (e) => e.flex_1().min_h(0)).text_color(t.muted).line_height("19px").child(p.detail)))
        .when(Boolean(p.files), (el) => el.child(v_flex().id("confirm-files").flex_1().min_h(0).overflow_y_scrollbar().children(p.files.map((f) => h_flex().h(22).flex_none().gap(8).items_center()
          .child(div().w(12).flex_none().text_color(gitColor(f.letter)).child(f.letter))
          .child(div().flex_none().max_w(260).truncate().child(baseName(f.path)))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(dirName(f.path)))))))
        .when(!p.files, (el) => el.child(div().flex_1()))
        .child(h_flex().justify_end().gap(8)
          .child(button("no", tr("Cancel"), false, () => close()))
          .child(button("yes", p.ok ?? "OK", true, () => this.submit(), p.danger)));
    }
    if (p.kind === "input") {
      return root.p(16).gap(10)
        .child(div().text_size(14).font_semibold().child(p.title ?? ""))
        .child(field())
        .when(Boolean(p.hint), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(p.hint)))
        .child(div().flex_1())
        .child(h_flex().justify_end().gap(8)
          .child(button("no", tr("Cancel"), false, () => close()))
          .child(button("yes", p.ok ?? "OK", true, () => this.submit())));
    }
    // A picker, VSCode's quick pick: a filter field over a list.
    const rows = this.shown();
    if (this.at >= rows.length) this.at = Math.max(0, rows.length - 1);
    return root.p(6).gap(6)
      .child(div().px(4).pt(2).text_size(11.5).text_color(t.dim).child(p.title ?? ""))
      .child(field())
      .child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("vsc-pick", rows.length, 24, (i) => `${i}:${rows[i].label}:${rows[i].desc ?? ""}`, (range) =>
          rows.slice(range.start, range.end).map((item, k) => {
            const i = range.start + k, on = i === this.at;
            return h_flex().h(24).w_full().px(8).gap(8).rounded(3).items_center().cursor_pointer()
              .when(on, (el) => el.bg(BLUE).text_color("#ffffff"))
              .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
              .when(Boolean(p.multi), (el) => el.child(div().size(14).flex_none().when(this.checked.has(item.value), (e) => e.child(icon("check", 14)))))
              .child(item.file ? fileIcon(item.label, 16) : icon(item.icon ?? "git-branch", 14).text_color(on ? "#ffffff" : t.muted))
              .child(div().flex_none().max_w(260).truncate().child(item.label))
              .when(Boolean(item.note), (el) => el.child(div().flex_none().text_size(11).text_color(on ? "#ffffff" : BLUE).child(item.note)))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(on ? "#ffffff" : t.dim).child(item.desc ?? ""))
              .when(Boolean(item.detail), (el) => el.child(div().flex_none().text_size(11).text_color(on ? "#ffffff" : t.dim).child(item.detail)));
          })).size_full()
          .on_item_click((key, cx) => { const i = Number(key.split(":")[0]); if (!rows[i]) return; if (p.multi) { this.check(rows[i]); cx.notify(); } else this.submit(rows[i]); }))
        .child(Scrollbar.vertical("vsc-pick").viewport_from_layout().absolute().inset_0())
        .when(!this.items || !rows.length, (el) => el.child(div().absolute().top(8).left(10).text_size(12).text_color(t.dim)
          .child(!this.items && !this.text.startsWith("@") ? tr("Loading…") : this.error ?? tr("Nothing found")))))
      .when(Boolean(p.multi), (el) => el.child(h_flex().flex_none().px(4).pb(2).gap(8).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child(tr("Click marks, Enter applies")))
        .child(button("pick-ok", "OK", true, () => { this.touched = true; this.submit(); }))));
  }
}
