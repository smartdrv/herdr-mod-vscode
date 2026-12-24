// Paths as the panels keep them: always with "/" (Git prints them so too), whatever the
// machine. Windows paths ("C:\proj", "\\server\share") are kept as "C:/proj" and
// "//server/share" with an upper-case drive, compared without case, and turned back
// into "\" only where Windows itself reads them (Explorer, the clipboard, the Recycle Bin).
// No Herdr imports here, so these are plain functions.

export const isWinPath = (p) => typeof p === "string" && (/^[A-Za-z]:([\\/]|$)/.test(p) || /^(\\\\|\/\/)[^\\/]/.test(p));

export function normPath(p) {
  if (typeof p !== "string" || !p || !isWinPath(p)) return p;
  let s = p.replace(/\\/g, "/").replace(/^([a-z]):/, (_m, d) => d.toUpperCase() + ":");
  if (/^[A-Z]:$/.test(s)) s += "/";
  while (s.length > 3 && s.endsWith("/") && !/^\/\/[^/]+\/?$/.test(s)) s = s.slice(0, -1);
  return s;
}

// "C:/proj/a.txt" -> "C:\proj\a.txt"; other paths unchanged.
export const winPath = (p) => (isWinPath(p) ? p.replace(/\//g, "\\") : p);

export const isAbsPath = (p) => typeof p === "string" && (p.startsWith("/") || isWinPath(p));

const fold = (root, p) => (isWinPath(root) ? p.toLowerCase() : p);
export const samePath = (a, b) => a === b || (a != null && b != null && isWinPath(a) && isWinPath(b) && a.toLowerCase() === b.toLowerCase());
const withSlash = (root) => (root.endsWith("/") ? root : root + "/");
// abs is root itself or inside it.
export const under = (abs, root) => Boolean(abs && root) && (samePath(abs, root) || fold(root, abs).startsWith(fold(root, withSlash(root))));

export const baseName = (p) => (p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p || "";
export function dirName(p) {
  const i = (p ?? "").lastIndexOf("/");
  if (i < 0) return "";
  if (i === 0) return "/";
  const d = p.slice(0, i);
  return /^[A-Za-z]:$/.test(d) ? d + "/" : d;
}
export const joinPath = (root, rel) => (rel ? `${withSlash(root)}${rel}` : root);
export const relPath = (root, abs) => (samePath(abs, root) ? "" : under(abs, root) ? abs.slice(withSlash(root).length) : abs);

// ---------------------------------------------------------------- PowerShell

// A literal for a PowerShell script. PowerShell also takes curly single quotes for quotes,
// so those are doubled too. Scripts never hold a double quote: Windows paths cannot, and
// powershell.exe parses its command line's double quotes itself.
export const psQuote = (s) => "'" + String(s).replace(/['‘’‚‛]/g, "$&$&") + "'";
export const psList = (items) => "@(" + items.map(psQuote).join(",") + ")";

// An error a script printed. A redirected Windows PowerShell may print errors as CLIXML.
export function psError(text) {
  const s = String(text ?? "");
  if (!s.includes("#< CLIXML")) return s.trim();
  const out = [];
  for (const m of s.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)) out.push(m[1]);
  return out.join("")
    .replace(/_x000D_/g, "").replace(/_x000A_/g, "\n")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&")
    .trim();
}

// Splits paths into groups whose script stays well under Windows' 32,767-character command line.
export function psChunks(paths, budget = 12000) {
  const out = [];
  let cur = [], size = 0;
  for (const p of paths) {
    const n = psQuote(p).length + 1;
    if (cur.length && size + n > budget) { out.push(cur); cur = []; size = 0; }
    cur.push(p); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}
