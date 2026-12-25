// VSCode-style workspace for Herdr. One mod, several parts: the layout gives each block its
// `part` (titlebar, activity, explorer, search, scm, ci, editor, status); popups use tabs, menu and dialog.
// As the layout's "toast" it gets no part, only a notification.
import { View, div } from "gpui-kit";
import { props, theme } from "herdr";
import { tr } from "./i18n.js";
import { Activity } from "./activity.js";
import { Explorer } from "./explorer.js";
import { Search } from "./search.js";
import { Scm } from "./scm.js";
import { Ci } from "./ci.js";
import { EditorPart } from "./editor.js";
import { Status } from "./status.js";
import { Titlebar } from "./titlebar.js";
import { Menu, Dialog } from "./overlay.js";
import { TabList } from "./tabs.js";
import { Toast } from "./toast.js";

const PARTS = { activity: Activity, explorer: Explorer, search: Search, scm: Scm, ci: Ci, editor: EditorPart, status: Status, titlebar: Titlebar, tabs: TabList, menu: Menu, dialog: Dialog };

class Missing {
  constructor() { this.part = props()?.part; }
  render() {
    const t = theme();
    return div().size_full().p(12).bg(t.chrome).text_size(12).text_color(t.dim)
      .child(this.part ? tr("vscode: unknown part “{0}”", this.part) : tr("vscode: set props.part in the layout (titlebar, activity, explorer, search, scm, ci, editor, status)"));
  }
}

export default class VSCode extends View {
  init(_props, cx) {
    const p = props();
    const Part = PARTS[p?.part] ?? (!p?.part && p?.title ? Toast : Missing);
    this.impl = new Part(this, cx);
  }

  render(cx) {
    return this.impl.render(cx);
  }

  async close(cx) {
    this.closed = true;
    await this.impl.close?.(cx);
  }
}
