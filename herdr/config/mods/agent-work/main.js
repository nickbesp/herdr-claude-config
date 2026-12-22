// The worktrees one Claude agent created (from its transcript, via ~/.local/bin/herdr-agent-work):
// repo, branch and folder, wherever they are. Click one for its details and actions.
// Opened by Ctrl-click on the statusline's ⑂N (props.session) or with mod.open (the focused agent).
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, focused, exec, home, theme, props, closeOverlay, run, window } from "herdr";

const WIN = () => window()?.platform === "windows";
const helper = (n, a, o) => WIN() ? exec("py", ["-3", "-X", "utf8", `${home()}/.local/bin/${n}`, ...a], o) : exec(`${home()}/.local/bin/${n}`, a, o);
const psq = (s) => `'${String(s).replace(/['‘’‚‛]/g, "$&$&")}'`;
const ps = (s) => exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + s]);

const stop = (_e, cx) => cx.stop_propagation();

function target() {
  if (props()?.session) return ["--session", props().session];
  const f = focused(), a = agents().find((x) => x.address === f?.terminal);
  return a ? ["--terminal", a.address] : null;
}

export default class AgentWork extends View {
  init(_props, cx) {
    this.data = null;
    this.open = null;
    this.load(cx);
  }

  load(cx) {
    const who = target();
    if (!who) { this.data = { error: "Focus an agent's pane first" }; cx.notify(); return; }
    cx.spawn(async (cx) => {
      const r = await helper("herdr-agent-work", ["summary", ...who], { timeout: 20000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      try { this.data = JSON.parse(r.stdout); } catch { this.data = { error: r.stderr || "Could not read the agent's work" }; }
      cx.notify();
    });
  }

  close() {
    if (props()?.overlay) closeOverlay(props().overlay);
  }

  render(cx) {
    const t = theme(), d = this.data, list = d?.worktrees ?? [];
    const short = (p) => p.replace(home(), "~").replace(home().replace(/\//g, "\\"), "~");
    const action = (id, label, fn) => div().id(id).h(24).px(8).flex().items_center().rounded(6).bg(t.raised).text_size(11.5)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(fn).child(label);
    const row = (w, i) => {
      const opened = this.open === i;
      return v_flex().id(`wt-${i}`).p(10).gap(4).rounded(8).bg(opened ? t.raised : t.surface).border(1).border_color(t.border)
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.open = opened ? null : i; cx.notify(); })
        .child(h_flex().gap(8).items_center()
          .child(div().font_semibold().child(w.repo))
          .child(div().flex_1().min_w(0).truncate().text_color(t.accent).child(w.branch ?? "(detached)"))
          .when(!w.exists, (el) => el.child(div().px(5).rounded(4).bg(t.blocked + "33").text_size(10.5).text_color(t.blocked).child("removed"))))
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(short(w.path)))
        .when(opened, (el) => el
          .child(v_flex().pt(4).gap(2).text_size(11.5).text_color(t.muted)
            .child(`Created ${w.at ? new Date(w.at).toLocaleString("es-ES") : "?"}`)
            .when(Boolean(w.from), (e) => e.child(`From ${short(w.from)}`)))
          .when(w.exists, (e) => e.child(h_flex().pt(6).gap(6)
            .child(action(`code-${i}`, "VS Code", () => WIN() ? ps("code " + psq(w.path)) : exec("code", [w.path])))
            .child(action(`space-${i}`, "Open as space", () => run("space.new", { folder: w.path })))
            .child(action(`copy-${i}`, "Copy path", () => WIN() ? ps("Set-Clipboard -Value " + psq(w.path)) : exec("sh", ["-c", 'printf %s "$1" | (wl-copy 2>/dev/null || xclip -selection clipboard)', "sh", w.path]))))));
    };
    return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).px(14).gap(6).flex_none().items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Worktrees"))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(d?.title ?? ""))
        .child(div().id("aw-refresh").px(6).text_color(t.dim).hover((s) => s.text_color(t.foreground)).on_mouse_down("left", stop).on_click((_e, cx) => this.load(cx)).child("↻"))
        .child(div().id("aw-close").px(6).text_color(t.dim).hover((s) => s.text_color(t.foreground)).on_mouse_down("left", stop).on_click(() => this.close()).child("×")))
      .child(!d ? div().p(16).text_color(t.dim).child("Loading…")
        : d.error ? div().p(16).text_color(t.dim).child(d.error)
        : !list.length ? div().p(16).text_color(t.dim).child("This agent hasn't created any worktree")
        : v_flex().id("aw-list").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8).children(list.map(row)));
  }
}
