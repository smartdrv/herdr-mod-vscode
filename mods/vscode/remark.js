// What a remark to an agent is about: lines of a file, or rows of a diff. No Herdr imports here,
// so these are plain functions.

// The lines a selection covers, from 1. One that ends at the start of a line leaves that line out.
export function fileLines(text, start, end) {
  if (start > end) [start, end] = [end, start];
  const lineAt = (at) => {
    let n = 1;
    for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) n++;
    return n;
  };
  const from = lineAt(start);
  return { from, to: end > start && text[end - 1] === "\n" ? lineAt(end - 1) : lineAt(end) };
}

// The lines that picked diff rows stand for: the new file's, or the old file's when every row was
// removed. In a diff of several files a pick stays in its first one. Null: no lines there.
export function diffLines(rows, a, b) {
  const first = Math.min(a, b), last = Math.max(a, b);
  let file = null;
  for (let i = first; i >= 0 && !file; i--) if (rows[i].kind === "file") file = rows[i].text;
  const next = [], old = [];
  for (let i = first; i <= last && !(i > first && rows[i].kind === "file"); i++) {
    if (rows[i].next !== undefined) next.push(rows[i].next);
    else if (rows[i].old !== undefined) old.push(rows[i].old);
  }
  const lines = next.length ? next : old;
  return lines.length ? { file, from: lines[0], to: lines[lines.length - 1], removed: !next.length } : null;
}

export const lineSpan = ({ from, to }) => (from === to ? `${from}` : `${from}-${to}`);

// "`src/main.go:6-8` (commit 1a2b3c4) — the remark". `removed` is the note for lines that are gone.
export function remarkText({ path, at, version, text, removed }) {
  const notes = [version, at.removed ? removed : null].filter(Boolean);
  return `\`${path}:${lineSpan(at)}\`${notes.length ? ` (${notes.join("; ")})` : ""} — ${text}`;
}
