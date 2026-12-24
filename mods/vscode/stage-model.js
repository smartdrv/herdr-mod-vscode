// What the agent in a terminal is busy with (writing code, running tests…), told from the programs its
// terminal runs and from the latest tool calls in its Claude Code transcript. Plain data in and out.

const NPM = "^(?:npm|pnpm|yarn|bun) (?:run )?";
// In the order they matter when several run at once.
const PROGRAMS = [
  ["tests", new RegExp(NPM + "(?:t|test\\S*|contract\\S*|e2e\\S*)(?=\\s|$)")],
  ["tests", /^(?:vitest|jest|mocha|ava|pytest|unittest|tox|phpunit|rspec|ctest|gotestsum|tests?\.py|\S+\.test)(?=[\s.]|$)/],
  ["tests", /^(?:go|cargo|dotnet|deno|make|playwright|cypress) (?:test|nextest|run-ct)(?=\s|$)/],
  ["build", /^docker (?:compose |buildx )?(?:build|bake)(?=\s|$)|^(?:go|cargo|dotnet|nuxt|vite|next) (?:build|generate)(?=\s|$)|^(?:webpack|rollup|esbuild|make|cmake|gradlew?|mvn)(?=\s|$)/],
  ["build", new RegExp(NPM + "(?:build|generate)\\S*(?=\\s|$)")],
  ["checks", new RegExp(NPM + "(?:lint|type-?check|check|format)\\S*(?=\\s|$)")],
  ["checks", /^(?:vue-tsc|tsc|eslint|oxlint|biome|prettier|stylelint|staticcheck|golangci-lint|gofmt|ruff|mypy|pyright|flake8|shellcheck)(?=[\s.]|$)|^go vet(?=\s|$)|^cargo (?:check|clippy|fmt)(?=\s|$)/],
  ["gates", /^gates\.py(?=\s|$)/],
  ["commit", /^git (?:-[cC] \S+ )*(?:add|commit|push|merge|rebase|cherry-pick)(?=\s|$)/],
];
const LONG = [...new Set(PROGRAMS.map(([kind]) => kind))];
const CODE = /^sed (?:-\S+ )*-i/;
const READ = /^(?:cat|head|tail|less|ls|find|fd|grep|rg|sed|awk|wc|tree|stat|diff|jq|sort|du|file)(?=\s|$)|^git (?:-[cC] \S+ )*(?:status|log|diff|show|blame|grep|ls-files|rev-parse)(?=\s|$)/;

// What only leads to the program itself: "cd x && FOO=1 timeout 60 npx vitest" is vitest,
// "/usr/bin/node /repo/node_modules/.bin/vitest" too.
const LEAD = [
  /^["'({\s]+/,
  /^(?:do|then|else|exec|time|sudo|nohup|env|command|npx|bunx|!)\s+/,
  /^timeout\s+(?:-\S+\s+)*[\d.]+\w?\s+/,
  /^(?:npm|pnpm|yarn)\s+(?:exec|dlx)\s+(?:--\s+)?/,
  /^[A-Za-z_]\w*=\S*\s+/,
  /^[^\s"']*\/(?=[^\s/])/,
  /^(?:node|python3?|bash|sh|zsh)\s+(?:-[-\w=]+\s+)*(?=[^\s-])/,
  /^remote\.py\s+exec\s+/,
];
function program(part) {
  for (let i = 0; i < 20; i++) {
    const lead = LEAD.find((re) => re.test(part));
    if (!lead) break;
    part = part.replace(lead, "");
  }
  return part.replace(/\s+/g, " ");
}

/** The kind of a shell command, or null: its tests, build, checks or commit first, then edits and reads. */
export function commandKind(text) {
  const parts = String(text ?? "").split(/&&|\|\||[;|\n(]/).map(program);
  for (const part of parts) for (const [kind, re] of PROGRAMS) if (re.test(part)) return kind;
  return parts.some((part) => CODE.test(part)) ? "code" : parts.some((part) => READ.test(part)) ? "read" : null;
}

// ---------------------------------------------------------------- programs

const seconds = (etime) => {
  const [clock, days] = etime.split("-").reverse();
  return clock.split(":").reduce((sum, n) => sum * 60 + Number(n), 0) + Number(days ?? 0) * 86400;
};

/** The test run, build… under way among "pid ppid etime args" lines, or null: { kind, sec, text }. */
export function running(lines) {
  const all = new Map();
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    // The agent's own shell quotes the whole command: what runs is its children.
    const kind = m[4].includes("/shell-snapshots/") ? null : commandKind(m[4]);
    all.set(m[1], { up: m[2], sec: seconds(m[3]), text: m[4], kind: LONG.includes(kind) ? kind : null });
  }
  // The innermost program says most (gates → vitest), but its time is the outermost one's of that kind:
  // test workers come and go.
  const outer = new Set(), found = [];
  const above = (p) => { const list = []; for (let x = all.get(p.up); x && list.length < 50; x = all.get(x.up)) list.push(x); return list; };
  for (const p of all.values()) if (p.kind) for (const x of above(p)) outer.add(x);
  for (const p of all.values()) if (p.kind && !outer.has(p)) found.push([p, ...above(p).filter((x) => x.kind === p.kind)].pop());
  return found.sort((a, b) => LONG.indexOf(a.kind) - LONG.indexOf(b.kind) || b.sec - a.sec)[0] ?? null;
}

// ---------------------------------------------------------------- transcript

const BROWSER = /mcp__\w*(?:playwright|browser|chrome)/i;
// Scratch files are neither code nor documents.
const fileKind = (path) => (/^["'\x60]?\/tmp\/|scratch/i.test(path) ? null : /\.(?:mdx?|rst|txt)\b/i.test(path) ? "docs" : "code");
function scriptKind(code) {
  const written = [...code.matchAll(/(?:(?<![.\w])(?:edit|write)|\btools\.(?:Edit|Write))\s*\(([^,]*)/g)].map((m) => fileKind(m[1].replace(/^[^"'\x60]*file_path:\s*/, "")));
  const shell = [...code.matchAll(/\$\x60([^\x60]*)/g)].map((m) => commandKind(m[1]));
  return written.find((kind) => kind === "code") ?? written.find(Boolean) ?? (BROWSER.test(code) ? "browser" : null)
    ?? LONG.find((kind) => shell.includes(kind)) ?? shell.find(Boolean) ?? (/(?<![.\w])file\(/.test(code) ? "read" : null);
}
function call(name, input) {
  const path = input.file_path ?? input.notebook_path;
  if (/^(?:Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return { kind: fileKind(path ?? ""), text: path };
  if (/^(?:Read|Glob|Grep|LSP)$/.test(name)) return { kind: "read", text: path ?? input.pattern };
  if (/^Web(?:Search|Fetch)$/.test(name)) return { kind: "web", text: input.query ?? input.url };
  if (name === "Bash") return { kind: commandKind(input.command), text: input.description ?? input.command };
  if (name === "REPL") return { kind: scriptKind(input.code ?? ""), text: input.description };
  return { kind: BROWSER.test(name) ? "browser" : null, text: input.description };
}

export const newLog = () => ({ rest: "", turn: null, calls: [] });
/** Adds a transcript's next bytes to its log: calls { id, name, at, end, kind, text }, the last 60. */
export function readLog(log, text) {
  const lines = (log.rest + text).split("\n");
  log.rest = lines.pop();
  for (const line of lines) {
    if (!/"type":"tool_(?:use|result)"/.test(line) || line.startsWith('{"type":"api-request')) continue;
    let d;
    // A tail starts in the middle of a line.
    try { d = JSON.parse(line); } catch { continue; }
    const at = Date.parse(d.timestamp), message = d.message;
    if (!at || !Array.isArray(message?.content)) continue;
    // A new answer means that every call before it is over, even one whose result was never written.
    if (d.type === "assistant" && message.id !== log.turn) {
      log.turn = message.id;
      for (const c of log.calls) c.end ??= at;
    }
    for (const b of message.content) {
      if (b.type === "tool_result") {
        const c = log.calls.find((x) => x.id === b.tool_use_id);
        if (c) c.end = at;
      } else if (b.type === "tool_use" && b.name === "Poll") {
        // REPL only starts its script: the Poll after it lasts until the script ends.
        const script = log.calls.findLast((x) => x.name === "REPL");
        if (script) { script.id = b.id; script.end = null; }
      } else if (b.type === "tool_use") log.calls.push({ id: b.id, name: b.name, at, end: null, ...call(b.name, b.input ?? {}) });
    }
  }
  log.calls = log.calls.slice(-60);
  return log;
}

// ---------------------------------------------------------------- stage

// Between two edits an agent reads and thinks, and all of that is still writing code.
const RECENT = 120000;
function fromCalls(calls, now) {
  const open = calls.findLast((c) => !c.end), last = calls.at(-1);
  if (open?.kind && open.kind !== "read") return { kind: open.kind, at: open.at };
  if (open && !open.kind && now - open.at > 5000) return { kind: "command", at: open.at };
  let read = null;
  for (const c of [...calls].reverse()) {
    if (now - (c.end ?? now) > RECENT || LONG.includes(c.kind) || c.kind === "browser") break;
    if (c.kind === "code" || c.kind === "docs") return { kind: c.kind, at: c.at };
    if (c.kind) read ??= { kind: c.kind, at: c.at };
  }
  return read ?? { kind: "think", at: last?.end ?? now };
}

// A helper with one job is doing it while it only reads and thinks.
const ROLES = [[/review/i, "review"], [/playwright|browser|tester/i, "browser"], [/commit/i, "commit"]];

/** The stage: { kind, at }, "at" being when it began, and "text", the command, if a program runs. "role" is the
 *  helper's type, if a helper works. */
export function stageOf({ lines, calls, role, now }) {
  const run = running(lines);
  if (run) return { kind: run.kind, at: now - run.sec * 1000, text: run.text };
  if (!calls) return null;
  const stage = fromCalls(calls, now), own = ROLES.find(([re]) => re.test(role ?? ""))?.[1];
  return own && ["read", "web", "command", "think"].includes(stage.kind) ? { ...stage, kind: own } : stage;
}
