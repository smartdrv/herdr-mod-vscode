#!/bin/sh
# Installs the VSCode layout for Herdr: layouts/vscode.json and mods/vscode.
# Anything it replaces is kept in ~/.local/share/herdr-vscode-backups/<time>/.
set -eu

HERDR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
SRC="$(cd "$(dirname "$0")" && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$HOME/.local/share/herdr-vscode-backups/$STAMP"

# In WSL, Herdr's settings stay on the Windows side: install.cmd puts the mod there.
if [ -z "${HERDR_APP_HOME:-}" ] && { [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; }; then
  echo "This is WSL: Herdr keeps its settings on the Windows side." >&2
  echo "Run install.cmd from Windows Explorer, or give the path yourself:" >&2
  echo "  HERDR_APP_HOME=/mnt/c/Users/<name>/.config/herdr-app ./install.sh" >&2
  exit 1
fi

if [ ! -d "$HERDR" ]; then
  echo "Herdr not found: $HERDR (start Herdr at least once, or set HERDR_APP_HOME)" >&2
  exit 1
fi
mkdir -p "$HERDR/mods" "$HERDR/layouts"

# Keep what is replaced.
if [ -e "$HERDR/mods/vscode" ] || [ -e "$HERDR/layouts/vscode.json" ]; then
  mkdir -p "$BACKUP"
  if [ -e "$HERDR/mods/vscode" ]; then mv "$HERDR/mods/vscode" "$BACKUP/mod-vscode"; fi
  if [ -e "$HERDR/layouts/vscode.json" ]; then cp "$HERDR/layouts/vscode.json" "$BACKUP/vscode.json"; fi
  echo "The previous version is saved in $BACKUP"
fi

# The mod folder appears whole (mod.json included), so Herdr never sees half of it.
TMP="$HERDR/.vscode-install-$$"
rm -rf "$TMP"
cp -R "$SRC/mods/vscode" "$TMP"
mv "$TMP" "$HERDR/mods/vscode"

cp "$SRC/layouts/vscode.json" "$HERDR/layouts/vscode.json"

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$HERDR/mods/vscode" || true
  echo
  echo "Done. Switch to the layout with Ctrl+Shift+L or:"
  echo "  herdr-app do layout.switch --name vscode"
else
  echo "Done. In Herdr, choose the VSCode layout: Ctrl+Shift+L or Settings > Look."
fi
