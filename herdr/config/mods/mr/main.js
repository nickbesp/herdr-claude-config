// PR panel (GitHub). With an agent focused (or props.session, from the statusline's PR N link): the pull
// requests that agent opened, in any repo (~/.local/bin/herdr-agent-work); click one for its details. Otherwise
// the open PR of the focused folder's branch: checks, reviews, unresolved threads, mergeability.
// Read-only: it never approves, comments or merges. Uses gh; refreshes every 2 minutes while shown.
// A panel of the right column, or a floating window where the layout has none. (The mod keeps its old id "mr".)
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, agents, focused, exec, home, theme, layout, props, closeOverlay, run, window } from "herdr";

const WIN = () => window()?.platform === "windows";
const helper = (n, a, o) => WIN() ? exec("py", ["-3", "-X", "utf8", `${home()}/.local/bin/${n}`, ...a], o) : exec(`${home()}/.local/bin/${n}`, a, o);

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const agent = props()?.session ? null : agents().find(a => a.address === f?.terminal && !a.address.includes("/"));
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, session: props()?.session ?? null, agent: agent?.address ?? null };
}
const key = () => JSON.stringify(location());

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const CHECKS = {
  success: ["✓ Passed", "ok"], failure: ["✗ Failed", "blocked"], pending: ["⟳ Running", "working"], none: ["No checks", "dim"],
};
const MERGE = {
  CLEAN: ["Ready to merge", "ok"], HAS_HOOKS: ["Ready to merge", "ok"], UNSTABLE: ["Mergeable · checks not passing", "working"],
  BLOCKED: ["Blocked (reviews or required checks)", "blocked"], BEHIND: ["Behind the base branch", "blocked"],
  DIRTY: ["Has conflicts", "blocked"], DRAFT: ["Draft", "dim"], UNKNOWN: ["Checking…", "dim"],
};
const REVIEW = {
  APPROVED: ["Approved", "ok"], CHANGES_REQUESTED: ["Changes requested", "blocked"], REVIEW_REQUIRED: ["Review required", "working"],
};

function ago(ms) {
  const m = Math.floor(ms / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

// The app started from the Dock doesn't see shell-only PATH entries (Homebrew): look there too.
const WHERE = 'for p in gh /opt/homebrew/bin/gh /usr/local/bin/gh /home/linuxbrew/.linuxbrew/bin/gh "$HOME/.local/bin/gh"; do command -v "$p" && exit 0; done; exit 1';
let ghPath = null;
async function gh() {
  if (!ghPath && WIN()) {
    // No shell here: try gh on PATH, then the installer's default folder.
    for (const p of ["gh", "C:/Program Files/GitHub CLI/gh.exe", `${home()}/AppData/Local/Programs/GitHub CLI/gh.exe`]) {
      const r = await exec(p, ["--version"]).catch(() => null);
      if (r?.code === 0) { ghPath = p; break; }
    }
    if (!ghPath) throw new Error("gh not found");
  }
  if (!ghPath) {
    const r = await exec("sh", ["-c", WHERE]).catch(() => null);
    if (r?.code !== 0) throw new Error("gh not found");
    ghPath = r.stdout.trim().split("\n")[0];
  }
  return ghPath;
}

async function json(args, cwd) {
  const r = await exec(await gh(), args, { cwd, timeout: 30000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").filter(Boolean).pop() || "failed");
  return JSON.parse(r.stdout);
}

// Opens a URL in the browser on macOS (open) and Linux (xdg-open).
const openUrl = (url) => WIN() ? exec("rundll32", ["url.dll,FileProtocolHandler", url]) : exec("sh", ["-c", 'command -v xdg-open >/dev/null && exec xdg-open "$1" || exec open "$1"', "sh", url]);

const FIELDS = "number,title,url,state,isDraft,headRefName,baseRefName,mergeStateStatus,reviewDecision,statusCheckRollup,latestReviews";
// Only what the panel shows (review bodies can be long).
const SLIM = `{number,title,url,state,isDraft,headRefName,baseRefName,mergeStateStatus,reviewDecision,
  checks: [.statusCheckRollup[]? | {name: (.name // .context), status: (.status // "COMPLETED"), conclusion: (.conclusion // .state)}],
  approvedBy: [.latestReviews[]? | select(.state == "APPROVED") | .author.login]}`;

// A PR by URL (any repo), or the PR of the branch checked out in cwd.
const viewPr = (target, cwd) => json(["pr", "view", ...(target ? [target] : []), "--json", FIELDS, "--jq", SLIM], cwd);

function checksOf(pr) {
  const list = pr.checks ?? [];
  if (!list.length) return { state: "none", failed: [] };
  const failed = list.filter(c => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(c.conclusion)).map(c => c.name);
  const pending = list.some(c => c.status !== "COMPLETED" || c.conclusion === "PENDING" || c.conclusion === "EXPECTED");
  return { state: failed.length ? "failure" : pending ? "pending" : "success", failed };
}

// The detail rows of one PR: gh's PR object plus its unresolved review threads (GraphQL).
async function details(pr) {
  const m = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(pr.url);
  const threads = m ? await json(["api", "graphql", "-f",
    "query=query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved}}}}}",
    "-F", `o=${m[1]}`, "-F", `r=${m[2]}`, "-F", `n=${m[3]}`]).catch(() => null) : null;
  const nodes = threads?.data?.repository?.pullRequest?.reviewThreads?.nodes;
  const checks = checksOf(pr);
  return {
    branch: pr.headRefName, iid: pr.number, title: pr.title, url: pr.url, state: pr.state, draft: pr.isDraft, target: pr.baseRefName,
    checks: checks.state, failed: checks.failed, approvedBy: pr.approvedBy ?? null, review: pr.reviewDecision || null,
    open: nodes ? nodes.filter(n => !n.isResolved).length : null, merge: pr.mergeStateStatus,
  };
}

const ghNote = (e, what) => /gh not found/.test(String(e)) ? "gh not found (brew install gh, then gh auth login)" : `Could not read ${what}: ${e.message ?? e}`;

export default class MR extends View {
  init(_props, cx) {
    this.floating = Boolean(props()?.overlay);
    this.data = null;
    this.refresh(cx);
    cx.timer.every(120000, (cx) => { if (this.visible()) this.refresh(cx); });
    cx.timer.every(60000, (cx) => { if (this.visible()) cx.notify(); });
  }

  visible() {
    if (this.floating) return true;
    const panel = find(layout(), "panel"), body = find(layout(), "panel-body");
    return Boolean(panel && !panel.hidden && body?.active === "mr");
  }

  // The focused agent's PRs (any repo), each with its GitHub state; this.pick shows one in detail.
  refreshAgent(cx, who, context) {
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let list, note = null;
      try {
        const r = await helper("herdr-agent-work", ["summary", ...who], { timeout: 20000 });
        const work = JSON.parse(r.stdout);
        if (work.error) throw new Error(work.error);
        list = await Promise.all(work.mrs.map(async (m) => {
          const pr = m.host === "gitlab" ? null : await viewPr(m.url).catch(() => null);
          return { ...m, title: pr?.title ?? m.url, pr };
        }));
        if (!list.length) note = `${work.title ?? "This agent"} hasn't opened any PR`;
      } catch (e) {
        note = ghNote(e, "the agent's PRs");
      }
      if (this.context !== context) return;
      this.list = list ?? [];
      this.data = note ? { note } : this.pick != null && this.list[this.pick]?.pr ? await details(this.list[this.pick].pr).catch(() => null) : null;
      if (this.context !== context) return;
      this.at = Date.now();
      this.loading = false;
      cx.notify();
    });
  }

  choose(cx, i) {
    this.pick = i;
    this.data = null;
    const item = this.list[i], context = this.context;
    if (!item?.pr) { this.data = { note: item?.host === "gitlab" ? "GitLab MR: open it in the browser" : "Could not read this PR from GitHub" }; cx.notify(); return; }
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const data = await details(item.pr).catch((e) => ({ note: ghNote(e, "the PR") }));
      if (this.context !== context || this.pick !== i) return;
      this.data = data;
      this.loading = false;
      cx.notify();
    });
  }

  refresh(cx) {
    const { cwd, on, session, agent } = location(), context = key();
    if (this.context !== context) { this.pick = null; this.list = null; }
    this.context = context;
    if (session || agent) { this.refreshAgent(cx, session ? ["--session", session] : ["--terminal", agent], context); return; }
    this.list = null;
    if (!cwd) { this.data = { note: "No folder" }; cx.notify(); return; }
    if (on) { this.data = { note: "PRs of spaces on other machines aren't shown" }; cx.notify(); return; }
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let data;
      try {
        const branch = (await exec("git", ["-C", cwd, "branch", "--show-current"])).stdout.trim();
        if (!branch) data = { note: "Not on a git branch" };
        else {
          let pr = null;
          try { pr = await viewPr(null, cwd); }
          catch (e) { if (!/no pull requests? found|not a git repository|no git remotes/i.test(e.message)) throw e; }
          if (!pr) data = { note: `No PR for ${branch}`, branch };
          else data = await details(pr);
        }
      } catch (e) {
        data = { note: ghNote(e, "the PR") };
      }
      if (this.context !== context) return;
      this.data = data;
      this.at = Date.now();
      this.loading = false;
      cx.notify();
    });
  }

  close() {
    if (this.floating) closeOverlay(props().overlay);
    else run("layout.hide", { id: "panel" });
  }

  render(cx) {
    const shown = this.visible();
    if (shown && (key() !== this.context || (!this.wasShown && Date.now() - (this.at ?? 0) > 30000))) this.refresh(cx);
    this.wasShown = shown;
    const t = { ...theme(), ok: theme().ansi2 }, d = this.data;
    const button = (id, label, action) => div().id(id).h(24).min_w(24).px(6).flex().flex_none().items_center().justify_center().rounded(6)
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
    const row = (label, value, color) => h_flex().py(7).gap(12).items_start().border_b(1).border_color(t.border)
      .child(div().w(84).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_color(color ?? t.foreground).child(value));
    const pipe = CHECKS[d?.checks] ?? ["No checks", "dim"];
    const merge = d?.state && d.state !== "OPEN" ? [d.state === "MERGED" ? "Merged" : "Closed", "dim"] : d?.draft ? MERGE.DRAFT : MERGE[d?.merge] ?? [d?.merge ?? "", "dim"];
    const approvals = d?.approvedBy == null ? ["Unknown", "dim"]
      : d.approvedBy.length ? [`Approved by ${d.approvedBy.join(", ")}`, "ok"]
      : REVIEW[d.review] ?? ["None yet", "dim"];
    const threads = d?.open == null ? ["Unknown", "dim"] : d.open ? [`${d.open} open`, "blocked"] : ["All resolved", "ok"];

    return v_flex()
      .size_full()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .rounded(this.floating ? 0 : 10)
      .when(!this.floating, (el) => el.border_1().border_color(t.border))
      .child(h_flex().h(42).px(14).gap(6).flex_none().items_center().border_b(1).border_color(t.border)
        .when(this.list && this.pick != null, (el) => el.child(button("mr-back", "←", (_e, cx) => { this.pick = null; this.data = null; cx.notify(); })))
        .child(div().font_semibold().child(this.list ? "Agent PRs" : "PR"))
        .child(div().flex_1().text_right().text_size(11.5).text_color(t.dim).child(this.loading ? "Updating…" : this.at ? ago(Date.now() - this.at) : ""))
        .child(button("mr-refresh", "↻", (_e, cx) => this.refresh(cx)))
        .child(button("mr-close", "×", () => this.close())))
      .child(this.list && this.list.length && this.pick == null
        ? v_flex().id("mr-list").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).gap(8).children(this.list.map((m, i) => {
          const c = m.pr ? checksOf(m.pr).state : null;
          const state = !m.pr ? [m.host === "gitlab" ? "GitLab" : "?", "dim"] : m.pr.state !== "OPEN" ? [m.pr.state === "MERGED" ? "Merged" : "Closed", "dim"]
            : m.pr.isDraft ? ["Draft", "dim"] : c && c !== "none" ? CHECKS[c] : ["Open", "ok"];
          return v_flex().id(`mr-item-${i}`).gap(4).p(10).rounded(8).bg(t.surface).border(1).border_color(t.border).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => m.pr ? this.choose(cx, i) : openUrl(m.url))
            .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
              .child(`${m.repo} ${m.host === "gitlab" ? "!" : "#"}${m.iid}`).child(div().flex_1()).child(div().text_color(t[state[1]]).child(state[0])))
            .child(div().text_size(13.5).font_semibold().child(m.title))
            .when(Boolean(m.pr), (el) => el.child(div().text_size(11.5).text_color(t.muted).truncate().child(`${m.pr.headRefName} → ${m.pr.baseRefName}`)));
        }))
        : !d || d.note
        ? div().p(16).text_color(t.dim).child(d?.note ?? "Loading…")
        : v_flex().id("mr-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).gap(10)
          .child(v_flex().id("mr-card").gap(4).p(10).rounded(8).bg(t.surface).border(1).border_color(t.border).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(() => openUrl(d.url))
            .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
              .child(`#${d.iid}`).when(d.draft, (el) => el.child(div().px(5).rounded(4).bg(t.raised).child("Draft")))
              .child(div().flex_1()).child("open in browser ↗"))
            .child(div().text_size(14).font_semibold().child(d.title)))
          .child(v_flex()
            .child(row("Checks", pipe[0] + (d.failed.length ? ` · ${d.failed.join(", ")}` : ""), t[pipe[1]]))
            .child(row("Reviews", approvals[0], t[approvals[1]]))
            .child(row("Threads", threads[0], t[threads[1]]))
            .child(row("Merge", merge[0], t[merge[1]]))
            .child(row("Branch", `${d.branch} → ${d.target}`, t.muted))));
  }
}
