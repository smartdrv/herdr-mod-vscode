// Watches the active tab's terminal for the status bar's stage: its programs (ps) and the transcript of
// the Claude Code session in it, or of the helper that works for it now.
import { spaces, panes, focused, agents, terminals, exec, window } from "herdr";
import { tr } from "./i18n.js";
import { leadPane, onWindows, clip } from "./common.js";
import { newLog, readLog, stageOf } from "./stage-model.js";

const LOOK = {
  code: ["writing code", "pencil", "ansi4"],
  docs: ["writing docs", "file", "ansi4"],
  tests: ["running tests", "flask", "ansi3"],
  checks: ["checks", "check", "ansi6"],
  gates: ["gates", "check", "ansi6"],
  build: ["building", "settings", "ansi3"],
  browser: ["testing in the browser", "globe", "ansi6"],
  review: ["reviewing", "eye", "ansi5"],
  commit: ["committing", "commit", "ansi2"],
  read: ["reading files", "search", "muted"],
  web: ["searching the web", "globe", "muted"],
  command: ["running a command", "terminal", "muted"],
  think: ["thinking", "ellipsis", "muted"],
};

// Arguments: the terminal's pid, the transcript read so far and its size then. Prints the pid's
// programs, then "@log path size from", "@meta {…}" for a helper, "@text" and the bytes since "from".
// Claude Code keeps sessions/<pid>.json with its session's id; a finished helper's meta says so.
const PROBE = `
tree=$(ps -Ao pid=,ppid=,etime=,args= | awk -v root="$1" '
  { up[$1] = $2; line[$1] = $0; pid[NR] = $1 }
  END { for (i = 1; i <= NR; i++) {
    x = pid[i]
    for (n = 0; x != root && x > 1 && n < 50; n++) x = up[x]
    if (x == root) print substr(line[pid[i]], 1, 2000)
  } }')
printf '%s\\n' "$tree"
claude="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}" id=
for p in $(printf '%s\\n' "$tree" | awk '$1 ~ /^[0-9]+$/ { print $1 }'); do
  [ -f "$claude/sessions/$p.json" ] || continue
  id=$(sed -n 's/.*"sessionId": *"\\([^"]*\\)".*/\\1/p' "$claude/sessions/$p.json")
  break
done
[ -n "$id" ] || exit 0
for log in "$claude"/projects/*/"$id.jsonl"; do break; done
[ -f "$log" ] || exit 0
helper=$(find "\${log%.jsonl}/subagents" -name 'agent-*.jsonl' -mmin -20 2>/dev/null | while IFS= read -r f; do
  grep -q '"finished": *true' "\${f%.jsonl}.meta.json" 2>/dev/null || printf '%s\\0' "$f"
done | xargs -0 ls -td -- 2>/dev/null | head -n 1)
[ -f "$helper" ] && log=$helper
size=$(($(wc -c < "$log"))) from=0
[ "$log" = "$2" ] && from=$3
[ "$from" -le "$size" ] && [ $((size - from)) -le 1000000 ] || from=$((size > 1000000 ? size - 1000000 : 0))
printf '@log %s %s %s\\n' "$size" "$from" "$log"
[ -f "$helper" ] && printf '@meta %s\\n' "$(tr -d '\\n' < "\${log%.jsonl}.meta.json")"
echo @text
tail -c +$((from + 1)) "$log" | head -c $((size - from))
`;

// The terminal the active tab shows: the focused pane's, else its agent's.
function activeTerminal() {
  const space = spaces().find((s) => s.active), tab = space?.tabs.find((t) => t.active);
  if (!tab) return null;
  const f = focused(), own = panes().filter((p) => p.tab === tab.id && p.terminal);
  const pane = own.find((p) => p.pane === f?.pane) ?? leadPane(tab, own);
  const address = (pane?.pane === f?.pane && f?.shown) || pane?.terminal;
  const t = address && terminals().find((x) => x.address === address);
  return t?.pid ? { address, pid: t.pid, cwd: t.cwd, on: space.machine ?? null, works: agents().some((a) => a.address === address && a.status === "working") } : null;
}

const time = (ms) => { const m = Math.floor(ms / 60000); return m < 1 ? "" : m < 60 ? tr("{0}m", m) : tr("{0}h {1}m", Math.floor(m / 60), String(m % 60).padStart(2, "0")); };
const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

export class Stage {
  constructor() {
    this.shown = null; // { label, icon, color, time, tip }
    this.of = null;
    this.at = 0;
    this.busy = false;
    this.log = { path: "", size: 0, meta: null, data: newLog() };
    this.last = null;
  }

  tick(cx) {
    const t = activeTerminal(), key = t?.address ?? null;
    if (key !== this.of) {
      Object.assign(this, new Stage(), { of: key, busy: this.busy });
      cx.notify();
    }
    if (!t || this.busy || onWindows(t.on) || window()?.visible === false) return;
    if (Date.now() - this.at < (t.works || this.shown ? 3000 : 6000)) return;
    this.at = Date.now();
    this.busy = true;
    cx.spawn(async (cx) => {
      let shown = null;
      try { shown = await this.look(t); } catch {} finally { this.busy = false; }
      if (this.of !== key || JSON.stringify(shown) === JSON.stringify(this.shown)) return;
      this.shown = shown;
      cx.notify();
    });
  }

  async look(t) {
    const out = (await exec("sh", ["-c", PROBE, "sh", String(t.pid), this.log.path, String(this.log.size)], { on: t.on, timeout: 15000 })).stdout;
    if (this.of !== t.address) return null;
    const cut = out.indexOf("\n@text\n"), head = (cut < 0 ? out : out.slice(0, cut)).split("\n");
    const log = head.map((line) => /^@log (\d+) (\d+) (.+)$/.exec(line)).find(Boolean), meta = head.find((line) => line.startsWith("@meta "));
    if (log) {
      const [, size, from, path] = log;
      if (path !== this.log.path || Number(from) !== this.log.size) this.log = { path, size: 0, meta: null, data: newLog() };
      this.log.size = Number(size);
      try { this.log.meta = meta ? JSON.parse(meta.slice(6)) : null; } catch {}
      readLog(this.log.data, out.slice(cut + 7));
    }
    const now = Date.now(), helper = log ? this.log.meta : null, calls = log ? this.log.data.calls : [];
    // An idle agent has no stage, but a test run left in the background does.
    const stage = stageOf({ lines: head, calls: t.works && log ? calls : null, role: helper?.agentType, now });
    if (!stage) { this.last = null; return null; }
    // Within one stage the latest call changes, its beginning doesn't.
    if (this.last?.kind !== stage.kind) this.last = { kind: stage.kind, at: stage.at };
    const [name, icon, color] = LOOK[stage.kind], label = tr(name), took = time(now - this.last.at);
    const short = (text) => clip(String(text ?? "").replaceAll(t.cwd + "/", "").replace(/\s+/g, " "), 90);
    const steps = calls.filter((c) => c.text).slice(-5).map((c) => `${clock(c.at)}  ${LOOK[c.kind] ? tr(LOOK[c.kind][0]) : c.name}: ${short(c.text)}`);
    return { label, icon, color, time: took, tip: [
      tr("Active terminal: {0}{1}", label, took && `, ${took}`),
      stage.text && short(stage.text),
      helper && tr("Subagent {0}", [helper.agentType, helper.description].filter(Boolean).join(" · ")),
      steps.length && tr("\nLast steps:\n{0}", steps.join("\n")),
    ].filter(Boolean).join("\n") };
  }
}
