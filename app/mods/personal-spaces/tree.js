// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, exec, home, openOverlay, watchFolder, window } from "herdr";

export function duration(node) {
  if (!node.startedAt) return "";
  const s = Math.max(0, Math.floor(((node.finishedAt ?? Date.now()) - node.startedAt) / 1000));
  return s < 60 ? s + "s" : Math.floor(s/60) + "m " + s%60 + "s";
}

const states = { working: "Working", completed: "Completed", failed: "Failed",
  cancelled: "Cancelled", blocked: "Needs you", unknown: "Unknown" };
const provider = id => id === "claude" ? "Claude Code" : "Codex";

export function details(t, p, handle) {
  const n = p.node;
  const fields = [["Provider",provider(n.provider)],["Parent",n.parent],["Duration",duration(n)],["Model",n.model]];
  return v_flex().id("agent-details").track_focus(handle)
    .on_key_down((e,cx) => {
      if (e.key === "escape") { cx.stop_propagation(); closeOverlay(p.overlay); }
    })
    .size_full().p(14).gap(7).bg(t.popover).text_size(12.5).text_color(t.foreground)
    .child(h_flex().items_center().gap(8)
      .child(div().flex_1().min_w(0).truncate().font_semibold().tooltip(n.name).child(n.name))
      .child(div().id("close-agent").px(5).rounded(4).cursor_pointer().hover(s=>s.bg(t.hover))
        .tooltip("Close  Esc").on_click(()=>closeOverlay(p.overlay)).child("×")))
    .child(div().text_color(t.accent).child(states[n.status]))
    .when(Boolean(n.description), el => el.child(div().truncate().tooltip(n.description).child(n.description)))
    .children(fields.filter(([,v])=>v).map(([k,v])=> h_flex().gap(8)
      .child(div().w(68).text_color(t.muted).child(k))
      .child(div().flex_1().min_w(0).truncate().tooltip(v).child(v))));
}

export class Tree {
  data = {};
  constructor(cx) {
    this.refresh(cx);
    cx.timer.every(3000, c => { if (window()?.visible) this.refresh(c); });
    cx.timer.every(1000, c => {
      if (window()?.visible && Object.values(this.data).some(d => Object.values(d.nodes).some(n => n.status === "working"))) c.notify();
    });
    cx.spawn(async c => {
      try {
        for (;;) {
          await watchFolder(home() + "/.local/state/herdr-agent-tree/events");
          this.refresh(c);
        }
      } catch { /* The periodic refresh also handles missing directories. */ }
    });
  }

  refresh(cx) {
    if (this.busy) { this.again = true; return; }
    const ids = agents().map(a=>a.address).filter(id=>/^t[0-9a-z]+$/.test(id));
    if (!ids.length) { this.data = {}; return; }
    this.busy = true;
    cx.spawn(async c => {
      try {
        const r = await exec("/usr/bin/python3", ["-I",home()+"/.local/share/herdr-agent-tree/tracker.py","snapshot",...ids], {timeout:2500});
        if (r.code !== 0) return;
        this.data = JSON.parse(r.stdout);
        c.notify();
      } catch { /* Keep native rows available. */ }
      finally {
        this.busy = false;
        if (this.again) { this.again = false; this.refresh(c); }
      }
    });
  }

  rows(a) {
    const d = this.data[a.address];
    if (!d) return [];
    const app = a.app || a.program?.key;
    if (d.provider !== (app === "claude-code" ? "claude" : app)) return [];
    const children = new Map();
    for (const n of Object.values(d.nodes)) {
      const id = d.nodes[n.parentId] ? n.parentId : null;
      if (!children.has(id)) children.set(id, []);
      children.get(id).push(n);
    }
    const seen = new Set();
    const visit = (id, lines) => (children.get(id) || []).flatMap((n,i,all) => {
      if (seen.has(n.id)) return [];
      seen.add(n.id);
      const last = i === all.length - 1;
      const node = {...n, provider:d.provider, parent:d.nodes[id]?.name || a.title || provider(d.provider)};
      return [{node, lines:[...lines,last?"└":"├"], status:n.status},
        ...visit(n.id, [...lines,last?"":"│"])];
    });
    return visit(null, []);
  }
}

export function internalRow(t, parent, {node:n,lines}) {
  const symbol = {completed:"✓", failed:"×", cancelled:"⊘", blocked:"!", unknown:"?"};
  const color = {completed:t.done,failed:t.blocked,blocked:t.blocked}[n.status] || t.muted;
  const title = [n.name,n.nickname,n.description,states[n.status]].filter(Boolean).join(" · ");
  const height = 78 + [n.description,n.provider,n.parent,n.startedAt,n.model].filter(Boolean).length*24;
  return h_flex().id("internal-"+parent+"-"+n.id).h(26).pl(20).pr(8).gap(5).flex_none().items_center()
    .rounded(6).cursor_pointer().hover(s=>s.bg(t.hover)).tooltip(title)
    .on_click(()=>openOverlay({mod:"personal-spaces",kind:"popup",width:284,height,props:{node:n}}))
    .children(lines.slice(-4).map(line => div().w(9).flex_none().text_color(t.dim).child(line)))
    .child(n.status==="working" ? svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)
      : div().w(12).text_color(color).child(symbol[n.status] || "?"))
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).text_size(12).child(n.name))
    .child(div().flex_none().text_size(11).text_color(t.muted).child(duration(n)));
}
