// The title bar: Herdr's tabs of the active space (an agent session each), then the ones cut off
// and the finished ones as buttons with a list, a command center like VSCode's (Go to File), and the
// window buttons. Choosing a tab shows its terminal in place of the editor.
import { div, svg } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, layout, settings } from "herdr";
import { tr } from "./i18n.js";
import { icon, findNode, showTerminal, toggleEditor, toggleBeside, center, tabLabel, leadPane, attach, workspace, bus, ROOT } from "./common.js";
import { perform } from "./actions.js";
import { finished, programIcon, statusMark, openTabList } from "./tabs.js";

const GAP = 2;
// A finished tab leaves the strip this long after the person left it: at once, the tabs would
// shift under a double click.
const SETTLE_MS = 10000;

export class Titlebar {
  constructor(view, cx) {
    this.scroll = ScrollHandle.new();
    this.pressed = null;
    this.shown = [];
    this.active = -1;
    this.widths = new Map();
    this.hidden = [];
    // Keep the active tab in view, until the wheel moves the strip.
    this.follow = true;
    this.rest = new Map();
    attach(this, view, cx, 1000);
  }

  tick(cx) {
    this.look(cx);
    const now = Date.now(), ready = spaces().flatMap((s) => s.tabs).filter((tab) => !tab.settled && finished(tab));
    this.rest = new Map(ready.map(({ id }) => [id, this.rest.get(id) ?? now]));
    for (const [id, since] of this.rest) if (now - since >= SETTLE_MS) run("tab.settle", { id });
  }

  // After anything that moves the strip. Its position is known only after layout, so look then
  // (and on every tick: a slow frame can come later than that).
  place(cx) {
    if (this.follow && this.active >= 0) this.scroll.scroll_to_item(this.active);
    this.looking?.cancel();
    this.looking = cx.timer.after(30, (cx) => this.look(cx));
  }

  look(cx) {
    const next = this.cut();
    if (next.join() !== this.hidden.join()) { this.hidden = next; cx.notify(); }
  }

  // The tabs at least partly out of view.
  cut() {
    const from = this.scroll.offset().x, to = from + this.scroll.viewport_size().width, out = [];
    let x = 0;
    for (const id of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined || to <= from) return this.hidden;
      if (x < from - 1 || x + w > to + 1) out.push(id);
      x += w + GAP;
    }
    return out;
  }

  render(cx) {
    this.seen = bus.v;
    const ws = this.ws = workspace(cx);
    const t = theme();
    const space = spaces().find((s) => s.active);
    const shown = (space?.tabs ?? []).filter((x) => !x.settled), done = (space?.tabs.length ?? 0) - shown.length;
    const allPanes = panes();
    const w = window();
    const shows = center(), both = shows.editor && shows.terminal, editor = shows.editor && !both;
    const sidebar = findNode(layout(), "sidebar");
    this.shown = shown.map((x) => x.id);
    this.active = shown.findIndex((x) => x.active);
    const selected = this.shown[this.active], shape = `${selected}|${this.shown}`;
    if (selected !== this.selected) { this.selected = selected; this.follow = true; }
    if (shape !== this.shape) { this.shape = shape; this.place(cx); }
    const hidden = this.hidden.filter((id) => this.shown.includes(id));
    const stop = (_e, cx) => cx.stop_propagation();

    const item = (c) => {
      const lead = leadPane(c, allPanes);
      const program = lead?.program;
      const name = tabLabel(c, lead);
      const on = c.active;
      const ink = on ? t.foreground : t.muted, mark = statusMark(t, c.status);
      return h_flex().id(`tt-${c.id}`).h(28).px(10).gap(7).rounded(6).items_center().flex_none().text_size(12.5).cursor_pointer()
        .when(on && !editor, (el) => el.bg(t.selected).font_medium())
        .when(on && editor, (el) => el.border_1().border_color(t.border))
        .when(!on || editor, (el) => el.hover((s) => s.bg(t.hover)))
        .text_color(ink)
        .on_size_change((size, cx) => { this.widths.set(c.id, size.width / settings().zoom); this.place(cx); cx.notify(); })
        .tooltip(editor && on ? tr("{0} — show the terminal", name) : name)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from && from !== c.id && shown.some((x) => x.id === from)) run("tab.move", { id: from, index: c.index });
          else { run("tab.select", { id: c.id }); showTerminal(); }
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), (el) => el.child(div().flex_none().opacity(on ? 1 : 0.65).child(programIcon(program, ink))))
        .child(div().min_w(0).max_w(190).truncate().child(name))
        .when(Boolean(mark), (el) => el.child(mark))
        .when(on, (el) => el.child(div().id(`tt-close-${c.id}`).size(16).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tr("Close Tab"))
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
          .child(icon("close", 12))));
    };

    const button = (id, glyph, tip, action, size = 28, on = false) => div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6)
      .when(on, (el) => el.bg(t.selected)).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_mouse_down("left", stop).on_click(action).child(icon(glyph, 15));
    const chip = (id, glyph, text, tip, action) => h_flex().id(id).h(24).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.anchor = { x: e.position.x - e.local_position.x, y: 34 * settings().zoom }; })
      .on_click(action).child(icon(glyph, 14)).child(text);
    const windows = w?.platform === "windows";
    const capSize = windows ? 28 : 22;
    const caption = (id, glyph, tip, action) => div().id(id).size(capSize).flex_none().flex().items_center().justify_center()
      .rounded(windows ? 6 : capSize / 2).when(!windows, (el) => el.bg(t.raised)).text_color(t.muted)
      .hover((s) => s.bg(id === "tt-close-window" ? "#c42b1c" : t.hover).text_color(id === "tt-close-window" ? "#ffffff" : t.foreground))
      .tooltip(tip).on_mouse_down("left", stop).on_click(action).child(svg(`${ROOT}/icons/${glyph}.svg`).size(14));

    return h_flex().id("vsc-titlebar").size_full().pl(8).pr(8).gap(6).items_center().bg(t.chrome)
      .on_window_mouse_move((e) => { if (e.pressed_button !== "left") this.pressed = null; })
      // The padding always leaves a place to drag the window by.
      .child(h_flex().flex_1().min_w(240).h_full().pr(24).gap(GAP).items_center()
        .child(h_flex().id("tt-scroll").flex_initial().min_w(0).h_full().gap(GAP).items_center().overflow_x_scroll().track_scroll(this.scroll)
          .on_scroll_wheel((_e, cx) => { this.follow = false; this.place(cx); })
          .on_size_change((_size, cx) => { this.place(cx); cx.notify(); })
          .children(shown.map(item)))
        .when(hidden.length > 0, (el) => el.child(chip("tt-hidden", "chevron-down", String(hidden.length), tr("Tabs that didn't fit"), () => openTabList(this.anchor, space.id, hidden.length, hidden))))
        .child(button("tt-new", "plus", tr("New tab (agent or terminal)"), () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
        .when(done > 0, (el) => el.child(chip("tt-finished", "check", tr("Finished {0}", done), tr("Viewed sessions marked “✓”: open or close"), () => openTabList(this.anchor, space.id, done)))))
      .child(h_flex().id("tt-command").w(340).max_w_full().h(26).flex_shrink(1).min_w(120).px(10).gap(8).items_center().justify_center().rounded(6)
        .bg(t.hover).border_1().border_color(t.border).text_color(t.muted).text_size(12.5).cursor_pointer()
        .hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip(tr("Name — project files\n> — commands (Ctrl+Shift+P)\n@ — agents and tabs"))
        .on_mouse_down("left", stop)
        .on_click(() => perform("editor.quickOpen", { root: ws?.root ?? null, on: ws?.on ?? null, space: ws?.space ?? null }))
        .child(icon("search", 14))
        .child(div().min_w(0).truncate().child(tr("{0}: files, > commands, @ agents", space?.name ?? "Herdr"))))
      .child(h_flex().flex_none().h_full().gap(4).items_center()
        .child(button("tt-editor", editor ? "terminal" : "files-1", both ? tr("Hide Editor (Ctrl+`)") : editor ? tr("Show Terminal (Ctrl+`)") : tr("Show Editor (Ctrl+`)"), toggleEditor))
        .child(button("tt-beside", "split", both ? tr("Remove the Editor from the Side (Ctrl+Shift+S)") : tr("Terminal and Editor Side by Side (Ctrl+Shift+S)"), toggleBeside, 28, both))
        .child(button("tt-sidebar", "panel-right", sidebar?.hidden ? tr("Show Right Sidebar (Ctrl+Shift+B)") : tr("Hide Right Sidebar (Ctrl+Shift+B)"), () => run("layout.toggle", { id: "sidebar" })))
        .when(Boolean(w?.buttons), (el) => el.child(h_flex().ml(10).gap(8).flex_none()
          .child(caption("tt-min", "win-min", tr("Minimize"), () => run("window.minimize")))
          .child(caption("tt-max", w.maximized ? "win-restore" : "win-max", w.maximized ? tr("Restore") : tr("Maximize"), () => run("window.maximize")))
          .child(caption("tt-close-window", "win-close", tr("Close Window"), () => run("window.close"))))));
  }
}
