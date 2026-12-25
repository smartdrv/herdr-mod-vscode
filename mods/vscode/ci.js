// GitHub Actions: the latest runs of the shown repository's workflows. A run unfolds into its jobs, a job
// into its steps, and a step opens the job's log in the editor. All of it comes from GitHub's own command
// line tool, gh, with the person's sign-in; the mod only reads.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, shared, setShared, window, notify } from "herdr";
import { tr } from "./i18n.js";
import {
  icon, attach, workspace, repoOf, repoAt, bus, bump, sideState, clip, openTab, activeTab, iconButton, viewTitle, relativeTime, isDark, BLUE } from "./common.js";
import { pick } from "./actions.js";
import { JQ, stateOf, isGoing, summary, seconds, readLog } from "./ci-model.js";

const ROW = 22, RUN = 42;

// ---------------------------------------------------------------- data

// Per repo: { runs, workflows, open: unfolded run ids, jobs: run id → { of, list, error }, error: { kind, text } }.
const ciOf = (r) => (r.ci ??= { runs: null, workflows: null, workflowsAt: 0, open: new Set(), jobs: new Map(), error: null, at: 0, loading: 0, soon: 0, asked: false });

// Kept between starts: the workflow each repo's list is narrowed to, and up to when its failures were seen.
const prefs = () => shared("vscode.ci") ?? {};
const setPref = (name, r, value) => setShared("vscode.ci", { ...prefs(), [name]: { ...prefs()[name], [r.key]: value } });
const wanted = (r) => prefs().workflow?.[r.key] ?? null;
export const workflowsOf = (r) => ciOf(r).workflows ?? [];
export function setWorkflow(root, on, id) {
  const r = repoAt(root, on), ci = ciOf(r);
  setPref("workflow", r, id);
  Object.assign(ci, { runs: null, at: 0 });
  bump();
}

async function gh(r, args, timeout = 30000) {
  const fail = (kind, text) => Object.assign(new Error(text), { kind });
  let res;
  try { res = await exec("gh", args, { cwd: r.root, on: r.on, timeout }); }
  catch (e) {
    const text = String(e?.message ?? e);
    throw fail(/cannot (start|run) gh\b|program not found/i.test(text) ? "gh" : "other", text);
  }
  if (res.code === 0) return res.stdout;
  const text = clip(res.stderr || res.stdout || `exit ${res.code}`, 300);
  throw fail(res.code === 4 || /HTTP 401/.test(text) ? "login" : /git remotes/.test(text) ? "remote" : /HTTP 404/.test(text) ? "access" : "other", text);
}
// gh fills in {owner} and {repo} from the repository's remote.
const api = async (r, path, jq) => JSON.parse(await gh(r, ["api", `repos/{owner}/{repo}/actions/${path}`, "--jq", jq]));

async function load(r) {
  const ci = ciOf(r), only = wanted(r);
  ci.loading = Date.now(); ci.soon = 0;
  try {
    if (!ci.workflows?.length || Date.now() - ci.workflowsAt > 600000) { ci.workflows = await api(r, "workflows?per_page=100", JQ.workflows); ci.workflowsAt = Date.now(); }
    const one = ci.workflows.some((w) => w.id === only) ? `workflows/${only}/` : "";
    const runs = ci.workflows.length ? await api(r, `${one}runs?per_page=30`, JQ.runs) : [];
    ci.error = null;
    if (wanted(r) !== only) return;
    ci.runs = runs;
    await Promise.all(runs.filter((run) => ci.open.has(run.id) && stale(ci, run)).map((run) => loadJobs(r, run)));
  } catch (e) {
    ci.error = { kind: e?.kind ?? "other", text: String(e?.message ?? e) };
  } finally {
    // Another workflow was chosen meanwhile: once more, at once.
    ci.at = wanted(r) === only ? Date.now() : 0;
    ci.loading = 0; ci.asked = false;
    bump();
  }
}

const stale = (ci, run) => run.status !== "completed" || ci.jobs.get(run.id)?.of !== run.updated;
async function loadJobs(r, run) {
  const ci = ciOf(r);
  try { ci.jobs.set(run.id, { of: run.updated, list: await api(r, `runs/${run.id}/jobs?per_page=100`, JQ.jobs) }); }
  catch (e) { ci.jobs.set(run.id, { of: null, list: ci.jobs.get(run.id)?.list ?? null, error: String(e?.message ?? e) }); }
  bump();
}

// The activity bar is always there, so it keeps the runs fresh: often while one goes or the panel shows.
export function driveCi(cx, r) {
  if (!r) return;
  const ci = ciOf(r), now = Date.now(), side = sideState(), open = !side.hidden && side.view === "ci";
  // After a commit or a push GitHub needs a few seconds to start its runs.
  const head = r.status ? `${r.status.oid} ${r.status.ahead}` : ci.head;
  if (head !== ci.head) { if (ci.head !== undefined) ci.soon = now + 5000; ci.head = head; }
  const last = open && ci.runs?.filter((run) => run.status === "completed").map((run) => run.updated).sort().pop();
  if (last && last > (prefs().seen?.[r.key] ?? "")) setPref("seen", r, last);
  if (ci.loading && now - ci.loading < 60000) return;
  const every = ci.runs?.some(isGoing) ? (open ? 5000 : 15000) : open ? 15000 : ci.error || window()?.active === false ? 300000 : 60000;
  if (now - ci.at >= every || (ci.soon && now >= ci.soon)) cx.spawn(() => load(r));
}

// What the activity bar shows on the icon: runs that go (blue), else workflows whose last run failed (red).
export function ciBadge(r) {
  if (!r?.ci?.runs) return null;
  const { going, failed } = summary(r.ci.runs, prefs().seen?.[r.key]);
  return going ? { text: going, color: BLUE, tip: tr("in progress: {0}", going) } : failed ? { text: failed, color: "#c72e2e", tip: tr("failed: {0}", failed) } : null;
}

// ---------------------------------------------------------------- looks

const LOOK = {
  ok: ["circle-check", "#73c991", "#388a34", "succeeded"],
  failed: ["circle-x", "#f14c4c", "#cd3131", "failed"],
  running: ["spinner", "#cca700", "#bf8803", "in progress"],
  waiting: ["clock", "#cca700", "#bf8803", "waiting"],
  skipped: ["circle-minus", null, null, "skipped"],
  stopped: ["circle-slash", null, null, "canceled"],
};
function mark(t, x, size) {
  const [glyph, dark, light] = LOOK[stateOf(x)];
  const el = icon(glyph, size).text_color((isDark() ? dark : light) ?? t.dim);
  return glyph === "spinner" ? el.spin(900) : el;
}

function took(x) {
  const s = seconds(x);
  if (s === null || (!x.ended && x.status !== "in_progress") || stateOf(x) === "skipped") return "";
  const two = (n) => String(n).padStart(2, "0");
  return s < 60 ? tr("{0}s", s) : s < 3600 ? tr("{0}m {1}s", Math.floor(s / 60), two(s % 60)) : tr("{0}h {1}m", Math.floor(s / 3600), two(Math.floor(s / 60) % 60));
}
const runTime = (run) => took({ ...run, ended: run.status === "completed" ? run.updated : null });

// A log for the editor: its text, the line each step starts on and the line of the error.
export async function jobLog(tab, cx) {
  const r = repoAt(tab.root, tab.on);
  const [raw, job] = await Promise.all([gh(r, ["run", "view", "--job", String(tab.job), "--log"], 120000), api(r, `jobs/${tab.job}`, JQ.job)]);
  const log = await readLog(raw, job.steps, (step) => `━━ ${step.name} · ${tr(LOOK[stateOf(step)][3])}${took(step) ? ` · ${took(step)}` : ""}`, () => cx.sleep(1));
  // exec stops reading at 8 MB, in the middle of a line.
  return raw.endsWith("\n") ? log : { ...log, text: `${log.text}\n\n${tr("The log is too long to show whole. The rest is on GitHub.")}` };
}

const TROUBLE = {
  gh: "GitHub's command line tool, gh, isn't installed. Get it at cli.github.com and sign in with “gh auth login”.",
  login: "gh isn't signed in to GitHub. Run “gh auth login” in a terminal.",
  remote: "This repository has no remote on GitHub.",
  access: "GitHub doesn't find this repository, or your account has no access to its Actions.",
};

// ---------------------------------------------------------------- the panel

export class Ci {
  constructor(view, cx) {
    this.hover = null;
    this.folds = new Map(); // job id → unfolded by the person or not; else a failed or running one is
    attach(this, view, cx);
  }

  over(id) { return (h, cx) => { this.hover = h ? id : this.hover === id ? null : this.hover; cx.notify(); }; }

  toggleRun(run, cx) {
    const r = this.r, ci = ciOf(r);
    if (!ci.open.delete(run.id)) {
      ci.open.add(run.id);
      if (stale(ci, run)) cx.spawn(() => loadJobs(r, run));
    }
    cx.notify();
  }

  openLog(run, job, step, preview) {
    if (job.status !== "completed") { notify({ title: tr("The log opens when the job finishes"), body: tr("Until then GitHub shows it only on its site."), timeout: 5000 }); return; }
    openTab(this.ws.space, { id: `log:${this.r.on ?? ""}:${this.r.root}:${job.id}`, kind: "log", path: this.r.root, root: this.r.root, on: this.r.on, job: job.id, url: job.url,
      title: job.name, about: `${run.name} #${run.number}` }, { preview, reveal: { step: step?.number ?? null } });
  }

  link(t, id, url, size = 20) { return iconButton(t, id, "globe", tr("Open on GitHub"), (_e, cx) => cx.open_url(url), { size, iconSize: 14 }); }

  runRow(t, run, open) {
    const id = `run-${run.id}`, hover = this.hover === id, time = runTime(run);
    const about = [run.title, `${run.name} #${run.number} · ${run.event} · ${run.branch}`, `${tr(LOOK[stateOf(run)][3])}${time ? ` · ${time}` : ""}`, new Date(run.started).toLocaleString()].join("\n");
    return h_flex().id(id).h(RUN).flex_none().pl(4).pr(8).gap(6).items_center().cursor_pointer().tooltip(about)
      .hover((s) => s.bg(t.hover)).on_hover(this.over(id)).on_click((_e, cx) => this.toggleRun(run, cx))
      .child(icon(open ? "chevron-down" : "chevron-right", 14).text_color(t.muted))
      .child(mark(t, run, 16))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().min_w(0).truncate().text_size(13).child(run.title))
        .child(h_flex().min_w(0).gap(4).items_center().text_size(11.5).text_color(t.dim)
          .child(div().flex_none().max_w(110).truncate().text_color(t.muted).child(run.branch ?? ""))
          .child(div().flex_1().min_w(0).truncate().child(`${run.name} #${run.number}`))
          .child(div().flex_none().child(run.status === "completed" ? relativeTime(Date.parse(run.started) / 1000) : time))))
      .when(hover, (el) => el.child(this.link(t, `web-${run.id}`, run.url)));
  }

  // A job or a step: its mark, name and time.
  line(t, id, x, left, lead, action) {
    return h_flex().id(id).h(ROW).flex_none().pl(left).pr(8).gap(5).items_center().text_size(12.5).tooltip(`${x.name}\n${tr(LOOK[stateOf(x)][3])}`)
      .hover((s) => s.bg(t.hover)).on_hover(this.over(id)).when(Boolean(action), (el) => el.cursor_pointer().on_click(action))
      .children(lead ? [lead] : []).child(mark(t, x, 14))
      .child(div().flex_1().min_w(0).truncate().text_color(stateOf(x) === "skipped" ? t.dim : t.foreground).child(x.name));
  }

  jobRows(t, run) {
    const jobs = ciOf(this.r).jobs.get(run.id);
    const note = (text) => [div().pl(44).pr(12).py(3).text_size(12).text_color(t.dim).child(text)];
    if (!jobs?.list) return note(jobs?.error ?? tr("Loading…"));
    if (!jobs.list.length) return note(tr("No jobs yet"));
    return jobs.list.flatMap((job) => {
      const state = stateOf(job), id = `job-${job.id}`, steps = job.steps.length > 0;
      const open = steps && (this.folds.get(job.id) ?? (state === "failed" || state === "running"));
      const fold = steps ? icon(open ? "chevron-down" : "chevron-right", 14).text_color(t.muted) : div().w(14).flex_none();
      const time = (x) => div().flex_none().text_size(11.5).text_color(t.dim).child(took(x));
      const row = this.line(t, id, job, 24, fold, steps && ((_e, cx) => { this.folds.set(job.id, !open); cx.notify(); }))
        .when(this.shown === job.id, (el) => el.bg(t.selected))
        .when(this.hover === id && job.status === "completed" && steps, (el) => el.child(iconButton(t, `log-${job.id}`, "file", tr("Open Log"), () => this.openLog(run, job, null, true), { size: 20, iconSize: 14 })))
        .when(this.hover === id, (el) => el.child(this.link(t, `web-${job.id}`, job.url)))
        .child(time(job));
      return [row, ...(open ? job.steps : []).map((step) => this.line(t, `step-${job.id}-${step.number}`, step, 58, null, stateOf(step) !== "skipped" && ((e) => this.openLog(run, job, step, e.click_count < 2))).child(time(step)))];
    });
  }

  render(cx) {
    this.seen = bus.v;
    const ws = this.ws = workspace(cx), r = this.r = repoOf(ws), t = theme();
    const ci = r ? ciOf(r) : null, tab = ws?.space ? activeTab(ws.space) : null;
    this.shown = tab?.kind === "log" ? tab.job : null;
    const web = ci?.runs?.[0]?.url.replace(/\/runs\/.*$/, "");
    const root = v_flex().id("vsc-ci").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(viewTitle(t, "GITHUB ACTIONS", r ? [
        ...(web ? [this.link(t, "ci-web", web, 22)] : []),
        iconButton(t, "ci-refresh", "refresh", tr("Refresh"), () => { Object.assign(ci, { at: 0, workflowsAt: 0, asked: true }); bump(); }),
      ] : []))
      .child(div().h(2).flex_none().w_full().when(Boolean(ci && (ci.asked || (ci.loading && !ci.runs))), (el) => el.bg(BLUE).loop("opacity", { from: 0.25, to: 1, period: 900 })));
    const note = (text) => root.child(div().px(20).py(8).text_size(12.5).text_color(t.muted).child(text));
    if (!ws?.root) return note(tr("No open folder"));
    if (!r) return note(tr("This folder has no Git repository."));
    const trouble = ci.error ? tr(TROUBLE[ci.error.kind] ?? "Couldn't ask GitHub: {0}", ci.error.text) : null;
    if (!ci.runs?.length && (trouble || !ci.runs)) return note(trouble ?? tr("Loading…"));
    if (!ci.workflows.length) return note(tr("This repository has no workflows yet. They are files in .github/workflows, and their runs will show here."));

    const only = ci.workflows.find((w) => w.id === wanted(r));
    return root
      .child(h_flex().h(26).flex_none().px(12).items_center().text_size(12.5)
        .child(h_flex().id("ci-workflow").min_w(0).h(22).px(6).gap(5).items_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(tr("Which workflow's runs to show"))
          .on_click(() => pick({ root: r.root, on: r.on, space: ws.space }, { title: tr("Show runs of"), source: "workflows", action: "ci.workflow" }))
          .child(div().min_w(0).truncate().font_medium().child(only?.name ?? tr("All workflows")))
          .child(icon("chevron-down", 12).text_color(t.dim))))
      .when(Boolean(trouble), (el) => el.child(h_flex().mx(12).my(4).px(8).py(5).gap(6).items_center().rounded(3).bg(isDark() ? "#4b3b0a" : "#fff4ce").text_size(12)
        .child(icon("warning", 14).text_color("#cca700")).child(div().flex_1().min_w(0).child(trouble))))
      .child(v_flex().id("ci-list").flex_1().min_h(0).pt(4).overflow_y_scrollbar()
        .when(!ci.runs.length, (el) => el.child(div().px(20).py(6).text_size(12.5).text_color(t.dim).child(tr("No runs yet"))))
        .children(ci.runs.flatMap((run) => { const open = ci.open.has(run.id); return [this.runRow(t, run, open), ...(open ? this.jobRows(t, run) : [])]; })));
  }
}
