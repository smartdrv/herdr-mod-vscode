// GitHub Actions' data, free of Herdr's API: what gh picks from GitHub's answers, what a run's state
// means, what the activity bar's badge counts, and a job's log made readable.
const JOB = "{id, name, status, conclusion, started: .started_at, ended: .completed_at, url: .html_url, steps: ((.steps // []) | map({number, name, status, conclusion, started: .started_at, ended: .completed_at}))}";
export const JQ = {
  workflows: ".workflows | map({id, name, state})",
  runs: ".workflow_runs | map({id, name, title: .display_title, number: .run_number, workflow: .workflow_id, branch: .head_branch, event, status, conclusion, started: .run_started_at, updated: .updated_at, url: .html_url})",
  jobs: ".jobs | map(" + JOB + ")",
  job: JOB,
};

// A run, a job or a step: ok, failed, running, waiting, skipped or stopped (cancelled and the like).
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
export function stateOf({ status, conclusion }) {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "waiting";
  if (conclusion === "success") return "ok";
  return FAILED.has(conclusion) ? "failed" : conclusion === "skipped" ? "skipped" : "stopped";
}

// Under way by itself; "waiting" is a run that a person has to approve, maybe for days.
export const isGoing = (run) => run.status !== "completed" && run.status !== "waiting";

// How many runs are going, and how many workflows ended their latest run badly since the person last looked.
export function summary(runs, seen = "") {
  const last = new Map();
  for (const run of runs) if (run.status === "completed" && !last.has(run.workflow)) last.set(run.workflow, run);
  return {
    going: runs.filter(isGoing).length,
    failed: [...last.values()].filter((run) => stateOf(run) === "failed" && run.updated > seen).length,
  };
}

// Seconds from start to end, or to now while it runs.
export function seconds({ started, ended }, now = Date.now()) {
  const from = Date.parse(started ?? ""), to = ended ? Date.parse(ended) : now;
  return Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, Math.round((to - from) / 1000)) : null;
}

// Colors; gh prints the escape character itself as "^[".
const ANSI = /(?:\x1b|\^\[)\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// The first line of a step, as the runner writes it.
const STARTS = /^(##\[group\]Run |Post job cleanup\.|Cleaning up orphan processes)/;
const WORDS = { "##[group]": "▸ ", "##[error]": "Error: ", "##[warning]": "Warning: ", "##[notice]": "Notice: ", "##[command]": "$ ", "[command]": "$ " };
const WORD = /^(?:##)?\[[a-z]+\]/;

// "gh run view --log" gives "job, step, time and text" lines: the time (to a second) and the text.
function split(line) {
  const from = line.indexOf("\t", line.indexOf("\t") + 1) + 1, z = line.indexOf("Z", from);
  const time = z < 0 ? "" : line.slice(from, z).trim(); // the first line may have a byte order mark
  return time.length > 19 && time.length < 32 && time[10] === "T" ? [time.slice(0, 19), line.slice(z + 2)] : ["", line.slice(from)];
}

// The lines mostly come without the step's name, so the steps are told by their times and by how a step's log
// starts. The text gets a heading per step; "at" says on which line each step starts, or a failed one says why;
// "error" is the first such line. Lines count from 1. Herdr stops a script that is busy for too long, so a long
// log is read in portions, with a pause after each.
export async function readLog(raw, steps, heading, pause) {
  const out = [], at = new Map(), lines = raw.replace(/\n$/, "").split("\n");
  const queue = steps.filter((s) => s.started && s.conclusion !== "skipped").sort((a, b) => a.number - b.number);
  let step = null, blamed = null, error = null, anyError = null;
  const begins = (time, text) => {
    if (!step) return true;
    const from = queue[0].started.slice(0, 19);
    return time > from || (time === from && STARTS.test(text));
  };
  for (let i = 0; i < lines.length; i++) {
    if (i % 2000 === 1999) await pause();
    let [time, text] = split(lines[i]);
    if (text.includes("\r")) text = text.replace(/\r$/, "").replace(/^.*\r/, "");
    if (text.includes("^[") || text.includes("\x1b")) text = text.replace(ANSI, "");
    while (queue.length && begins(time, text)) {
      const first = !step;
      step = queue.shift();
      if (!first) out.push("");
      out.push(heading(step));
      at.set(step.number, out.length);
      // A step that ended before this line only gets its heading: it wrote nothing.
      if (first || (STARTS.test(text) && !(step.ended && step.ended.slice(0, 19) < time))) break;
    }
    const word = text[0] === "#" || text[0] === "[" ? WORD.exec(text)?.[0] : null;
    if (word === "##[endgroup]") continue;
    out.push(word && word in WORDS ? WORDS[word] + text.slice(word.length) : text);
    if (word === "##[error]") {
      anyError ??= out.length;
      if (step && stateOf(step) === "failed" && blamed !== step) { blamed = step; at.set(step.number, out.length); error ??= out.length; }
    }
  }
  return { text: out.join("\n"), at, error: error ?? anyError };
}
