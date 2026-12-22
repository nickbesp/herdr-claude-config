# Herdr app + Claude Code setup

My setup for running several Claude Code agents side by side in the
Herdr app: per-agent worktrees, GitHub PRs, diffs and daily notes. Works on macOS, Linux and Windows.

## What it does

- **Per-agent counters in the Claude statusline.** `⑂N` is the worktrees that
  agent created and `PR N` the pull requests it opened. Both come from the
  agent's own transcript (subagents included), not from the repository.
  Ctrl-click them to open the details in Herdr.
- **Herdr panels that follow the focused agent:**
  - **Changes** (`agent-changes`): diffs of everything that agent changed, in
    every repo and worktree it touched. With no agent focused it behaves like
    Herdr's own Changes panel.
  - **PR** (mod `mr`): the agent's GitHub PRs in any repo, with checks, reviews,
    unresolved threads and merge status (through `gh`). Without an agent focused,
    the PR of the focused folder's branch. GitLab MRs are still detected and
    listed, and open in the browser.
  - **Notes** (`notes`): the agent's daily note in an Obsidian vault
    (`~/herdr-notas/agentes/<day>/`).
- **Daily notes.** At 18:30 a timer (launchd on macOS, systemd on Linux, Task Scheduler on Windows) asks
  each idle agent that worked that day to run `/notas-agentes diario`: it writes what it did and
  links related notes of the other agents. If the laptop was asleep, it
  catches up the missed day.
- **Agent status from Claude's own state (Linux).** The `herdr-claude-status`
  service reads `~/.claude/sessions/<pid>.json` and the job state of the
  conversation each Herdr terminal shows (attached `claude --bg` jobs too) and
  sets working / needs you / done / idle once a second. Event hooks miss
  interrupts and usage limits, and report permission prompts late. While the
  service runs, the `herdr-status.sh` hook stays quiet; on macOS the hook does
  the reporting.
- **Mascot layout** (`layouts/mascots.json`): agents sidebar with mascots, tabs
  and a Files panel with editing; the right panel sits flush against the work
  area, like the left sidebar.

- **Codex too.** Herdr shows Codex agents natively. `herdr-agent-work` also reads
  Codex threads (`~/.codex/sessions` rollouts: commands, `apply_patch` edits), so
  Codex agents get the same per-agent worktrees, PRs, changes and daily notes:
  - footer: `codex/statusline/herdr-statusline.py`, a Codex statusline provider
    (stdio MCP server `herdr-statusline`) drawing the Claude statusline's fields,
    with `⑂N` and `PR N`;
  - `codex/hooks/herdr-codex-session.py` (SessionStart hook) records which thread
    runs in which Herdr terminal; trust it once with `/hooks` in Codex. Without
    it, the thread is guessed from the terminal's folder and process start;
  - the `notas-agentes` skill is installed for Codex too, the 18:30 timer asks
    Codex agents with "Usa la skill notas-agentes en modo diario", and
    `sandbox_workspace_write.writable_roots` lets them write in the vault;
  - `codex/config.example.toml` is merged key by key into `~/.codex/config.toml`.
- **Shared global rules.** `~/.agents/AGENTS.md` (private, not in this repo) is
  the one file of global instructions: `~/.claude/CLAUDE.md` and
  `~/.codex/AGENTS.md` are symlinks to it, so Claude Code and Codex agents both
  read it. A file already at either path is appended to it and backed up.

## Requirements

- Herdr app and its `hc` CLI
- Claude Code, Python 3 (on Windows with the `py` launcher), Node.js, git
- `gh` (GitHub CLI, logged in with `gh auth login`) for the PR panel; `jq` for the status hook (not needed on Windows)
- Obsidian (optional) to browse the vault `~/herdr-notas`, which the installer creates

## Install

```sh
git clone https://github.com/Sebastian-hass/herdr-claude-config.git
cd herdr-claude-config
./install.sh --dry-run   # see what would change
./install.sh             # every overwritten file is backed up as *.bak-<time>
```

Then merge `claude/settings.example.json` into `~/.claude/settings.json`
(the `hooks` and `statusLine` keys), and pick the `mascots` layout in Herdr.

### Windows

In PowerShell (5.1 or newer):

```powershell
git clone https://github.com/Sebastian-hass/herdr-claude-config.git
cd herdr-claude-config
powershell -ExecutionPolicy Bypass -File install.ps1 -DryRun   # see what would change
powershell -ExecutionPolicy Bypass -File install.ps1           # backups as *.bak-<time>
```

It also merges `claude/settings.windows.example.json` into `~/.claude/settings.json`
(hooks appended, nothing of yours removed; `statusLine` is replaced, the old one is backed up).
Add `-LinkRules` to link `~\.claude\CLAUDE.md` to `~\.agents\AGENTS.md` (needs Developer Mode).

What differs from macOS and Linux:

- Herdr reports agent status natively, so there is no `herdr-status.sh` hook and no
  `herdr-claude-status` service.
- The daily notes run from Task Scheduler (`\Herdr\AgentDiary`, same slots as the timers)
  instead of launchd or systemd.
- Every helper in `~/.local/bin` gets a `<name>.cmd` shim that runs it with `py -3`;
  `~/.local/bin` must be on your user `PATH` (the installer warns if it is not).
- Herdr's `settings.json` is never overwritten: only keys missing from yours are added, so
  your zoom and appearance stay.
- Codex steps run only if `codex` is on `PATH`; they are untested on Windows.

## Layout

| Path | Installs to |
|---|---|
| `herdr/config/` | `~/.config/herdr-app/` (mods, layout, keys, programs, icons; `keys.macos.json` becomes `keys.json` on macOS; on Windows `programs.windows.json` becomes `programs.json` and `settings.json` is only merged) |
| `herdr/bin/` | `~/.local/bin/` (`herdr-agent-work`, `herdr-agent-diary`, …) |
| `herdr/launchd/` | `~/Library/LaunchAgents/` (macOS; log in `~/Library/Logs/herdr-agent-diary.log`) |
| `herdr/systemd/` | `~/.config/systemd/user/` (Linux) |
| `install.ps1` | Windows installer; registers the `\Herdr\AgentDiary` task instead of launchd/systemd |
| `claude/bin/merge-settings.py` | used by `install.ps1` to merge JSON settings (stays in the repo) |
| `claude/` | `~/.claude/` (hooks, statusline, `notas-agentes` skill; on Windows `settings.windows.example.json` is merged and `herdr-status.sh` is skipped) |
| `codex/` | `~/.codex/` (statusline provider, SessionStart hook, config keys; the skill goes to `~/.codex/skills/`) |

## How the per-agent tracking works

`herdr-agent-work` reads the transcript of a Claude session in
`~/.claude/projects/*/<session>.jsonl` and its `subagents/`, incrementally, and
records:

- worktrees created by `git worktree add` (with simple `$VAR` and `cd` tracking)
  or `EnterWorktree`;
- PRs created by `gh pr create` or `gh api -X POST …/pulls` (and GitLab MRs by
  `glab mr create`, `create-mr.sh`, `glab api -X POST …/merge_requests` or
  `git push -o merge_request.create`);
- files edited with the Edit/Write tools.

A Herdr terminal is mapped to the conversation it shows through
`~/.claude/sessions/<pid>.json` and the terminal title, so attached
`claude --bg` jobs resolve too.

## License

Apache License 2.0 (`LICENSE`). Several mods are derived from the Herdr app's
own mods; see `NOTICE`.
