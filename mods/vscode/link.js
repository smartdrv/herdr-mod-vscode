// Ctrl+click on a path in a terminal: the file opens in the editor, at the line the path names.
import { exec, layout } from "herdr";
import { dirName, either, findNode, normPath, openFile, powershell, psQuote, winPath } from "./common.js";

// What the editor can't show goes to the system, as before.
const FOREIGN = /\.(pdf|docx?|xlsx?|pptx?|od[tsp]|zip|gz|tgz|bz2|xz|zst|7z|rar|tar|jar|mp[34]|m4a|wav|ogg|flac|webm|mkv|avi|mov|db|sqlite3?|exe|dll|so|bin|woff2?|ttf|otf)$/i;

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || !link.path || source.machine || !source.space || FOREIGN.test(link.path) || !findNode(layout(), "editor")) return "pass";
  const path = normPath(link.path);
  const file = await either(null,
    () => exec("test", ["-f", path]),
    () => powershell(`if (-not [IO.File]::Exists(${psQuote(winPath(path))})) { exit 1 }`)).catch(() => null);
  if (file?.code !== 0) return "pass";
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: dirName(path) }).catch(() => null);
  const root = top?.code === 0 ? normPath(top.stdout.trim()) : dirName(path);
  openFile({ space: source.space, root, on: null }, path, { preview: true, reveal: link.line ? { line: link.line, col: link.column ?? 1 } : null });
  return "handled";
}
