// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.
import {state, update, prefs, assign, groupRows, reorder} from "./categories.js";
import { Tree, internalRow } from "./tree.js";
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, focused, spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions } from "herdr";

const HELPER_RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const helperStatus = status => status === "failed" || status === "blocked" ? "blocked"
  : status === "working" ? "working" : status === "done" || status === "completed" ? "done" : "idle";
const helperUrgency = status => HELPER_RANK[helperStatus(status)] ?? 0;
const helperState = terminal => terminal.status === "error" ? "blocked" : terminal.status === "done" ? "idle" : terminal.status;

function programIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function helperMark(t, status) {
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  if (status === "blocked") return slot.child(div().size(7).rounded_full().bg(t.blocked));
  if (status === "done") return slot.child(div().size(7).rounded_full().bg(t.done));
  return status === "idle" ? slot.child(div().size(7).rounded_full().border(1.5).border_color(t.idle ?? t.dim)) : slot;
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();


// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return !tab.named && telling ? live : base;
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
export const markFill = (t, color) => lettersOn() && STRONG[color ?? DEFAULT_COLOR] || colorFill(t, color);
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const letterMark = (name, fill, size, text) => h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold()
  // White on the strong colors; on a custom color, whichever of white or near-black reads better.
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const colorFill = (t, color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
  ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

export class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.open = new Set();
    this.lastPane = new Map();
    this.branches = new Map();
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set();
    this.previousGit = new Map();
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    if (checking()) return;
    if (persist) this.tree = new Tree(cx);
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const owner = new Map(sp.map(s=>[s.id,s.machine??null]));
    const changed = new Set();
    const branches = new Map();
    for (const p of ps) {
      if (!p.cwd || !spaceByTab.has(p.tab)) continue;
      const machine=owner.get(spaceByTab.get(p.tab));
      const key=JSON.stringify([machine,p.cwd]);
      placeByKey.set(key,machine);
      branches.set(key,p.branch);
      if(this.branches.has(key) && this.branches.get(key)!==p.branch) changed.add(key);
    }
    this.branches=branches;
    const keys = new Set(placeByKey.keys());
    this.liveKeys=keys;
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    for (const key of changed) due.add(key);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(p.cwd ? JSON.stringify([sp.find(s=>s.id===space)?.machine??null,p.cwd]) : at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, upstream] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-parse","--abbrev-ref","--symbolic-full-name","@{upstream}"], {cwd,on}),
      );
      const ref=upstream.code===0 ? upstream.stdout.trim() : null;
      const counts=ref ? await exec("git",["rev-list","--left-right","--count",
        "HEAD...@{upstream}"],{cwd,on}) : null;
      if (!this.liveKeys?.has(key)) return;
      const [ahead,behind]=counts?.code===0 ? counts.stdout.trim().split(/\s+/).map(Number) : [null,null];
      const info={name:repoName(repo),top,ref,ahead,behind,
        branch:branch.code===0 ? branch.stdout.trim().replace(/^refs\/heads\//,"") : "Detached",
        repo:JSON.stringify([on,repo]),linked:repo!==top+"/.git"};
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    openOverlay({ mod: "personal-spaces", kind: "popup", width: 216, height: 280, props: { menu: "space", space: w.id } });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // The core order also drives numeric shortcuts and next/previous space.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      const pending = !!locations[i].cwd && (!(key in this.git) || this.unsure.has(key));
      if (!pending) this.previousGit.set(w.id,this.git[key] ?? null);
      return { w, i, pending, g: this.git[key] ?? this.previousGit.get(w.id) ?? null };
    });
    const d=state();
    this.groups=new Map();
    const out=[];
    const safe=new Set();
    const additions={};
    for (const m of new Set([null,...sp.map(w=>w.machine??null),...ms.map(m=>m.name)])) {
      const mine=list.filter(r=>(r.w.machine??null)===m);
      const groups=groupRows(mine,m,d);
      if (ms.some(slot=>slot.name===m && slot.layout==="ready") &&
          !mine.some(r=>r.pending && !this.previousGit.has(r.w.id))) {
        safe.add(m);
        const k=JSON.stringify(m);
        const known=d.order[k]??[];
        const fresh=groups.map(g=>g.id).filter(id=>!id.startsWith("other:") && !known.includes(id));
        if(fresh.length) additions[k]=[...known,...fresh];
      }
      this.groups.set(m,groups);
      for (const group of groups) out.push(...group.rows);
    }
    this.byId=new Map(out.map(r=>[r.w.id,r]));
    const visible=()=>out.filter(r=>this.shown.has(r.w.id));
    if(Object.keys(additions).length) update(data=>Object.assign(data.order,additions));
    for (const id of this.previousGit.keys()) if (!this.byId.has(id)) this.previousGit.delete(id);
    if (checking() || this.pressed || this.dragGroup) return visible();
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, ms, [...safe]]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i || !safe.has(out[i].w.machine??null)) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      if (moved.size) this.ordering.machines = [...moved]; else this.ordering = null;
    }
    return visible();
  }

  accepts(group) {
    const row=this.byId.get(this.pressed);
    return row && (row.w.machine??null)===group.machine &&
      (group.manual || row.auto===group.id || row.group===group.id);
  }

  drop(group, target, cx) {
    const source=this.pressed;
    const row=this.byId.get(source);
    if(this.accepts(group)) {
      if(row.group!==group.id) assign(source,group.manual?group.id:null);
      if(target && source!==target) {
        const members=group.rows.map(r=>r.w.id);
        if(!members.includes(source)) members.push(source);
        prefs(group.id,{members:reorder(members,source,target)});
      }
    }
    this.pressed=this.over=this.overGroup=null;
    cx.notify();
  }

  category(t,g,folded) {
    const {rows,...meta}=g;
    const active=rows.some(r=>r.w.active);
    const status=["blocked","done","working"].find(s=>rows.some(r=>r.w.status===s));
    const ids=this.groups.get(g.machine).map(group=>group.id);
    const title=g.name || g.label;
    const path=g.id.startsWith("repo:") ? JSON.parse(g.id.slice(5))[1] : null;
    return h_flex().id("category-"+g.id).h(26).flex_none().px(6).gap(6).items_center()
      .rounded(6).text_size(12).text_color(active?t.foreground:t.muted)
      .cursor_pointer().hover(s=>s.bg(t.hover)).tooltip(path?title+" · "+path:title)
      .when(this.overGroup===g.id || this.preview===g.id,el=>el.bg(t.selected).border_1().border_color(t.accent))
      .on_mouse_down("right",()=>openOverlay({mod:"personal-spaces",kind:"popup",width:210,
        props:{menu:"category",machine:g.machine,group:meta}}))
      .on_mouse_down("left",()=>{ this.dragGroup=g.id; })
      .on_mouse_move((_,cx)=>{
        const valid=this.dragGroup ? ids.includes(this.dragGroup) && this.dragGroup!==g.id : this.accepts(g);
        const over=valid?g.id:null;
        if(over!==this.overGroup){this.overGroup=over;cx.notify();}
      })
      .on_mouse_up("left",(_,cx)=>{
        const from=this.dragGroup;
        this.dragGroup=this.overGroup=null;
        if(this.pressed) return this.drop(g,null,cx);
        if(from===g.id) prefs(g.id,{folded:!folded});
        else if(ids.includes(from)) update(d=>{d.order[JSON.stringify(g.machine)]=reorder(ids,from,g.id);});
        cx.notify();
      })
      .child(svg("mods/workspace-chrome/chevron-"+(folded?"right":"down")+".svg").size(11).flex_none())
      .child(svg("mods/workspace-chrome/folder.svg").size(14).flex_none().text_color(t[g.color]??t.dim))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(title))
      .when(folded && !!status, el=>el.child(div().size(6).rounded(3).bg(t[status])))
      .child(div().text_size(11).text_color(t.dim).child(String(rows.length)));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors) {
    const active = sp.find(w=>w.active);
    const preview = shared("personal.spacePreview");
    // Ignore a stale cursor left by an interrupted app session.
    const target = preview && Date.now()-preview.at < 120000 && sp.find(w=>w.id===preview.id);
    this.preview = preview && Date.now()-preview.at < 120000 ? preview.id : null;
    const confirmed=shared("personal.spaceConfirmed");
    if(confirmed && confirmed.at!==this.confirmedAt) {
      this.confirmedAt=confirmed.at;
      if(Date.now()-confirmed.at<2000) this.revealId=confirmed.id;
    }
    if(this.current && active?.id!==this.current) this.revealId=active?.id;
    const selected = active?.tabs.find(tab=>tab.active)?.id;
    if(active && (active.id!==this.current || selected!==this.selected)) {
      if (active.id!==this.current) this.open.delete(this.current);
      this.open.add(active.id);
      this.current=active.id;
      this.selected=selected;
    }
    const agentList = agents();
    this.agentPrograms = new Map(agentList.map(a => [a.pane, a.program]));
    this.listedAgents = new Set(agentList.map(a => a.address));
    this.focusedAgent = focused()?.agent;
    this.byTab = new Map();
    for(const panel of panes()) {
      if(!this.byTab.has(panel.tab)) this.byTab.set(panel.tab,[]);
      this.byTab.get(panel.tab).push(panel);
      if(panel.focused) this.lastPane.set(panel.tab,panel.pane);
    }
    for(const id of this.lastPane.keys()) if(!this.byTab.has(id)) this.lastPane.delete(id);

    const families = new Map();
    for (const terminal of terminals()) {
      if (!terminal.parent || terminal.state !== "live") continue;
      if (!families.has(terminal.parent)) families.set(terminal.parent, []);
      families.get(terminal.parent).push(terminal);
    }
    const agentByAddress = new Map(agentList.map(agent => [agent.address, agent]));
    const tree = (parent, lead = []) => (families.get(parent) ?? []).flatMap((terminal, i, members) => {
      const last = i === members.length - 1;
      const status = agentByAddress.get(terminal.address)?.status ?? helperState(terminal);
      const item = { terminal, status, lines: [...lead, last ? "└" : "├"] };
      return [item, ...tree(terminal.address, [...lead, last ? "" : "│"])];
    });
    const helpers = new Map(agentList.map(agent => [agent.address, tree(agent.address)]));
    const nested = new Set([...helpers.values()].flatMap(items => items.map(item => item.terminal.address)));
    for (const agent of agentList) helpers.get(agent.address).push(...(this.tree?.rows(agent) ?? []));
    this.helperGroups = new Map();
    for (const agent of agentList) {
      const members = helpers.get(agent.address) ?? [];
      if (!members.length || nested.has(agent.address)) continue;
      if (!this.helperGroups.has(agent.space)) this.helperGroups.set(agent.space, []);
      this.helperGroups.get(agent.space).push({ agent, members });
    }
    const rows = this.ordered(sp, ms);
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const draw = r => {
      const fill = markFill(t, colors[r.w.id]);
      const entries=collapsed ? [this.compact(r,t,fill)] : this.buildRows(r,t,fill,fromIndex,sp);
      if (r.w.id===this.preview) this.activeAt=before;
      else if (!this.preview && r.w.active) this.activeAt=before;
      before+=entries.length;
      return entries;
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const drawGroups=m=>{
      const groups=this.groups.get(m)??[];
      const items=[];
      for(const g of groups) {
        const shown=g.rows.filter(r=>this.shown.has(r.w.id));
        if(!g.manual && !shown.length) continue;
        const reveal=this.revealId && shown.some(r=>r.w.id===this.revealId && r.w.active && !r.pending);
        if(reveal) this.revealId=null;
        if(reveal && g.folded) prefs(g.id,{folded:false});
        const folded=g.folded && !reveal && !shown.some(r=>r.w.id===this.preview);
        if(!collapsed) {
          this.navGroups.push({id:g.id,machine:g.machine,manual:g.manual,name:g.name || g.label,spaces:shown.map(r=>r.w.id),auto:shown.map(r=>r.auto)});
          if(this.preview===g.id) this.activeAt=before;
          if(folded && !this.preview && shown.some(r=>r.w.active)) this.activeAt=before;
          items.push(this.category(t,g,folded));
          before++;
          if(folded) continue;
        }
        items.push(...shown.flatMap(draw));
      }
      return items;
    };
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      return drawGroups(null);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      if(this.revealId===active?.id && active && (active.machine??null)===m && this.folded.delete(m))
        this.save("machines.folded",[...this.folded]);
      const folded = this.folded.has(m) && !(target && (target.machine ?? null) === m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items=[cell(head),...guidance];
      before+=items.length;
      if(!folded) {
        if(mine.length || (!collapsed && this.groups.get(m)?.some(g=>g.manual))) items.push(...drawGroups(m));
        else {items.push(loading(m)?loadingRow(m):cell(empty)); before++;}
      }
      return items;
    });
  }

  tabInfo(w,tab) {
    const ps = this.byTab.get(tab.id) || [];
    const focus = ps.find(p=>p.focused) || ps.find(p=>p.pane===this.lastPane.get(tab.id)) || ps.find(p=>p.cwd) || ps[0];
    const git = p => this.git[JSON.stringify([w.machine ?? null, p?.cwd])];
    const g = git(focus);
    const contexts = [...new Set(ps.filter(p=>p.cwd).map(p=>{
      const meta = git(p);
      return meta ? meta.top + " · " + meta.branch : p.cwd;
    }))];
    // Keep the icon tied to this tab, even when another tab is selected.
    const harness = p => this.agentPrograms.get(p.pane) ?? (p.program?.agent ? p.program : null);
    const agent = (focus && harness(focus)) || ps.map(harness).find(a => a?.icon);
    return {tab,focus,g,contexts,agent,mixed:contexts.length>1 && ps.some(p=>git(p))};
  }

  buildRows(r,t,fill,from,sp) {
    const w=r.w, tabs=w.tabs.map(tab=>this.tabInfo(w,tab));
    const current=tabs.find(x=>x.tab.active) || tabs[0];
    const g=current?.focus?.cwd ? current.g : r.g;
    const groups=this.helperGroups.get(w.id) ?? [];
    const helpers=groups.reduce((count, group) => count + group.members.length, 0);
    const open=helpers>0 && this.open.has(w.id);
    const head=this.row({...r,g,open,primary:current ?? tabs[0],helpers},t,fill,from,sp);
    if (!open) return [head];
    return [head,...groups.flatMap((group,i)=>[
      this.helperParentRow(t,group.agent,group.members,i===groups.length-1),
      ...group.members.map(member=>this.helperRow(t,group.agent.address,member)),
    ])];
  }

  helperParentRow(t, agent, members, last) {
    const pic=programIcon(agent.program,14,t);
    const status=helperStatus([agent.status,...members.map(member=>member.status)]
      .reduce((top,next)=>helperUrgency(next)>helperUrgency(top)?next:top,null));
    const name=agent.program?.name || "Agent";
    const detail=clean(agent.title);
    return h_flex().id(`space-agent-${agent.address}`).h(27).pl(19).pr(7).gap(6).items_center().rounded(6)
      .cursor_pointer().hover(el=>el.bg(t.hover)).tooltip([name,detail].filter(Boolean).join(" · "))
      .on_click(()=>run("pane.focus",{pane:agent.pane}))
      .child(div().w(9).flex_none().text_color(t.dim).child(last?"└":"├"))
      .child(pic ?? svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium()
        .text_color(agent.focused?t.foreground:t.muted).child(name))
      .child(div().text_size(11).text_color(t.dim).child(String(members.length)))
      .child(helperMark(t,status));
  }

  helperRow(t, parent, member) {
    if (member.node) return internalRow(t,parent,member);
    const {terminal,status,lines}=member;
    const pic=programIcon(terminal.program,13,t);
    const active=terminal.address===this.focusedAgent;
    const name=terminal.name || terminal.template || terminal.program?.name || terminal.address;
    return h_flex().id(`space-helper-${parent}-${terminal.address}`).h(25).pl(31).pr(7).items_center().rounded(6)
      .when(active,el=>el.bg(t.selected)).hover(el=>el.bg(t.hover)).cursor_pointer()
      .tooltip([name,terminal.address].filter(Boolean).join(" · "))
      .on_click(()=>run(this.listedAgents.has(terminal.address)?"pane.focus":"terminal.peek",{terminal:terminal.address}))
      .children(lines.map(line=>div().self_start().mt(-4).w(8).h(16).mr(3).flex_none()
        .when(Boolean(line),el=>el.border_l(1.5).border_color(t.input))
        .when(line==="└" || line==="├",el=>el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic),el=>el.child(div().mr(6).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(active?t.foreground:t.muted).child(name))
      .child(helperMark(t,helperStatus(status)));
  }

  gitLine(w,g,tree,t) {
    const count=g.ahead==null?"":"↑"+g.ahead+" ↓"+g.behind;
    const wt=base(g.top);
    const label=g.linked && wt!==w.name && wt!==g.branch && wt.length+g.branch.length<20 ? "WT "+wt : "WT";
    const hint=[g.top,g.branch,g.ref ? "Compared with "+g.ref+(count?" · "+count:" · unavailable"):"No tracking branch"].join("\n");
    return h_flex().id("git-"+w.id).pl(tree?31:18).h(19).gap(5).items_center().text_size(11.5)
      .tooltip(hint).text_color(t.muted)
      .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(g.branch))
      .when(g.linked,el=>el.child(div().flex_none().text_size(10).rounded(4).px(4).bg(t.raised).text_color(t.accent).child(label)))
      .when(Boolean(count),el=>el.child(div().flex_none().text_size(11).text_color(g.behind?t.accent:t.muted).child(count)));
  }

  selectRoot(w) {
    if (w.tabs.length) run("tab.select", {id:w.tabs[0].id});
    else run("space.select", {id:w.id});
  }

  row({ w, i, g, tree, open, primary, helpers = 0 }, t, fill, fromIndex, sp) {
    const stop=(_e,cx)=>cx.stop_propagation();
    const group=this.groups.get(w.machine??null).find(g=>g.id===this.byId.get(w.id).group);
    const on = w.active;
    const selected = on && (!open || primary?.tab.active);
    const children = helpers;
    const status = primary?.tab.status;
    const icon = programIcon(primary?.agent,15,t);
    const hint = [...new Set([w.name,primary?.agent?.name,primary && label(primary.tab,primary.focus),...(primary?.contexts || [])].filter(Boolean))].join("\n");
    const emoji = EMOJI.exec(w.name)?.[0];
    const letters = lettersOn();
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(g ? 49 : 29)
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(selected, (el) => el.bg(t.selected))
      .when(this.preview===w.id, el=>el.bg(t.selected).border_1().border_color(t.accent))
      .when(!selected && this.preview!==w.id, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = sp.find(s => s.id === this.pressed);
        this.overGroup=null;
        const over = source && this.accepts(group) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        if(from && from!==w.id) return this.drop(group,w.id,cx);
        this.pressed=this.over=this.overGroup=this.dragGroup=null;
        if(from===w.id) this.selectRoot(w);
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(h_flex().h(25).pl(tree?13:0).items_center().gap(6)
        .child(children === 0 ? div().w(15).flex_none() : div().id("toggle-"+w.id).p(2).cursor_pointer()
          .on_mouse_down("left",stop).on_mouse_up("left",stop)
          .on_click((e,cx)=>{stop(e,cx);if(open)this.open.delete(w.id);else this.open.add(w.id);cx.notify();})
          .child(svg("mods/workspace-chrome/chevron-"+(open?"down":"right")+".svg").size(11).text_color(t.muted)))
        .when(tree,el=>el.child(svg("mods/workspace-chrome/branch.svg").size(13).text_color(t.accent)))
        .when(!tree && (!icon || letters || emoji),el=>el.child(letters ? letterMark(w.name,fill,16,10)
          : emoji ? div().child(emoji) : div().size(9).rounded(3).bg(fill)))
        .when(Boolean(icon),el=>el.child(icon))
        .child(div().min_w(0).flex_1().truncate().font_medium().tooltip(hint)
          .text_color(this.preview===w.id?t.accent:on?t.foreground:t.muted).child(emoji&&!tree?w.name.slice(emoji.length).trimStart():w.name))
        .when(primary?.mixed,el=>el.child(svg("mods/workspace-chrome/git-compare.svg").size(13).text_color(t.accent)))
        .when(status==="working",el=>el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)))
        .when(status==="blocked" || status==="done",el=>el.child(div().size(6).rounded(3).bg(t[status])))
        .when(children>0,el=>el.child(div().text_size(11).text_color(t.muted).tooltip("Active sub-agents").child(String(children)))))
      .when(Boolean(g),el=>el.child(this.gitLine(w,g,tree,t)));
  }

  compact({ w }, t, fill) {
    const agent = w.tabs.length ? this.tabInfo(w,w.tabs[0]).agent : null;
    const emoji = EMOJI.exec(w.name)?.[0];
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(this.preview===w.id, el=>el.bg(t.selected).border_1().border_color(t.accent))
      .when(!w.active && this.preview!==w.id, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => this.selectRoot(w))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip([w.name,agent?.name].filter(Boolean).join(" · "))
      .child(programIcon(agent,16,t) ?? (lettersOn() ? letterMark(w.name, fill, 18, 10.5)
        : emoji ? div().text_size(14).child(emoji)
        : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75)))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  rows(t, collapsed, sp) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name))) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    this.navGroups=[];
    const rows=this.grouped(t, collapsed, sp, ms, colors);
    const nav=JSON.stringify({layout:shared("layout"),groups:this.navGroups});
    if (!checking() && shared("personal.spaceGroups")!==nav)
      setShared("personal.spaceGroups",nav);
    return rows;
  }
}
