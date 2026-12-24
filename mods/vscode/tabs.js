// The title bar's tabs that have no room or no work left: which ones count as finished, and the
// popup that lists the hidden or the finished ones (part "tabs").
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, props, run, openOverlay, closeOverlay, theme } from "herdr";
import { tr } from "./i18n.js";
import { icon, tabLabel, leadPane, showTerminal, relativeTime } from "./common.js";
import { perform } from "./actions.js";

const ROW = 30, MAX_ROWS = 12;

const resting = (tab) => tab.status === null || tab.status === "idle";
// Named "✓ …" (the pipeline does so at the end of a session), seen, and not the shown one.
export const finished = (tab) => tab.named && tab.name.startsWith("✓") && !tab.active && resting(tab);
// Put away and still at rest: what "close all" may close.
export const closable = (space) => (spaces().find((s) => s.id === space)?.tabs ?? []).filter((tab) => tab.settled && resting(tab));

export const programIcon = (program, ink) => (program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14));
export function statusMark(t, status) {
  if (status === "working") return icon("spinner", 12).text_color(t.working).spin(900);
  if (status === "blocked" || status === "done") return div().size(6).rounded(3).flex_none().bg(t[status]);
  return null;
}

// `ids`: the tabs to list; without them, the space's settled ones.
export function openTabList(at, space, count, ids = null) {
  const height = Math.min(count, MAX_ROWS) * ROW + 10 + (ids ? 0 : 9 + ROW);
  openOverlay({ mod: "vscode", kind: "popup", frame: "none", width: 320, height, at, props: { part: "tabs", space, ids } });
}

export class TabList {
  constructor(view, cx) {
    this.p = props() ?? {};
    this.at = -1;
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  close() { closeOverlay(this.p.overlay); }

  rows() {
    const tabs = spaces().find((s) => s.id === this.p.space)?.tabs ?? [];
    return tabs.filter((tab) => (this.p.ids ? this.p.ids.includes(tab.id) : tab.settled));
  }

  pick(tab) {
    this.close();
    run("tab.select", { id: tab.id });
    showTerminal();
  }

  drop(tab, name) {
    if (!resting(tab)) { this.close(); perform("tab.closeAsk", { tab: tab.id, name, status: tab.status }); return; }
    run("tab.close", { id: tab.id });
    if (this.rows().every((x) => x.id === tab.id)) this.close();
  }

  render() {
    const t = theme(), all = panes(), rows = this.rows();
    if (this.at >= rows.length) this.at = rows.length - 1;
    const row = (tab, i) => {
      const lead = leadPane(tab, all), program = lead?.program, name = tabLabel(tab, lead), mark = statusMark(t, tab.status);
      return h_flex().id(`tl-${tab.id}`).h(ROW).flex_none().pl(8).pr(5).gap(8).rounded(5).items_center().cursor_pointer()
        .when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click(() => this.pick(tab))
        .child(div().size(14).flex_none().when(Boolean(program?.icon), (el) => el.child(programIcon(program, t.muted))))
        .child(div().flex_1().min_w(0).truncate().child(name))
        .when(Boolean(mark), (el) => el.child(mark))
        .when(Boolean(tab.changed_at), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(relativeTime(tab.changed_at / 1000))))
        .child(div().id(`tl-close-${tab.id}`).size(20).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(t.dim).hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip(tr("Close Tab")).accessibility_label(tr("Close Tab"))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.drop(tab, name); cx.notify(); })
          .child(icon("close", 12)));
    };
    return v_flex().id("vsc-tabs").track_focus(this.focus).w_full().max_h_full().p(4).rounded(8).bg(t.popover).border_1().border_color(t.border)
      .text_size(12.5).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if ((e.key === "down" || e.key === "up") && rows.length) {
          this.at = e.key === "down" ? (this.at + 1) % rows.length : (Math.max(this.at, 0) + rows.length - 1) % rows.length;
          this.scroll.scroll_to_item(this.at);
        }
        else if (e.key === "enter" && rows[this.at]) this.pick(rows[this.at]);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(v_flex().id("tl-rows").min_h(0).flex_initial().overflow_y_scroll().track_scroll(this.scroll).children(rows.map(row)))
      .when(!this.p.ids, (el) => el
        .child(div().h(9).flex_none().flex().items_center().child(div().h(1).w_full().bg(t.border)))
        .child(h_flex().id("tl-close-all").h(ROW).flex_none().px(8).gap(8).rounded(5).items_center().cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => { this.close(); perform("tab.closeFinishedAsk", { space: this.p.space }); })
          .child(icon("close", 14)).child(tr("Close All…"))));
  }
}
