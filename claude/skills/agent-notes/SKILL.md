---
name: agent-notes
description: >-
  Agent diary in the Herdr notes vault (~/herdr-notes/agents/<day>/). Each agent has its own
  daily note; with "diary" it writes a summary of what it did that day and links it to the notes
  of other agents that are related (Obsidian [[...]] links); with no arguments, or with a topic,
  it reads its own notes and the other agents' notes to pick up context.
  It runs on its own at 18:30 in every agent that was active that day. Also use it when the user
  says "check your notes", "look at the other agents' notes", "document today's work",
  "write down the progress", "what did the other agents do", "connect the notes" or
  "use the agent-notes skill in diary mode" (this is how the timer asks Codex agents).
argument-hint: "[diary [YYYY-MM-DD] | <topic to search>]"
---

# Agent notes

The vault is `~/herdr-notes` (Obsidian). Each agent session (Claude Code or Codex) has **one note per day**:
`agents/<YYYY-MM-DD>/<YYYY-MM-DD> <repo> <session8>.md`. Herdr's Notes panel opens that note
when the user focuses the agent, so it is what they read to find out what you did.

Everything comes from `herdr-agent-work` (on the PATH), which identifies your session by itself:

| Command | What it gives |
|---|---|
| `herdr-agent-work note --create` | path of your note for today (creates it from the template if missing) |
| `herdr-agent-work summary` | JSON with your worktrees (repo, branch, path), PRs (URL, repo, number), title and note |
| `herdr-agent-work files` | JSON with the files you changed, by repo and branch |
| `herdr-agent-work notes [--date YYYY-MM-DD]` | notes of every agent for that day |

## `diary [YYYY-MM-DD]` mode (started by the 18:30 timer, or by the user)

Without a date it is today. With a date (the timer adds it when it catches up a day on which the
laptop was asleep at 18:30) the note is the one for **that day**, and "Done today" holds only what
you did that day: in the steps below add `--date YYYY-MM-DD` to `note` and `notes`, and use the
timestamps of your conversation to tell that day apart from the following ones.

1. `herdr-agent-work note --create` and `herdr-agent-work summary`. Read your note: it may hold
   text from the user or from an earlier run today. **Update it; do not duplicate or delete**
   what the user wrote.
2. Fill `## Done today` with short, factual bullets, only about the note's day (look at your
   conversation; earlier days are already in other notes):
   - what was done and why, with the ticket (`ENG-xxxx`) if there is one;
   - repo and branch of each change; PRs with their URL; worktrees created (path);
   - measured results (rows, partitions, tests) instead of "it works".
3. `## Pending`: what was left unfinished or blocked, and what is needed to continue. Empty if nothing.
4. Connections: run `herdr-agent-work notes` and read the notes of **the other** agents for the day
   (and, if your work carries on from earlier days, your previous note:
   `ls ~/herdr-notes/agents/*/*<session8>.md`).
   Two notes are related if they share a ticket, repo/branch, client or site, or if one depends on
   the other (a PR the other needs, data the other fixed). For each real relation:
   - in your `## Related`: `- [[<file name without .md>]]: <why, one line>`;
   - in the other agent's note, **only** in its `## Related` section, the link back to yours with
     the reason. Do not touch anything else in their note.
   If there is no clear relation, do not link: a forced link clutters the Obsidian graph.
5. Reply in one line with the note's path and how many links you added. Nothing more: the user
   is not watching and there is no need to start a conversation.

## Lookup mode (no arguments, or a topic)

1. Your notes: `ls ~/herdr-notes/agents/*/*<session8>.md` (that 8-character id appears in the path
   that `note` prints). Read them from the most recent backwards.
2. The other agents' notes: `herdr-agent-work notes` for today and the last few working days
   (`--date`); with a topic, run `grep -ril "<topic>" ~/herdr-notes/agents` first.
3. Summarise for the user what matters for the current task: what is done, by whom (note with a
   link) and what is still pending. Then carry on with the task.
   In PowerShell (Windows) use `Get-ChildItem` and `Select-String -Path ... -Pattern` instead of `ls` and `grep -ril`.

## Rules

- Write in English, and only inside `~/herdr-notes/agents/`. No secrets, tokens or passwords in
  the notes (if one appeared in the conversation, do not copy it).
- Absolute dates (`2026-12-14`), never "yesterday" or "today" inside the note.
- Keep the template's front matter and headings: Notes and Obsidian depend on them.
