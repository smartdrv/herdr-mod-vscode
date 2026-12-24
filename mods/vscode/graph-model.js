// The commit graph's data, free of Herdr's API: lanes and their colors, refs, a commit's files.
// VSCode's colors: the current branch, its upstream and its base have their own, other lines take turns.
export const REF_COLORS = { current: "#59a4f9", upstream: "#b180d7", base: "#ea5c00" };
export const LANE_COLORS = ["#ffb000", "#dc267f", "#994f00", "#40b0a6", "#b66dff"];

// Columns for a topo-ordered log: each row knows which lines pass, join, start and end, and
// each line's color above (beforeColors) and below (afterColors) the commit.
// refColor: commit hash → the color its ref gives the line from there down.
export function lanes(commits, refColor = new Map()) {
  const lanes = [], colors = [];
  let turn = 0;
  const fresh = (hash) => refColor.get(hash) ?? LANE_COLORS[turn++ % LANE_COLORS.length];
  const free = () => { let i = lanes.indexOf(null); if (i < 0) { i = lanes.length; lanes.push(null); } return i; };
  for (const c of commits) {
    let col = lanes.indexOf(c.hash);
    const had = col >= 0;
    if (!had) col = free();
    const before = lanes.slice(), beforeColors = colors.slice();
    const color = had ? refColor.get(c.hash) ?? colors[col] : fresh(c.hash);
    const joins = [];
    lanes.forEach((h, i) => { if (h === c.hash && i !== col) joins.push(i); });
    for (const j of joins) lanes[j] = null;
    const [first, ...rest] = c.links ?? c.parents;
    lanes[col] = first ?? null;
    colors[col] = color;
    const forks = [];
    for (const p of rest) {
      let i = lanes.indexOf(p);
      if (i < 0) { i = free(); lanes[i] = p; colors[i] = fresh(p); }
      forks.push(i);
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    colors.length = Math.min(colors.length, lanes.length);
    const after = lanes.slice(), afterColors = colors.slice();
    Object.assign(c, { col, had, color, joins, forks, before, beforeColors, after, afterColors, width: Math.max(before.length, after.length, col + 1) });
  }
  return commits;
}

// VSCode's two extra rows, for a branch that differs from its upstream: Outgoing Changes above the
// current commit, Incoming Changes between the incoming commits and the point where the two parted.
// links: what a row's line goes to when that is not simply its parents.
export function withChanges(commits, { head, upstream, base, incoming, outgoing }) {
  if (!base) return commits;
  const row = (kind, tip, count) => ({ hash: kind, kind, tip, base, count, filesKey: `${base}..${tip}`, parents: [kind === "incoming" ? base : tip], refs: [] });
  const out = [];
  for (const c of commits) {
    if (c.hash === base && incoming.size) out.push(row("incoming", upstream, incoming.size));
    if (c.hash === head && outgoing.size) out.push(row("outgoing", head, outgoing.size));
    out.push(c);
  }
  if (out.some((c) => c.kind === "incoming")) {
    for (const c of out) if (incoming.has(c.hash) && c.parents.includes(base)) c.links = c.parents.map((p) => (p === base ? "incoming" : p));
  }
  return out;
}

export const shortRef = (full) => full.replace(/^refs\/(heads|remotes|tags)\//, "");

// %D with --decorate=full: refs/heads/…, refs/remotes/…, tag: refs/tags/…, HEAD -> refs/heads/….
export function parseRefs(d) {
  return (d ?? "").split(", ").filter(Boolean).flatMap((r) => {
    const head = r.startsWith("HEAD -> ");
    const full = head ? r.slice(8) : r.replace(/^tag: /, "");
    if (full === "HEAD" || /^refs\/remotes\/[^/]+\/HEAD$/.test(full)) return [];
    const kind = full.startsWith("refs/tags/") ? "tag" : full.startsWith("refs/remotes/") ? "remote" : head ? "head" : "local";
    return [{ full, name: shortRef(full), kind }];
  });
}

// git diff --name-status -z: status, path, and for renames and copies the new path.
export function parseNameStatus(out) {
  const f = out.split("\0"), files = [];
  for (let i = 0; i + 1 < f.length;) {
    const letter = f[i][0];
    if (letter === "R" || letter === "C") { files.push({ letter: letter === "C" ? "A" : "R", orig: f[i + 1], path: f[i + 2] }); i += 3; }
    else { files.push({ letter, path: f[i + 1] }); i += 2; }
  }
  return files;
}

// The files as a tree, flattened to rows: folders first, a chain of single folders as one row.
export function treeRows(files, closed = () => false) {
  const node = () => ({ dirs: new Map(), files: [] });
  const root = node();
  for (const file of files) {
    let n = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      if (!n.dirs.has(part)) n.dirs.set(part, node());
      n = n.dirs.get(part);
    }
    n.files.push(file);
  }
  const rows = [];
  const walk = (n, prefix, depth) => {
    for (const [name, child] of [...n.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      let label = name, at = child;
      while (!at.files.length && at.dirs.size === 1) { const [[part, only]] = at.dirs; label += "/" + part; at = only; }
      const dir = prefix + label;
      rows.push({ dir, label, depth, closed: closed(dir) });
      if (!closed(dir)) walk(at, dir + "/", depth + 1);
    }
    for (const file of n.files) rows.push({ file, depth });
  };
  walk(root, "", 0);
  return rows;
}
