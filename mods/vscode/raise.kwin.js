// Runs in KWin, not in Herdr: toast.js loads it when a desktop notification is clicked.
for (const w of workspace.windowList()) {
  if (String(w.resourceClass) === "herdr-app") { w.minimized = false; workspace.activeWindow = w; }
}
