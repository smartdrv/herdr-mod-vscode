// The status bar: machine, branch (click: switch), sync (click: pull and push), what git is
// doing, the open file's indentation, encoding, line endings and language, how many agents wait,
// what the active terminal's agent is busy with, how many work, and the plan's limits.
import { div, Background, PathBuilder } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, agents, readTextFile, home, checking } from "herdr";
import { tr, lang } from "./i18n.js";
import { icon, attach, workspace, repoOf, bus, ops, center, showTerminal, waiting, agentName, BLUE } from "./common.js";
import { perform } from "./actions.js";
import { editorInfo } from "./editor.js";
import { Stage } from "./stage.js";

// Claude Code tells its limits only to its status line, so that script saves them here:
// { five_hour: { used_percentage, resets_at, at }, seven_day: {…} }, times in unix seconds. No file: not shown.
const LIMITS = "/.cache/claude-limits.json";
const LIMITS_EVERY = 15000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function left(sec) {
  const m = Math.max(0, Math.floor(sec / 60)), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? tr("{0}d {1}h", d, h % 24) : h ? tr("{0}h {1}m", h, String(m % 60).padStart(2, "0")) : tr("{0}m", m);
}
const clock = (sec) => new Date(sec * 1000).toTimeString().slice(0, 5);
function limitInfo(name, span, limit) {
  if (typeof limit?.used_percentage !== "number") return null;
  const rest = limit.resets_at - Date.now() / 1000, day = new Date(limit.resets_at * 1000), two = (n) => String(n).padStart(2, "0");
  const seen = tr("As of {0}", clock(limit.at));
  // Past its reset the old figure means nothing, and the new one comes with the next answer.
  if (rest <= 0) return { name, used: 0, percent: "—", rest: tr("reset"), tip: tr("Claude's {0} limit has reset, no new data yet\n{1}", span, seen) };
  const percent = `${Math.round(limit.used_percentage)}%`, date = lang() === "ru" ? `${two(day.getDate())}.${two(day.getMonth() + 1)}` : `${MONTHS[day.getMonth()]} ${day.getDate()}`;
  const when = `${rest > 86400 ? `${date} ` : ""}${tr("at {0}", clock(limit.resets_at))}`;
  return { name, used: Math.min(100, Math.max(0, limit.used_percentage)), percent, rest: left(rest), tip: tr("Claude's {0} limit: {1} used\nResets in {2}, {3}\n{4}", span, percent, left(rest), when, seen) };
}

// A limit's bar uncovers the start of one fixed scale, so its end has the color of the use so far.
const SCALE = [[0, 0x0aac23], [50, 0xfbb315], [75, 0xf5822b], [90, 0xdc3c3d], [100, 0xdc3c3d]];
const BAR = { w: 72, h: 8, r: 3 };
function scaleColor(used) {
  const i = Math.max(1, SCALE.findIndex(([at]) => used <= at)), [a, from] = SCALE[i - 1], [b, to] = SCALE[i];
  const mix = (shift) => Math.round(((from >> shift) & 255) + (((to >> shift) & 255) - ((from >> shift) & 255)) * (used - a) / (b - a));
  return `#${[16, 8, 0].map((shift) => mix(shift).toString(16).padStart(2, "0")).join("")}`;
}
// A native gradient has two colors and children aren't clipped by round corners, so each part of the
// scale is its own path that follows the bar's outline.
function limitBar(used) {
  const end = used > 0 ? Math.max(2, BAR.w * used / 100) : 0, r = Math.min(BAR.r, end / 2);
  const inset = (x) => { const d = Math.min(x, end - x); return d < r ? r - Math.sqrt(r * r - (r - d) ** 2) : 0; };
  const parts = SCALE.slice(1).map(([to], i) => [BAR.w * SCALE[i][0] / 100, Math.min(end, BAR.w * to / 100)]).filter(([from, to]) => to > from);
  return div().relative().flex_none().w(BAR.w).h(BAR.h).rounded(BAR.r).bg(`${scaleColor(used)}38`).children(parts.map(([from, stop]) => {
    // Each part runs 1 px on under the next one: at a zoom like 125% they would show a gap.
    const to = Math.min(end, stop + 1), xs = [from, to];
    for (let k = 1; k < 8; k++) xs.push(r * k / 8, end - r * k / 8);
    const line = [...new Set(xs)].filter((x) => x >= from && x <= to).sort((a, b) => a - b);
    const at = (x, y) => [`${100 * (x - from) / (to - from)}%`, `${100 * y / BAR.h}%`];
    const shape = PathBuilder.fill().add_polygon([...line.map((x) => at(x, inset(x))), ...line.reverse().map((x) => at(x, BAR.h - inset(x)))], true).build();
    return globalThis.window.paint_path(shape, Background.linear_gradient(90, scaleColor(100 * from / BAR.w), Background.stop(scaleColor(100 * stop / BAR.w), (stop - from) / (to - from))))
      .absolute().top(0).left(from).w(to - from).h(BAR.h);
  }));
}

export class Status {
  constructor(view, cx) {
    this.limits = [];
    this.limitsAt = 0;
    this.stage = new Stage();
    attach(this, view, cx);
  }

  tick(cx) {
    this.stage.tick(cx);
    if (checking() || Date.now() - this.limitsAt < LIMITS_EVERY) return;
    this.limitsAt = Date.now();
    cx.spawn(async (cx) => {
      let saved = null;
      try { saved = JSON.parse((await readTextFile(home() + LIMITS)) ?? "null"); } catch {}
      const next = [limitInfo("5h", tr("5-hour"), saved?.five_hour), limitInfo("7d", tr("7-day"), saved?.seven_day)].filter(Boolean);
      if (JSON.stringify(next) !== JSON.stringify(this.limits)) { this.limits = next; cx.notify(); }
    });
  }

  render(cx) {
    this.seen = bus.v;
    const ws = this.ws = workspace(cx);
    const t = theme();
    const r = repoOf(ws), st = r?.status;
    const busy = [...ops][0] ?? null;
    const a = { root: r?.root ?? null, on: r?.on ?? null, space: ws?.space ?? null };
    const item = (id, tip, action) => h_flex().id(id).h_full().px(7).gap(4).items_center().flex_none()
      .when(Boolean(action), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(action))
      .when(Boolean(tip), (el) => el.tooltip(tip));
    const doc = center().editor ? editorInfo.active : null;
    const stage = this.stage.shown;
    const need = waiting(), working = agents().filter((x) => x.status === "working");
    const names = (list) => list.map((x) => `${agentName(x)} · ${x.space_name}`).join("\n");
    const dirty = Boolean(st?.files.some((f) => !f.untracked && !f.conflict && f.y !== "."));
    const staged = Boolean(st?.files.some((f) => !f.untracked && f.x !== "."));
    return h_flex().id("vsc-status").size_full().bg(t.chrome).border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
      .child(h_flex().h_full().px(9).gap(5).items_center().flex_none().bg(BLUE).text_color("#ffffff")
        .tooltip(ws?.on ? tr("Space on the machine {0}", ws.on) : tr("This device"))
        .child(icon("remote", 14))
        .when(Boolean(ws?.on), (el) => el.child(div().text_size(12).child(ws.on))))
      .when(Boolean(st), (el) => el.child(item("st-branch", tr("Switch branch…"), () => perform("git.checkoutPick", a))
        .child(icon("git-branch", 13))
        .child(div().child(`${st.branch ?? (st.oid ? st.oid.slice(0, 8) : "—")}${dirty ? "*" : ""}${staged ? "+" : ""}`))))
      .when(Boolean(st?.upstream), (el) => el.child(item("st-sync", tr("Sync with {0}", st.upstream), () => perform("git.sync", a))
        .child(busy ? icon("spinner", 13).spin(900) : icon("refresh", 13))
        .when(st.behind > 0 || st.ahead > 0, (el) => el.child(div().child(`${st.behind}↓ ${st.ahead}↑`)))))
      .when(Boolean(st) && !st.upstream && Boolean(st.branch), (el) => el.child(item("st-publish", "Publish Branch", () => perform("git.publish", a)).child(icon("cloud-upload", 13))))
      .when(Boolean(busy), (el) => el.child(item("st-op", null, null).child(div().child(`Git: ${busy.label}…`))))
      .when(Boolean(r?.error), (el) => el.child(item("st-error", r.error, null).child(icon("warning", 13).text_color("#cca700"))))
      .child(div().flex_1())
      .when(Boolean(doc?.state), (el) => el
        .when(Boolean(doc.readonly), (el) => el.child(item("st-ro", tr("Read-only"), null).child(div().child("Read-only"))))
        .child(item("st-indent", null, null).child(div().child(doc.indent?.tabs ? `Tab Size: ${doc.indent.size}` : `Spaces: ${doc.indent?.size ?? 2}`)))
        .child(item("st-enc", null, null).child(div().child("UTF-8")))
        .child(item("st-eol", null, null).child(div().child(doc.eol ?? "LF")))
        .child(item("st-lang", null, null).child(icon("code", 13)).child(div().child(doc.lang?.name ?? ""))))
      .when(need.length > 0, (el) => el.child(item("st-waiting", tr("Waiting for you (Ctrl+Shift+A goes to the next):\n{0}", names(need)), () => perform("agent.next", a))
        .text_color(need[0].status === "blocked" ? t.blocked : t.done).child(icon("bell", 13)).child(div().child(tr("{0} waiting", need.length)))))
      .when(Boolean(stage), (el) => el.child(item("st-stage", stage.tip, center().terminal ? null : showTerminal)
        .child(icon(stage.icon, 13).text_color(t[stage.color]).loop("opacity", { from: 0.45, to: 1, period: 1600 }))
        .child(div().text_color(t.foreground).child(stage.label))
        .when(Boolean(stage.time), (el) => el.child(div().text_color(t.dim).child(stage.time)))))
      .when(working.length > 0, (el) => el.child(item("st-working", tr("Working:\n{0}", names(working)), null)
        .child(icon("spinner", 12).text_color(t.working).spin(900)).child(div().child(tr("{0} working", working.length)))))
      .children(this.limits.map((x, i) => item(`st-limit-${i}`, x.tip, null).gap(6)
        .child(div().child(x.name)).child(limitBar(x.used)).child(div().text_color(t.foreground).child(x.percent)).child(div().text_color(t.dim).child(x.rest))))
      .child(div().w(6).flex_none());
  }
}
