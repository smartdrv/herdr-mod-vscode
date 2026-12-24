// Source Control: branch and sync, the commit box and button, Merge / Staged / Changes groups
// with stage, unstage, discard and diffs, and the commit graph (graph.js).
import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { theme, checking } from "herdr";
import { tr } from "./i18n.js";
import {
  icon, attach, workspace, repoOf, bus, baseName, dirName, joinPath, letterOf, gitColor, fileIcon, iconButton,
  viewTitle, badge, ops, poked, markDirty, isDark, openFile, activeTab, shownPath, BLUE } from "./common.js";
import { openMenu, perform, openDiff, scmBox } from "./actions.js";
import { Graph } from "./graph.js";

const GROW = 22;

export class Scm {
  constructor(view, cx) {
    this.view = view;
    this.closedGroups = new Set();
    this.hover = null;
    this.typing = false;
    this.graph = new Graph(this);
    this.input = TextareaState.new({ placeholder: "Message (Ctrl+Enter — commit)", rows: 1 });
    this.input.set_auto_grow(1, 8);
    this.input.on("change", (_e, cx) => {
      const had = Boolean(scmBox.message.trim());
      scmBox.message = this.input.value();
      if (had !== Boolean(scmBox.message.trim())) cx.notify();
    });
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.commit({ mode: "smart" }); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    attach(this, view, cx);
    if (!checking()) {
      try { cx.bind_keys([{ keystroke: "ctrl-enter", action: "vscode::Commit", context: "VscCommit" }, { keystroke: "cmd-enter", action: "vscode::Commit", context: "VscCommit" }]); } catch {}
    }
  }

  args(extra = {}) { return { root: this.r?.root ?? null, on: this.r?.on ?? null, space: this.ws?.space ?? null, ...extra }; }

  commit(extra) {
    if (!this.r) return;
    perform("git.commit", this.args({ message: scmBox.message, ...extra }));
  }

  tick(cx) {
    // The box's text is changed by actions (cleared after a commit, refilled by Undo Last Commit).
    if (scmBox.clear) { scmBox.clear = false; scmBox.message = ""; this.input.set_value(""); cx.notify(); }
    if (scmBox.restore !== null) { this.input.set_value(scmBox.restore); scmBox.message = scmBox.restore; scmBox.restore = null; cx.notify(); }
    this.graph.tick(cx);
  }

  // ------------------------------------------------------------ rows

  groupHeader(t, id, title, count, actions) {
    const closed = this.closedGroups.has(id), hover = this.hover === `g:${id}`;
    return h_flex().id(`grp-${id}`).h(GROW).flex_none().pl(4).pr(8).gap(2).items_center().cursor_pointer().text_size(12.5)
      .hover((s) => s.bg(t.hover))
      .on_hover((h, cx) => { this.hover = h ? `g:${id}` : this.hover === `g:${id}` ? null : this.hover; cx.notify(); })
      .on_click((_e, cx) => { closed ? this.closedGroups.delete(id) : this.closedGroups.add(id); cx.notify(); })
      .child(icon(closed ? "chevron-right" : "chevron-down", 16).text_color(t.foreground))
      .child(div().flex_1().min_w(0).truncate().font_medium().child(title))
      .when(hover, (el) => el.children(actions))
      .child(div().ml(4).child(badge(t, count, t.raised).text_color(t.foreground)));
  }

  fileRow(t, f, group) {
    const id = `${group}:${f.path}`, hover = this.hover === id;
    const side = group === "staged" ? "index" : group === "changes" ? "tree" : null;
    const letter = letterOf(f, side), color = gitColor(letter);
    const name = baseName(f.path), dir = dirName(f.path);
    const staged = group === "staged";
    const a = this.args({ rel: f.path, path: joinPath(this.r.root, f.path), staged, untracked: Boolean(f.untracked), letter });
    const acts = [];
    if (hover) {
      acts.push(iconButton(t, `fo-${id}`, "open-file", tr("Open File"), () => openFile({ space: this.ws.space, root: this.r.root, on: this.r.on }, a.path), { size: 20, iconSize: 15 }));
      if (group === "changes") acts.push(iconButton(t, `fd-${id}`, "discard", tr("Discard Changes"), () => perform("git.discardAsk", { ...a, ...(f.untracked ? { untracked: [f.path] } : { tracked: [f.path] }) }), { size: 20, iconSize: 15 }));
      acts.push(staged
        ? iconButton(t, `fu-${id}`, "minus", "Unstage", () => perform("git.unstage", { ...a, paths: [f.path] }), { size: 20, iconSize: 15 })
        : iconButton(t, `fs-${id}`, "plus", group === "merge" ? tr("Mark as Resolved (Stage)") : "Stage", () => perform("git.stage", { ...a, paths: [f.path] }), { size: 20, iconSize: 15 }));
    }
    const current = this.activeDiff === `${staged ? "i" : "w"}:${a.path}`;
    return h_flex().id(`file-${id}`).h(GROW).flex_none().pl(22).pr(8).gap(6).items_center().cursor_pointer().text_size(13)
      .when(current, (el) => el.bg(t.selected))
      .when(!current, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((h, cx) => { this.hover = h ? id : this.hover === id ? null : this.hover; cx.notify(); })
      .on_click((e, cx) => openDiff({ ...a, preview: e.click_count < 2 }))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openMenu("change", a); })
      .drag_paths([shownPath(a.path, this.r.on)], { on: this.r.on })
      .child(fileIcon(name, 16))
      .child(div().flex_none().max_w(200).truncate().text_color(letter === "D" ? t.muted : t.foreground).when(letter === "D", (el) => el.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir))
      .children(acts)
      .child(div().w(14).flex_none().text_right().text_size(11.5).font_medium().text_color(color).child(letter));
  }

  // ------------------------------------------------------------ view

  render(cx) {
    this.seen = bus.v;
    const ws = this.ws = workspace(cx);
    const r = this.r = repoOf(ws);
    const t = theme();
    const focusPoke = poked("scm-focus");
    if (focusPoke && focusPoke.n !== this.focusSeen) { this.focusSeen = focusPoke.n; cx.timer.after(60, () => this.input.focus()); }

    const busy = ops.size > 0;
    const header = viewTitle(t, "SOURCE CONTROL", r ? [
      iconButton(t, "scm-commit", "check", "Commit (Ctrl+Enter)", () => this.commit({ mode: "smart" })),
      iconButton(t, "scm-refresh", "refresh", tr("Refresh"), () => markDirty(r)),
      iconButton(t, "scm-more", "ellipsis", tr("More… (all Git commands)"), () => openMenu("scm", this.args(), "pointer", 260)),
    ] : []);
    const root = v_flex().id("vsc-scm").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .on_size_change((size, cx) => { this.size = size; })
      .child(header)
      .child(div().h(2).flex_none().w_full().when(busy || Boolean(r?.scanning && !r.status), (el) => el.bg(BLUE).loop("opacity", { from: 0.25, to: 1, period: 900 })));
    if (!ws?.root) return root.child(div().px(20).py(8).text_size(12.5).text_color(t.dim).child(tr("No open folder")));
    if (!r) return root.child(v_flex().px(20).py(8).gap(8).text_size(12.5).text_color(t.muted)
      .child(tr("This folder has no Git repository."))
      .child(div().id("scm-init").h(28).px(12).flex().items_center().justify_center().rounded(3).bg(BLUE).text_color("#ffffff").cursor_pointer()
        .on_click(() => perform("git.init", { root: ws.root, on: ws.on, space: ws.space }))
        .child("Initialize Repository")));
    const st = r.status;
    if (!st) return root.child(div().px(20).py(8).text_size(12.5).text_color(t.dim).child(r.error ?? tr("Loading…")));

    const merge = st.files.filter((f) => f.conflict);
    const staged = st.files.filter((f) => !f.conflict && !f.untracked && f.x !== ".");
    const changes = st.files.filter((f) => !f.conflict && (f.untracked || f.y !== "."));
    const any = st.files.length > 0;
    const branchLabel = st.branch ?? (st.oid ? `detached ${st.oid.slice(0, 8)}` : tr("no commits"));

    // Branch and sync.
    const branchRow = h_flex().h(26).flex_none().px(12).gap(6).items_center().text_size(12.5)
      .child(h_flex().id("scm-branch").min_w(0).h(22).px(6).gap(5).items_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(tr("Switch branch…")).on_click(() => perform("git.checkoutPick", this.args()))
        .child(icon("git-branch", 14).text_color(t.muted))
        .child(div().min_w(0).truncate().font_medium().child(branchLabel))
        .child(icon("chevron-down", 12).text_color(t.dim)))
      .child(div().flex_1())
      .when(Boolean(st.upstream), (el) => el.child(h_flex().id("scm-sync").h(22).px(6).gap(3).items_center().rounded(4).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tr("Sync with {0}: pull ↓{1}, push ↑{2}", st.upstream, st.behind, st.ahead))
        .on_click(() => perform("git.sync", this.args()))
        .child(busy ? icon("spinner", 13).spin(900) : icon("refresh", 13))
        .child(div().text_size(12).child(`${st.behind}↓ ${st.ahead}↑`))))
      .when(!st.upstream && Boolean(st.branch), (el) => el.child(iconButton(t, "scm-publish", "cloud-upload", "Publish Branch", () => perform("git.publish", this.args()))));

    // The commit box and its button; with nothing to commit the button syncs or publishes.
    const box = div().id("scm-box").mx(12).mt(4).px(6).py(4).rounded(3).border_1().border_color(this.typing ? BLUE : t.input).bg(t.background).cursor_text()
      .key_context("VscCommit").on_action("vscode::Commit", () => this.commit({ mode: "smart" }))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Textarea.new(this.input).w_full().text_size(13).text_color(t.foreground));
    const blue = (id, label, glyph, action) => h_flex().id(id).flex_1().h(26).gap(6).items_center().justify_center().rounded_l(3)
      .bg(BLUE).text_color("#ffffff").text_size(12.5).cursor_pointer().hover((s) => s.opacity(0.9)).on_click(action)
      .child(icon(glyph, 14)).child(label);
    let button;
    if (any || scmBox.message.trim() || !st.branch) {
      button = h_flex().mx(12).mt(6).h(26).items_center()
        .child(blue("scm-commit-btn", busy ? tr("Working…") : "Commit", "check", () => this.commit({ mode: "smart" })))
        .child(div().w(1).h(26).bg("#ffffff44"))
        .child(div().id("scm-commit-more").w(24).h(26).flex().items_center().justify_center().rounded_r(3).bg(BLUE).text_color("#ffffff").cursor_pointer()
          .hover((s) => s.opacity(0.9)).tooltip(tr("More commit actions"))
          .on_click(() => openMenu("commit", this.args({ message: scmBox.message }), "pointer", 220)).child(icon("chevron-down", 14)));
    } else if (!st.upstream) {
      button = h_flex().mx(12).mt(6).h(26).child(blue("scm-publish-btn", "Publish Branch", "cloud-upload", () => perform("git.publish", this.args())).rounded_r(3));
    } else if (st.ahead || st.behind) {
      button = h_flex().mx(12).mt(6).h(26).child(blue("scm-sync-btn", `Sync Changes ${st.behind ? st.behind + "↓ " : ""}${st.ahead ? st.ahead + "↑" : ""}`, "refresh", () => perform("git.sync", this.args())).rounded_r(3));
    } else {
      button = h_flex().mx(12).mt(6).h(26).child(blue("scm-commit-btn", "Commit", "check", () => this.commit({ mode: "smart" })).rounded_r(3).opacity(0.5));
    }

    const banner = r.state ? h_flex().mx(12).mt(6).px(8).py(5).gap(6).items_center().rounded(3).bg(isDark() ? "#4b3b0a" : "#fff4ce").text_size(12)
      .child(icon("merge", 14).text_color("#cca700"))
      .child(div().flex_1().min_w(0).child(r.state === "merge" ? tr("Merge in progress: resolve the conflicts and commit") : r.state === "rebase" ? tr("Rebase in progress") : tr("Cherry-pick in progress")))
      .when(r.state === "rebase", (el) => el.child(iconButton(t, "scm-continue", "check", "Continue Rebase", () => perform("git.rebaseContinue", this.args()), { size: 20 })))
      .child(iconButton(t, "scm-abort", "close", tr("Abort"), () => perform(r.state === "merge" ? "git.mergeAbort" : r.state === "rebase" ? "git.rebaseAbort" : "git.cherryPickAbort", this.args()), { size: 20 })) : null;

    const a = this.args();
    const list = [];
    const LIMIT = 800;
    const group = (id, title, files, actions) => {
      if (!files.length) return;
      list.push(this.groupHeader(t, id, title, files.length, actions));
      if (!this.closedGroups.has(id)) {
        for (const f of files.slice(0, LIMIT)) list.push(this.fileRow(t, f, id));
        if (files.length > LIMIT) list.push(div().h(GROW).pl(26).text_size(12).text_color(t.dim).child(tr("…and {0} more", files.length - LIMIT)));
      }
    };
    group("merge", "Merge Changes", merge, [iconButton(t, "gm-stage", "plus", "Stage All Merge Changes", () => perform("git.stage", { ...a, paths: merge.map((f) => f.path) }), { size: 20, iconSize: 15 })]);
    group("staged", "Staged Changes", staged, [iconButton(t, "gs-unstage", "minus", "Unstage All Changes", () => perform("git.unstageAll", a), { size: 20, iconSize: 15 })]);
    group("changes", "Changes", changes, [
      iconButton(t, "gc-discard", "discard", "Discard All Changes", () => perform("git.discardAllAsk", a), { size: 20, iconSize: 15 }),
      iconButton(t, "gc-stage", "plus", "Stage All Changes", () => perform("git.stageAll", a), { size: 20, iconSize: 15 }),
    ]);
    if (!any) list.push(div().px(20).py(6).text_size(12.5).text_color(t.dim).child(tr("No changes")));

    const act = activeTab(ws.space);
    this.activeDiff = act?.kind === "diff" && !act.hash ? `${act.staged ? "i" : "w"}:${act.path}` : null;

    return root
      .on_window_mouse_move((e, cx) => this.graph.dragMove(e, cx))
      .on_window_mouse_up("left", () => this.graph.dragEnd())
      .child(branchRow)
      .child(box)
      .child(button)
      .when(Boolean(banner), (el) => el.child(banner))
      .child(div().h(8).flex_none())
      .child(v_flex().id("scm-list").flex_1().min_h(60).overflow_y_scrollbar().children(list))
      .children(this.graph.view(t, r, this.size?.height ?? 600));
  }
}
