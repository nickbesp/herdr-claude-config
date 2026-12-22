// Notes: the .md files at the root of one folder (config.json), one tab each.
// With an agent focused, also that agent's daily note (agents/<day>/..., made by ~/.local/bin/herdr-agent-work
// and filled by the /agent-notes skill), selected when the agent gets focus.
// A floating window, or a panel of the right column; saves while you type and follows edits made elsewhere (Obsidian, an editor).

import { View, div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor, InputState, Input, TextView } from "gpui-base";
import { theme, home, appHome, settings, shared, setShared, props, openOverlay, closeOverlay, run, exec, readTextFile, writeTextFile, watchFolder, agents, focused, layout, window } from "herdr";
import * as fs from "fs/promises";

const WIN = () => window()?.platform === "windows";
const helper = (n, a, o) => WIN() ? exec("py", ["-3", "-X", "utf8", `${home()}/.local/bin/${n}`, ...a], o) : exec(`${home()}/.local/bin/${n}`, a, o);
const psq = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
const ps = (s) => exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + s]);
// Paths are compared with "/" separators (and ignoring case on Windows).
const fwd = (p) => WIN() ? String(p).replace(/\\/g, "/") : String(p);
const norm = (p) => WIN() ? fwd(p).toLowerCase() : String(p);
const openUrl = (u) => WIN() ? exec("rundll32", ["url.dll,FileProtocolHandler", u]) : exec("sh", ["-c", 'command -v xdg-open >/dev/null && exec xdg-open "$1" || exec open "$1"', "sh", u]);

const title = (f) => f.replace(/\.md$/, "");
// Obsidian links between notes, [[name]] or [[name|label]], as links the preview can follow.
const wikilinks = (md) => md.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, name, label) => `[${label ?? name}](note:${encodeURIComponent(name.trim())})`);
const stop = (_e, cx) => cx.stop_propagation();

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Notes extends View {
  init(_props, cx) {
    // mods/notes/config.json: { "folder": "~/some/folder" }, the folder whose .md files are the tabs.
    this.dir = fwd(props()?.dir ?? `${home()}/herdr-notes`);
    // The right-click menu of a tab is this mod too, opened as a popup.
    if (props()?.deleteMenu) return;
    this.files = [];
    this.editors = new Map(); // file -> EditorState
    this.disk = new Map(); // file -> text as last read from or written to disk
    this.conflict = null; // { file, theirs }
    this.status = "";
    this.adding = false;
    this.input = InputState.new({ placeholder: "note name" });
    this.input.on("submit", (_e, cx) => this.create(cx));
    this.input.on("blur", (_e, cx) => { this.adding = false; cx.notify(); });
    this.floating = Boolean(props()?.overlay);
    if (this.floating) setShared("notes.open", true);
    cx.spawn(async (cx) => {
      try {
        const folder = JSON.parse((await readTextFile(`${appHome()}/mods/notes/config.json`)) ?? "{}").folder;
        if (folder) this.dir = fwd(folder).replace(/^~(?=\/|$)/, fwd(home()));
      } catch {}
      if (WIN()) await ps("New-Item -ItemType Directory -Force -Path " + psq(this.dir) + " | Out-Null").catch(() => {});
      else await exec("mkdir", ["-p", this.dir]);
      await this.refresh();
      await this.select(cx, shared("notes.active"));
      this.watch(cx);
    });
    cx.timer.every(700, (cx) => this.save(cx));
  }

  watch(cx) {
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const paths = await watchFolder(this.dir);
          if (paths.some((p) => { p = fwd(p); return norm(p) === norm(this.dir) || norm(p) === norm(`${this.dir}/${this.agentFile}`) || (p.endsWith(".md") && !p.slice(this.dir.length + 1).includes("/")); })) await this.reload(cx);
        }
      } catch {
        cx.timer.every(5000, (cx) => cx.spawn(async (cx) => this.reload(cx)));
      }
    });
  }

  async close() {
    if (props()?.deleteMenu) return;
    if (this.floating) setShared("notes.open", false);
    await this.flush();
    for (const ed of this.editors.values()) ed.release();
  }

  async refresh() {
    const entries = await fs.readdir(this.dir, { withFileTypes: true });
    this.files = entries.filter((e) => !e.isDirectory() && e.name.endsWith(".md") && !e.name.startsWith(".")).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    if (this.agentFile) this.files.unshift(this.agentFile);
  }

  visible() {
    if (this.floating) return true;
    const panel = find(layout(), "panel"), body = find(layout(), "panel-body");
    return Boolean(panel && !panel.hidden && body?.active === "notes");
  }

  // The focused agent's note of today (created with a template when missing), as the first tab.
  followAgent(cx) {
    const f = focused(), agent = agents().find((a) => a.address === f?.terminal && !a.address.includes("/"));
    if (!agent || agent.address === this.agentFor || !this.visible()) return;
    this.agentFor = agent.address;
    cx.spawn(async (cx) => {
      const r = await helper("herdr-agent-work", ["note", "--terminal", agent.address, "--create"], { timeout: 20000 }).catch(() => null);
      const path = r?.code === 0 ? fwd(r.stdout.trim()) : "";
      if (!norm(path).startsWith(norm(`${this.dir}/`)) || this.agentFor !== agent.address) return;
      this.agentFile = path.slice(this.dir.length + 1);
      await this.refresh();
      await this.select(cx, this.agentFile);
    });
  }

  editor(file, text) {
    const t = theme();
    const ed = EditorState.new({
      language: "markdown",
      value: text,
      soft_wrap: true,
      folding: false,
      font_family: settings().font_family,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi3, constant: t.ansi6, punctuation: t.muted, operator: t.ansi4 },
    });
    this.editors.set(file, ed);
    this.disk.set(file, text);
    return ed;
  }

  async select(cx, file) {
    if (!this.files.length) { this.active = null; cx.notify(); return; }
    if (!this.files.includes(file)) file = this.files.includes("herdr.md") ? "herdr.md" : this.files[0];
    if (file !== this.active) await this.flush();
    this.active = file;
    setShared("notes.active", file);
    if (!this.editors.has(file)) this.editor(file, (await readTextFile(`${this.dir}/${file}`)) ?? "");
    cx.notify();
  }

  // Writes the open note if it changed; a note changed on disk meanwhile becomes a conflict instead.
  async flush() {
    const file = this.active, ed = this.editors.get(file);
    if (!ed || this.conflict || this.saving) return;
    const text = ed.value(), was = this.disk.get(file);
    if (text === was) return;
    this.saving = true;
    try {
      await writeTextFile(`${this.dir}/${file}`, text, was ?? null);
      this.disk.set(file, text);
      this.status = "Saved";
    } catch {
      this.conflict = { file, theirs: (await readTextFile(`${this.dir}/${file}`)) ?? "" };
    }
    this.saving = false;
  }

  save(cx) {
    const ed = this.editors.get(this.active);
    if (!ed || this.saving || this.conflict || ed.value() === this.disk.get(this.active)) return;
    cx.spawn(async (cx) => { await this.flush(); cx.notify(); });
  }

  // Something changed in the vault: the list, and notes edited elsewhere.
  async reload(cx) {
    await this.refresh();
    for (const [file, ed] of this.editors) {
      const disk = await readTextFile(`${this.dir}/${file}`);
      if (disk === null) { ed.release(); this.editors.delete(file); this.disk.delete(file); if (this.conflict?.file === file) this.conflict = null; continue; }
      if (disk === this.disk.get(file)) continue;
      if (ed.value() === this.disk.get(file)) { ed.set_value(disk); this.disk.set(file, disk); }
      else if (ed.value() !== disk) this.conflict = { file, theirs: disk };
      else this.disk.set(file, disk);
    }
    if (!this.files.includes(this.active)) await this.select(cx, null);
    cx.notify();
  }

  resolve(cx, mine) {
    const { file, theirs } = this.conflict, ed = this.editors.get(file);
    cx.spawn(async (cx) => {
      if (mine) {
        try { await writeTextFile(`${this.dir}/${file}`, ed.value(), theirs); this.disk.set(file, ed.value()); this.conflict = null; }
        catch { this.conflict = { file, theirs: (await readTextFile(`${this.dir}/${file}`)) ?? "" }; }
      } else {
        ed.set_value(theirs);
        this.disk.set(file, theirs);
        this.conflict = null;
      }
      cx.notify();
    });
  }

  create(cx) {
    const name = this.input.value().trim().replace(/[\\/:*?"<>|]/g, "-");
    this.adding = false;
    this.input.set_value("");
    if (!name) { cx.notify(); return; }
    const file = name.endsWith(".md") ? name : `${name}.md`;
    cx.spawn(async (cx) => {
      if (!this.files.includes(file)) {
        try { await writeTextFile(`${this.dir}/${file}`, "", null); } catch {}
        await this.refresh();
      }
      await this.select(cx, file);
    });
  }

  // Moves the note to the system trash, as Obsidian does with its default setting, so it can be restored.
  deleteMenu(t, file) {
    return div().size_full().p(4).bg(t.popover).child(h_flex().id("note-delete").h(32).px(9).gap(8).items_center().rounded(6)
      .text_size(12.8).text_color(t.blocked).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => cx.spawn(async () => {
        if (WIN()) await ps("Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(" + psq(`${this.dir}/${file}`.replace(/\//g, "\\")) + ", 'OnlyErrorDialogs', 'SendToRecycleBin')");
        else await exec("gio", ["trash", `${this.dir}/${file}`]);
        closeOverlay(props().overlay);
      }))
      .child(`Delete ${title(file)}`));
  }

  // Appends a day's summary of every space (~/.local/bin/herdr-today) to that day's note, then opens it.
  // yesterday: the last workday (Friday on a Monday). Each click adds a new section, so hand edits stay.
  today(cx, yesterday = false) {
    cx.spawn(async (cx) => {
      const d = new Date();
      if (yesterday) do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6);
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      this.status = `Building ${day}…`;
      cx.notify();
      const r = await helper("herdr-today", [day], { timeout: 120000 }).catch(() => null);
      if (!r || r.code !== 0) { this.status = "Summary failed"; cx.notify(); return; }
      const file = `${day}.md`, path = `${this.dir}/${file}`;
      await this.flush();
      const before = await readTextFile(path);
      const text = (before ?? `# ${day}\n`).replace(/\n*$/, "\n\n") + r.stdout.trim() + "\n";
      try { await writeTextFile(path, text, before); }
      catch { this.status = "Today: the note changed, try again"; cx.notify(); return; }
      const ed = this.editors.get(file);
      if (ed) { this.disk.set(file, text); ed.set_value(text); }
      await this.refresh();
      await this.select(cx, file);
      this.status = `Summary of ${day} added`;
      cx.notify();
    });
  }

  // Read mode: the note as formatted Markdown. Web links open in the browser, [[note]] links open that tab.
  preview(t, ed) {
    return div().flex_1().min_h(0).px(18).py(12).on_mouse_down("left", stop).child(
      TextView.markdown(`md-${this.active}`, wikilinks(ed.value())).size_full().scrollable(true).selectable(true).text_size(13.5)
        .on_link_click((url, cx) => {
          if (url.startsWith("note:")) cx.spawn(async (cx) => this.select(cx, `${decodeURIComponent(url.slice(5))}.md`));
          else openUrl(url);
        }));
  }

  render(cx) {
    const t = theme();
    if (props()?.deleteMenu) return this.deleteMenu(t, props().deleteMenu);
    const reading = Boolean(shared("notes.preview"));
    const ed = this.editors.get(this.active);
    const button = (id, label, action) => div().id(id).h(26).min_w(26).px(7).flex_none().flex().items_center().justify_center().rounded(6)
      .text_size(13).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    this.followAgent(cx);
    const tab = (f) => h_flex().id(`note-${f}`).h(26).px(10).flex_none().items_center().rounded(6).text_size(12)
      .bg(f === this.active ? t.raised : t.chrome).text_color(f === this.active ? t.foreground : t.muted)
      .border(1).border_color(f === this.active ? t.border : t.chrome)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "notes", kind: "popup", width: 160, height: 42, props: { deleteMenu: f, dir: this.dir } }); })
      .on_click((_e, cx) => cx.spawn(async (cx) => this.select(cx, f)))
      .child(div().max_w(150).truncate().when(f === this.agentFile, (e) => e.text_color(t.accent)).child(f === this.agentFile ? `Agent · ${title(f.split("/").pop()).slice(11)}` : title(f)));
    const adder = this.adding
      ? div().on_mouse_down("left", stop).child(Input.new(this.input).w(140).h(26).px(8).items_center().rounded(6).border(1).border_color(t.accent).bg(t.background).text_size(12).text_color(t.foreground))
      : button("note-new", "+", (_e, cx) => { this.adding = true; this.input.focus(); cx.notify(); });
    const choice = (id, label, mine) => div().id(id).px(8).h(22).flex().items_center().rounded(5).bg(t.raised).text_color(t.foreground)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => this.resolve(cx, mine)).child(label);

    return v_flex()
      .size_full()
      .bg(t.background)
      .text_color(t.foreground)
      .child(h_flex().h(40).px(8).gap(4).flex_none().items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(div().px(4).text_size(11.5).font_medium().text_color(t.dim).child("Notes"))
        .child(h_flex().id("note-tabs").flex_1().min_w(0).gap(3).items_center().overflow_x_scrollbar().children(this.files.map(tab)).child(adder))
        .child(div().id("note-yesterday").h(26).px(9).flex_none().flex().items_center().rounded(6).text_size(12)
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, cx) => this.today(cx, true)).child("Yesterday"))
        .child(div().id("note-today").h(26).px(9).flex_none().flex().items_center().rounded(6).text_size(12)
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, cx) => this.today(cx)).child("Today"))
        .child(div().id("note-mode").h(26).px(9).flex_none().flex().items_center().rounded(6).text_size(12)
          .bg(reading ? t.selected : t.chrome).text_color(reading ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop).on_click(() => setShared("notes.preview", !reading))
          .child(reading ? "Edit" : "Preview"))
        .child(button("note-close", "×", () => (this.floating ? closeOverlay(props().overlay) : run("layout.hide", { id: "panel" })))))
      .when(Boolean(this.conflict), (el) => el.child(h_flex().px(10).py(6).gap(6).flex_none().items_center().bg(t.blocked + "22").text_size(12)
        .child(div().flex_1().text_color(t.blocked).child(`${title(this.conflict.file)} changed outside while you were typing.`))
        .child(choice("keep-mine", "Keep mine", true))
        .child(choice("use-theirs", "Use the file's", false))))
      .child(ed && reading ? this.preview(t, ed) : ed
        ? div().flex_1().min_h(0).on_mouse_down("left", stop).child(Editor.new(ed).size_full())
        : div().flex_1().p(16).text_size(13).text_color(t.dim).child(this.files.length ? "Loading…" : "No notes yet. Click + to create one."))
      .child(h_flex().h(24).px(10).flex_none().items_center().justify_between().text_size(10.5).text_color(t.dim).border_t(1).border_color(t.border)
        .child(div().truncate().child(`${this.dir.replace(fwd(home()), "~")}/${this.active ?? ""}`))
        .child(div().flex_none().child(this.conflict ? "Not saved" : this.status)));
  }
}
