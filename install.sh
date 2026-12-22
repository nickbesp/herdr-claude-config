#!/bin/sh
# Installs this Herdr app + Claude Code setup into the current user's home.
# Every file it would overwrite is first copied to <file>.bak-<timestamp>.
# Usage: ./install.sh [--dry-run]
set -eu

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) echo "On Windows use install.ps1 (PowerShell)"; exit 1;;
esac

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
SRC=$(cd "$(dirname "$0")" && pwd)
STAMP=$(date +%Y%m%d-%H%M%S)

put() { # put <source> <target> [mode]
  if [ "$DRY" -eq 1 ]; then echo "would install $2"; return; fi
  mkdir -p "$(dirname "$2")"
  if [ -e "$2" ] && ! cmp -s "$1" "$2"; then cp -p "$2" "$2.bak-$STAMP"; echo "backup  $2.bak-$STAMP"; fi
  cp "$1" "$2"
  [ -n "${3:-}" ] && chmod "$3" "$2"
  echo "install $2"
}

# Herdr app: mods, layout, keys, programs, icons
(cd "$SRC/herdr/config" && find . -type f ! -name 'keys*.json' ! -name '*.windows.json') | while read -r f; do
  put "$SRC/herdr/config/$f" "$HOME/.config/herdr-app/${f#./}"
done
# Key bindings: cmd-based on macOS (keys.macos.json), ctrl/alt-based on Linux (keys.json)
if [ "$(uname)" = Darwin ]; then KEYS=keys.macos.json; else KEYS=keys.json; fi
put "$SRC/herdr/config/$KEYS" "$HOME/.config/herdr-app/keys.json"

# Helper scripts (per-agent work, daily notes, + menu programs)
for f in "$SRC"/herdr/bin/*; do put "$f" "$HOME/.local/bin/$(basename "$f")" 755; done

# Notes vault (Obsidian): ~/herdr-notes, agent notes under agents/<day>/
VAULT="$HOME/herdr-notes"
if [ "$DRY" -eq 1 ]; then echo "would create vault $VAULT"
elif [ ! -d "$VAULT/agents" ] || [ ! -d "$VAULT/.obsidian" ]; then
  mkdir -p "$VAULT/agents" "$VAULT/.obsidian"
  [ -e "$VAULT/.obsidian/app.json" ] || printf '{\n  "newFileLocation": "root",\n  "alwaysUpdateLinks": true\n}\n' > "$VAULT/.obsidian/app.json"
  echo "vault   $VAULT"
fi

# Daily agent notes timer: launchd agent on macOS, systemd user units on Linux
if [ "$(uname)" = Darwin ]; then
  PLIST="$HOME/Library/LaunchAgents/com.herdr.agent-diary.plist"
  TMP=$(mktemp)
  sed "s|__HOME__|$HOME|g" "$SRC/herdr/launchd/com.herdr.agent-diary.plist" > "$TMP"
  put "$TMP" "$PLIST" 644
  rm -f "$TMP"
  if [ "$DRY" -eq 0 ]; then
    mkdir -p "$HOME/Library/Logs"
    launchctl bootout "gui/$(id -u)/com.herdr.agent-diary" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST" && echo "launchd com.herdr.agent-diary loaded"
  fi
elif command -v systemctl >/dev/null 2>&1; then
  for f in "$SRC"/herdr/systemd/*; do put "$f" "$HOME/.config/systemd/user/$(basename "$f")"; done
  [ "$DRY" -eq 1 ] || { systemctl --user daemon-reload && systemctl --user enable --now herdr-agent-diary.timer herdr-claude-status.service; }
fi

# Claude Code: hooks, statusline, skill, RTK notes
for f in "$SRC"/claude/hooks/*; do put "$f" "$HOME/.claude/hooks/$(basename "$f")" 755; done
put "$SRC/claude/statusline/statusline.js" "$HOME/.claude/statusline/statusline.js"
put "$SRC/claude/skills/agent-notes/SKILL.md" "$HOME/.claude/skills/agent-notes/SKILL.md"
put "$SRC/claude/RTK.md" "$HOME/.claude/RTK.md"

# Codex: footer provider (MCP), Herdr terminal hook, agent-notes skill, config keys
if command -v codex >/dev/null 2>&1; then
  put "$SRC/codex/statusline/herdr-statusline.py" "$HOME/.codex/statusline/herdr-statusline.py" 755
  put "$SRC/codex/hooks/herdr-codex-session.py" "$HOME/.codex/hooks/herdr-codex-session.py" 755
  put "$SRC/claude/skills/agent-notes/SKILL.md" "$HOME/.codex/skills/agent-notes/SKILL.md"
  if [ ! -e "$HOME/.codex/hooks.json" ]; then put "$SRC/codex/hooks.json" "$HOME/.codex/hooks.json"
  elif ! grep -q herdr-codex-session "$HOME/.codex/hooks.json"; then
    echo "note    add the SessionStart hook of codex/hooks.json to ~/.codex/hooks.json by hand"
  fi
  if [ "$DRY" -eq 1 ]; then echo "would register the herdr-statusline MCP server and merge codex/config.example.toml"
  else
    codex mcp get herdr-statusline >/dev/null 2>&1 ||
      { codex mcp add herdr-statusline -- python3 -u "$HOME/.codex/statusline/herdr-statusline.py" >/dev/null && echo "codex   MCP server herdr-statusline added"; }
    CODEX_CFG="$HOME/.codex/config.toml"
    touch "$CODEX_CFG"; cp -p "$CODEX_CFG" "$CODEX_CFG.bak-$STAMP"
    added=$(python3 -I "$SRC/codex/bin/merge-config.py" "$CODEX_CFG" "$SRC/codex/config.example.toml" "$HOME")
    if [ -n "$added" ]; then echo "codex   $CODEX_CFG: $added"; else rm -f "$CODEX_CFG.bak-$STAMP"; fi
  fi
fi

# Global rules shared by Claude Code and Codex: one private file (not in this repo),
# ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md are symlinks to it.
RULES="$HOME/.agents/AGENTS.md"
if [ "$DRY" -eq 0 ] && [ ! -e "$RULES" ]; then
  mkdir -p "$(dirname "$RULES")"
  printf '# Reglas globales (Claude Code y Codex)\n\nFuente única de instrucciones globales: ~/.claude/CLAUDE.md y ~/.codex/AGENTS.md enlazan aquí.\n' > "$RULES"
fi
for link in "$HOME/.claude/CLAUDE.md" "$HOME/.codex/AGENTS.md"; do
  [ "$(readlink "$link" 2>/dev/null)" = "$RULES" ] && continue
  if [ "$DRY" -eq 1 ]; then echo "would link $link -> $RULES"; continue; fi
  mkdir -p "$(dirname "$link")"
  if [ -e "$link" ] || [ -L "$link" ]; then  # keep what was there: appended to the shared file, then backed up
    [ -f "$link" ] && { printf '\n\n<!-- from %s -->\n' "$link"; cat "$link"; } >> "$RULES"
    mv "$link" "$link.bak-$STAMP"; echo "backup  $link.bak-$STAMP"
  fi
  ln -s "$RULES" "$link"; echo "link    $link -> $RULES"
done

echo
echo "Codex: trust the Herdr SessionStart hook once with /hooks in a Codex session."
echo "Not merged automatically: copy the hooks and statusLine of claude/settings.example.json"
echo "into ~/.claude/settings.json (your own settings stay as they are)."
