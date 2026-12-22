// The Files panel, with editing: files open as tabs, edit them, save with ctrl+s.
// Unsaved edits survive switching tabs, panes and spaces; a file changed on disk reloads by itself,
// or asks when you changed it too. Files on another machine, and truncated ones, stay read-only.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window } from "herdr";

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000, LIMIT = 400000, RESULTS = 200, TABS = 8;
const base = (p) => p.split("/").pop();
const stop = (_e, cx) => cx.stop_propagation();

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

// Every file under the folder, for the search: git's list (tracked and untracked, minus ignored), else find.
async function everyFile(root, on) {
  const git = await exec("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, on }).catch(() => null);
  if (git?.code === 0) return git.stdout.split("\0").filter(Boolean).slice(0, 50000);
  if (!on && window()?.platform === "windows" && !settings()?.wsl) {
    // No sh on Windows: walk the folder with PowerShell (same limits as the find below), "/" separators.
    const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & { param($root) $skip = @('.git','node_modules','.venv','__pycache__'); $base = (Resolve-Path -LiteralPath $root).Path.TrimEnd('\\'); Get-ChildItem -LiteralPath $root -Recurse -File -Force -Depth 8 -ErrorAction SilentlyContinue | Where-Object { $rel = $_.FullName.Substring($base.Length + 1); -not (@($rel -split '[\\/]') | Select-Object -SkipLast 1 | Where-Object { $skip -contains $_ }) } | Select-Object -First 20000 | ForEach-Object { $_.FullName.Substring($base.Length + 1).Replace('\\', '/') } } '" + String(root).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&") + "'";
    const w = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 60000 });
    return w.stdout.split(/\r?\n/).filter(Boolean);
  }
  const r = await exec("sh", ["-c", 'find . -maxdepth 8 \\( -name .git -o -name node_modules -o -name .venv -o -name __pycache__ \\) -prune -o -type f -print | head -20000'], { cwd: root, on });
  return r.stdout.split("\n").filter(Boolean).map(p => p.replace(/^\.\//, ""));
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.tabs = []; this.active = null; this.list = null; this.query = ""; this.confirm = null;
    this.search = InputState.new({ placeholder: "Search files" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value().trim(); if (this.query && !this.list) this.loadList(cx); cx.notify(); });
    this.search.on("submit", (_e, cx) => { const first = this.matches()[0]; if (first) this.open(first, cx); });
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await watchFolder(root); if (this.current(context)) this.refresh(cx); } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      // Each folder keeps its own open tabs, unsaved edits included.
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, tabs: this.tabs, active: this.active });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.watched = null; this.error = null; this.limited = false;
      this.tabs = saved?.tabs ?? []; this.active = saved?.active ?? null; this.list = null; this.confirm = null;
      this.loading = false;
    }
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.error = null; this.watch(cwd, cx);
        await this.sync(context);
        if (this.query) this.list = await everyFile(cwd, on).catch(() => this.list);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  // Open files changed on disk: untouched ones reload, edited ones ask.
  async sync(context) {
    for (const tab of this.tabs) {
      if (!tab.code || tab.readonly) continue;
      const disk = await readTextFile(`${context.cwd}/${tab.path}`, { on: context.on }).catch(() => undefined);
      if (!this.current(context) || disk === undefined) return;
      tab.gone = disk === null;
      if (disk === null || disk === tab.disk) continue;
      if (!tab.dirty) { tab.disk = disk; tab.code.set_value(disk); }
      else if (tab.code.value() !== disk) tab.conflict = disk;
      else { tab.disk = disk; tab.dirty = false; }
    }
  }

  loadList(cx) {
    const context = this.context;
    cx.spawn(async cx => {
      const list = await everyFile(context.cwd, context.on).catch(() => []);
      if (this.current(context)) { this.list = list; cx.notify(); }
    });
  }

  matches() {
    if (!this.query || !this.list) return [];
    const q = this.query.toLowerCase();
    return this.list.filter(p => p.toLowerCase().includes(q))
      .sort((a, b) => Number(!base(b).toLowerCase().includes(q)) - Number(!base(a).toLowerCase().includes(q)) || a.length - b.length)
      .slice(0, RESULTS);
  }

  tab() {
    return this.tabs.find(t => t.path === this.active);
  }

  open(path, cx) {
    this.active = path;
    if (this.tabs.some(t => t.path === path)) { cx.notify(); return; }
    const tab = { path, code: null, disk: null, error: null, readonly: Boolean(this.on), dirty: false, conflict: null, gone: false };
    this.tabs.push(tab);
    const old = this.tabs.length > TABS && this.tabs.find(t => !t.dirty && t.path !== path);
    if (old) this.drop(old);
    const context = this.context;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${context.cwd}/${path}`, { on: context.on });
        if (text === null) tab.error = "This file is no longer available";
        else if (text.includes("\0")) tab.error = "Binary file · no text preview";
        else {
          const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
          tab.truncated = text.length > LIMIT;
          tab.readonly = tab.readonly || tab.truncated;
          tab.disk = text;
          tab.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: tab.readonly,
            value: tab.truncated ? text.slice(0, LIMIT) + "\n… (file truncated)" : text,
            font_family: settings().font_family, font_size: 12,
            syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
          tab.code.on("change", (_e, cx) => {
            const dirty = tab.code.value() !== tab.disk;
            if (dirty !== tab.dirty) { tab.dirty = dirty; cx.notify(); }
          });
        }
      } catch { tab.error = "Cannot open this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
    cx.notify();
  }

  drop(tab) {
    tab.code?.release();
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    if (this.active === tab.path) this.active = this.tabs[Math.min(i, this.tabs.length - 1)]?.path ?? null;
    if (this.confirm === tab.path) this.confirm = null;
  }

  close(tab, cx) {
    if (tab.dirty) this.confirm = tab.path;
    else this.drop(tab);
    cx.notify();
  }

  save(tab, cx, after) {
    if (!tab?.code || tab.readonly || !tab.dirty) { after?.(); return; }
    const text = tab.code.value(), root = this.root;
    cx.spawn(async cx => {
      try {
        await writeTextFile(`${root}/${tab.path}`, text, tab.gone ? null : tab.disk);
        tab.disk = text; tab.gone = false; tab.conflict = null;
        tab.dirty = tab.code.value() !== text;
        after?.();
      } catch {
        const disk = await readTextFile(`${root}/${tab.path}`).catch(() => null);
        tab.gone = disk === null;
        tab.conflict = disk ?? "";
      }
      cx.notify();
    });
  }

  resolve(tab, overwrite, cx) {
    const theirs = tab.conflict, root = this.root;
    cx.spawn(async cx => {
      if (overwrite) {
        const text = tab.code.value();
        try { await writeTextFile(`${root}/${tab.path}`, text, tab.gone ? null : theirs); tab.disk = text; tab.gone = false; tab.conflict = null; tab.dirty = false; }
        catch { const disk = await readTextFile(`${root}/${tab.path}`).catch(() => null); tab.gone = disk === null; tab.conflict = disk ?? ""; }
      } else {
        tab.disk = theirs; tab.code.set_value(theirs); tab.conflict = null; tab.dirty = false;
      }
      cx.notify();
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.open(path, cx))
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  results(t) {
    if (!this.list) return [div().p(8).text_size(12).text_color(t.dim).child("Listing files…")];
    const found = this.matches();
    if (!found.length) return [div().p(8).text_size(12).text_color(t.dim).child("No file matches")];
    return found.map(path => v_flex().id(`hit-${path}`).px(8).py(4).flex_none().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.open(path, cx))
      .child(div().truncate().child(base(path)))
      .child(div().truncate().text_size(11).text_color(t.dim).child(path)));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    const t = theme(), tab = this.tab();
    const action = (id, label, run) => div().id(id).px(8).h(22).flex().flex_none().items_center().rounded(5).bg(t.raised).text_color(t.foreground)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop).on_click(run).child(label);
    const bar = (color, text, ...buttons) => h_flex().px(10).py(6).gap(6).flex_none().items_center().bg(color + "22").text_size(12)
      .child(div().flex_1().min_w(0).text_color(color).child(text)).children(buttons);
    const pending = this.tabs.find(x => x.path === this.confirm);
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if ((e.modifiers.control || e.modifiers.platform) && !e.modifiers.alt && !e.modifiers.shift && e.key === "s" && tab) { cx.stop_propagation(); this.save(tab, cx); }
      })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(tab), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.active = null; cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Files"))
        .when(Boolean(tab?.readonly && tab?.code), el => el.child(div().px(6).rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim).child("read-only")))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(tab?.path ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(this.tabs.length > 0, el => el.child(h_flex().id("files-tabs").h(34).flex_none().px(6).gap(3).items_center().overflow_x_scrollbar().border_b(1).border_color(t.border)
        .children(this.tabs.map(x => h_flex().id(`tab-${x.path}`).h(26).pl(9).pr(4).gap(4).flex_none().items_center().rounded(6).text_size(12)
          .bg(x.path === this.active ? t.raised : t.background).text_color(x.path === this.active ? t.foreground : t.muted)
          .hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => { this.active = x.path; cx.notify(); })
          .child(div().max_w(140).truncate().child(base(x.path)))
          .child(div().id(`tabx-${x.path}`).w(16).h(16).flex().items_center().justify_center().rounded(4)
            .text_color(x.dirty ? t.accent : t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); this.close(x, cx); })
            .child(x.dirty ? "●" : "×"))))))
      .when(Boolean(pending), el => el.child(bar(t.blocked, `${base(pending.path)} has unsaved changes`,
        action("confirm-save", "Save", (_e, cx) => this.save(pending, cx, () => this.drop(pending))),
        action("confirm-discard", "Discard", (_e, cx) => { this.drop(pending); cx.notify(); }),
        action("confirm-cancel", "Cancel", (_e, cx) => { this.confirm = null; cx.notify(); }))))
      .when(Boolean(tab?.conflict !== null && tab?.conflict !== undefined), el => el.child(bar(t.blocked,
        tab.gone ? "This file was deleted while you edited it" : "This file changed on disk while you edited it",
        action("conflict-mine", tab.gone ? "Recreate it" : "Keep mine", (_e, cx) => this.resolve(tab, true, cx)),
        action("conflict-theirs", tab.gone ? "Close" : "Reload", (_e, cx) => (tab.gone ? (this.drop(tab), cx.notify()) : this.resolve(tab, false, cx))))))
      .when(!tab, el => el
        .child(div().px(8).pt(8).flex_none().child(Input.new(this.search).h(30).px(9).items_center().rounded(7).border(1).border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
        .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6)
          .children(this.query ? this.results(t) : this.rows("", 0, [], t))
          .when(!this.query && (Boolean(this.error) || !this.entries.get("")?.length), el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
          .when(!this.query && this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(tab), el => el.child(tab.code ? Editor.new(tab.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(tab.error || "Loading file…")))
      .when(Boolean(tab?.code && !tab.readonly), el => el.child(h_flex().h(22).px(10).flex_none().items_center().justify_end().border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .child(tab.dirty ? "unsaved · ctrl+s to save" : "saved")));
  }
}
