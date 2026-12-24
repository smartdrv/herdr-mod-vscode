// How notifications look: the shipped toast, which also goes to the desktop's own notifications
// while Herdr isn't the active window (Linux only: notify-send). The layout asks for it with
// "toast": "vscode" at its root.
import { div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, window, checking, exec, appHome } from "herdr";
import { tr } from "./i18n.js";
import { enqueue } from "./common.js";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const sent = new Set(); // toasts already passed on, by overlay id: a toast can be built more than once

// Waits for the click, up to ten minutes. A herdr-app started again makes the running one show its
// window; over another program KWin only allows that to a script of its own.
const SCRIPT = `t=$(mktemp) || exit 1
a=$(notify-send --app-name=Herdr --icon=herdr-app --hint=string:desktop-entry:herdr-app --action=default="$4" --activation-token-fd=3 -- "$1" "$2" 3>"$t")
token=$(cat "$t"); rm -f "$t"
[ -n "$a" ] || exit 0
echo clicked
kwin() { p=$1 m=org.kde.kwin.$2; shift 2; gdbus call --session --dest org.kde.KWin --object-path "$p" --method "$m" "$@"; }
{
  XDG_ACTIVATION_TOKEN=$token herdr-app
  id=$(kwin /Scripting Scripting.loadScript "$3" "herdr-raise-$$" | tr -dc 0-9)
  [ -n "$id" ] && kwin "/Scripting/Script$id" Script.run && kwin /Scripting Scripting.unloadScript "herdr-raise-$$"
} >/dev/null 2>&1`;
const escape = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function passOn(p) {
  if (checking() || !p.title || sent.has(p.overlay)) return;
  const w = window();
  if (w?.platform !== "linux" || (w.active && w.visible)) return;
  sent.add(p.overlay);
  // Queued: the toast's own work ends with the toast.
  enqueue(async () => {
    const res = await exec("sh", ["-c", SCRIPT, "herdr", String(p.title), escape(p.body), `${appHome()}/mods/vscode/raise.kwin.js`, tr("Open")], { timeout: 600000 }).catch(() => null);
    if (res?.stdout.includes("clicked") && p.action?.name) run(p.action.name, p.action.args ?? {});
  });
}

export class Toast {
  constructor() { passOn(props() ?? {}); }

  render(_cx) {
    const t = theme(), p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => (p.fitHeight ? div().child(value) : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value));
    return h_flex().id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18).gap(12).items_center().bg(t.popover).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(v_flex().flex_1().overflow_hidden()
        .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
        .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
        .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
          .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised).text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
            .child(this.copied ? "Copied" : "Copy")))));
  }
}
