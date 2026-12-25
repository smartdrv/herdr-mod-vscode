// The activity bar: one icon per side view; the active one has a bar on its left. Clicking it
// again hides the side bar, as in VSCode. It also answers the palette's and keys' commands.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme, run, nextCommand, checking, notify } from "herdr";
import { tr } from "./i18n.js";
import { icon, attach, workspace, repoOf, sideState, toggleSide, showSide, showEditor, hideEditor, toggleEditor, toggleBeside, beside, center, spaceEditors, poke, bus, badge, openFile, joinPath, normPath, isAbsPath, onWindows, BLUE } from "./common.js";
import { perform } from "./actions.js";
import { ciBadge, driveCi } from "./ci.js";

const VIEWS = [
  { id: "explorer", icon: "files", label: "Explorer" },
  { id: "search", icon: "search", label: "Search" },
  { id: "scm", icon: "git-branch", label: "Source Control (Git)" },
  { id: "ci", icon: "github-actions", label: "GitHub Actions" },
];

const COMMANDS = {
  quickopen: "editor.quickOpen", checkout: "git.checkoutPick", branch: "git.branchCreateAsk", pull: "git.pull", push: "git.push",
  sync: "git.sync", fetch: "git.fetch", stash: "git.stashAsk", stashpop: "git.stashPop", commit: "git.commit",
};

export class Activity {
  constructor(view, cx) {
    attach(this, view, cx);
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        this.command(command);
        cx.notify();
      }
    });
  }

  command(raw) {
    const ws = this.ws;
    const [c, ...rest] = String(raw).split(":");
    const value = rest.join(":");
    if (c === "open" && value && ws) { const p = normPath(value); openFile(ws, isAbsPath(p) ? p : joinPath(ws.root ?? "", onWindows(ws.on) ? p.replace(/\\/g, "/") : p), { preview: false }); return; }
    const a = { root: ws?.root ?? null, on: ws?.on ?? null, space: ws?.space ?? null, mode: "smart" };
    if (VIEWS.some((v) => v.id === c)) {
      showSide(c);
      if (c === "search" || c === "scm") poke(`${c}-focus`);
    } else if (c === "terminal") toggleEditor();
    else if (c === "beside") toggleBeside();
    else if (c === "attention") perform("agent.next", a);
    else if (c === "remark") {
      if (center().editor) poke("editor-cmd", { cmd: "remark", space: ws?.space ?? null });
      else notify({ title: tr("Open a file or changes first"), body: tr("A remark to the agent is written on lines in the editor."), timeout: 4000 });
    } else if (COMMANDS[c]) {
      if (c !== "quickopen" && !ws?.git) return;
      perform(COMMANDS[c], a);
    }
  }

  // Side by side, the editor's half shows only in spaces that have files open.
  tick(cx) {
    driveCi(cx, repoOf(this.ws));
    const space = this.ws?.space;
    if (!space || space === this.space) return;
    const moved = this.space !== undefined;
    this.space = space;
    if (!moved || !beside()) return;
    if (spaceEditors(space).tabs.length) showEditor(); else hideEditor();
  }

  render(cx) {
    this.seen = bus.v;
    this.ws = workspace(cx);
    const t = theme(), side = sideState();
    const changes = repoOf(this.ws)?.status?.files.length ?? 0, runs = ciBadge(repoOf(this.ws));
    const item = (v) => {
      const on = !side.hidden && side.view === v.id, tip = tr(v.label) + (v.id === "ci" && runs ? `\n${runs.tip}` : "");
      return div().id(`act-${v.id}`).relative().h(48).w_full().flex_none().flex().items_center().justify_center().cursor_pointer()
        .text_color(on ? t.foreground : t.dim).hover((s) => s.text_color(t.foreground))
        .tooltip(tip).accessibility_label(tip)
        .on_click(() => toggleSide(v.id))
        .when(on, (el) => el.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(BLUE)))
        .child(icon(v.icon, 24))
        .when(v.id === "scm" && changes > 0, (el) => el.child(div().absolute().top(25).left(24).child(badge(t, changes > 999 ? "1k+" : changes))))
        .when(v.id === "ci" && Boolean(runs), (el) => el.child(div().absolute().top(25).left(24).child(badge(t, runs.text, runs.color))));
    };
    return v_flex().id("vsc-activity").size_full().bg(t.chrome)
      .children(VIEWS.map(item))
      .child(div().flex_1())
      .child(div().id("act-terminal").h(44).w_full().flex_none().flex().items_center().justify_center().cursor_pointer()
        .text_color(center().terminal ? t.foreground : t.dim).hover((s) => s.text_color(t.foreground))
        .tooltip(!center().editor ? tr("Show Editor (Ctrl+`)") : center().terminal ? tr("Hide Editor (Ctrl+`)") : tr("Show Terminal (Ctrl+`)"))
        .on_click(toggleEditor)
        .child(icon("terminal", 22)))
      .child(div().id("act-settings").h(48).w_full().flex_none().flex().items_center().justify_center().cursor_pointer()
        .text_color(t.dim).hover((s) => s.text_color(t.foreground)).tooltip(tr("Herdr Settings"))
        .on_click(() => run("app.settings"))
        .child(icon("settings", 22)));
  }
}
