import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, exec, focused, hc, layout, notify, appHome, openOverlay, panes, props, run, settings, shared, setShared, spaces, theme } from "herdr";

const PREVIEW = "personal.spacePreview";
const CATEGORIES = "personal.spaceCategories";
const steps = {j:1,l:1,down:1,right:1,k:-1,h:-1,up:-1,left:-1};
const directions = { h: "left", j: "down", k: "up", l: "right" };
const commands = {
  "/": ["mod.open",{name:"shortcuts"}],
  c: ["tab.new"], r: ["tab.rename"], "shift-d": ["tab.close"],
  p: ["tab.prev"], n: ["tab.next"],
  "shift-c": ["space.new"], "shift-r": ["space.rename"], "shift-x": ["space.close"],
  h: ["pane.go", { direction: "left" }], j: ["pane.go", { direction: "down" }],
  k: ["pane.go", { direction: "up" }], l: ["pane.go", { direction: "right" }],
  enter: ["pane.split", { direction: "right" }],
  "shift-enter": ["pane.split", { direction: "down" }],
  x: ["pane.close"], z: ["pane.zoom"], b: ["layout.toggle", { id: "sidebar" }],
  d: ["window.close"], s: ["app.settings"], "?": ["app.help"],
  "shift-p": ["pane.rename"],
};

function pickerRows(all) {
  const raw=shared("personal.spaceGroups");
  const nav=typeof raw==="string" ? JSON.parse(raw) : raw;
  if (!nav?.groups?.length || nav.layout!==shared("layout")) return all;
  const sidebar=node=>node?.id==="sidebar" ? node : node?.children?.map(sidebar).find(Boolean);
  if (sidebar(layout())?.hidden) return all;
  const prefs=shared("personal.spaceCategories")?.prefs ?? {};
  const byId=new Map(all.map(s=>[s.id,s]));
  return nav.groups.flatMap(g=>{
    const folded=!!prefs[g.id]?.folded;
    const members=g.spaces.map(id=>byId.get(id)).filter(Boolean);
    const folder={...g,folderRow:true,folded,active:folded && members.some(s=>s.active)};
    return folded ? [folder] : [folder,...members];
  });
}

export default class Prefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.selection = null;
    this.resizing = false;
    if (props()?.pickerId) {
      this.highlight(props()?.pickerId,cx);
      this.monitor=cx.timer.every(150,()=>{
        if(!this.resume && !this.handle.is_focused()) closeOverlay(props().overlay);
      });
    }
  }

  highlight(id,cx) {
    this.selection=id;
    this.owner ??= Date.now() + "-" + props().overlay;
    setShared(PREVIEW,{id,owner:this.owner,at:Date.now()});
    cx.notify();
  }

  reorder(current,folders,delta,cx) {
    const group=current.folderRow ? current : folders.find(g=>g.spaces.includes(current.id));
    if (!group) return;
    const data=shared(CATEGORIES) ?? {};
    const ids=current.folderRow ? folders.filter(g=>g.machine===group.machine).map(g=>g.id) : [...group.spaces];
    const i=ids.indexOf(current.id), j=i+delta;
    if(i<0 || j<0 || j>=ids.length) return;
    [ids[i],ids[j]]=[ids[j],ids[i]];
    if(current.folderRow) {
      data.order={...data.order,[JSON.stringify(group.machine)]:ids};
    } else {
      const prefs={...data.prefs};
      prefs[group.id]={...prefs[group.id],members:ids};
      data.prefs=prefs;
    }
    setShared(CATEGORIES,data);
    this.highlight(current.id,cx);
  }

  moveKey(key,folders,cx) {
    const id=this.moving;
    const source=folders.find(g=>g.spaces.includes(id));
    if(!source || key==="escape") {
      this.moving=null;
      return this.highlight(id,cx);
    }
    const auto=source.auto?.[source.spaces.indexOf(id)];
    const targets=folders.filter(g=>g.machine===source.machine && g.id!==source.id && (g.manual || g.id===auto));
    // The last manually assigned member can leave its automatic group hidden.
    if(source.manual && auto && !targets.some(g=>g.id===auto))
      targets.push({id:auto,name:"Automatic"});
    if(!targets.length) {
      this.moving=null;
      notify({title:"Create a folder with C first",timeout:2000});
      return this.highlight(id,cx);
    }
    const i=targets.findIndex(g=>g.id===this.selection);
    if(key==="enter" && i>=0) {
      const target=targets[i];
      const data=shared(CATEGORIES) ?? {};
      const assigned={...data.assigned},prefs={...data.prefs};
      if(target.manual) assigned[id]=target.id;
      else delete assigned[id];
      prefs[target.id]={...prefs[target.id],folded:false};
      this.moving=null;
      setShared(CATEGORIES,{...data,assigned,prefs});
      return this.highlight(id,cx);
    }
    const step=steps[key];
    if(i>=0 && !step) return;
    const next=targets[i<0?0:(i+step+targets.length)%targets.length];
    this.destination=next.name;
    this.highlight(next.id,cx);
  }

  clearPreview() {
    if (this.selection && shared(PREVIEW)?.owner === this.owner) setShared(PREVIEW, null);
    this.selection = null;
  }

  async close() {
    this.monitor?.cancel();
    this.resume?.cancel();
    this.waitingG?.cancel();
    this.clearPreview();
  }

  async lazygit(close) {
    const focus = focused();
    const space = spaces().find(s => s.id === focus?.space);
    try {
      if (!space || !focus?.cwd) throw new Error("Focus a terminal in a Git repository.");
      const repo = await exec("env", ["LC_ALL=C", "git", "rev-parse", "--show-toplevel"],
        { cwd: focus.cwd, on: space.machine, timeout: 5000 });
      if (repo.code !== 0 && repo.stderr.includes("not a git repository")) {
        const { width, height } = globalThis.window.viewport_size();
        const zoom = settings().zoom;
        const badgeWidth = 168;
        close();
        openOverlay({
          mod: "copy-badge", kind: "window", frame: "none",
          props: { message: "Not in a Git repository", durationMs: 2500 },
          width: badgeWidth, height: 30,
          at: { x: Math.max(0, (width - badgeWidth * zoom) / 2), y: Math.max(0, height - 46 * zoom) },
        });
        return;
      }
      if (repo.code !== 0) throw new Error("No accessible Git repository in this pane.");
      const root = repo.stdout.replace(/\n$/, "");
      const machine = space.machine ? ["--on", space.machine] : [];
      const result = await hc(["run", "--json", "--bg", "--rm", "--no-parent",
        ...machine, "--cwd", root, "--", "lazygit"]);
      if (result.code !== 0) throw new Error("Could not start LazyGit in this repository.");
      const { address } = JSON.parse(result.stdout);
      if (!address) throw new Error("Missing LazyGit terminal address.");
      try {
        close();
        openOverlay({ kind: "dialog", modal: true, width: 0.94, height: 0.92,
          layout: { type: "block", content: { terminal: address } } });
      } catch (error) {
        run("terminal.kill", { terminal: address });
        throw error;
      }
    } catch (error) {
      notify({ title: "LazyGit", body: error.message, level: "warning" });
      close();
    }
  }

  key(e, cx) {
    cx.stop_propagation();
    const { control, alt, platform, shift } = e.modifiers;
    const close = () => {
      this.clearPreview();
      closeOverlay(props().overlay);
    };
    if (e.keystroke==="ctrl-shift-h" || e.key_char==="/") {
      close();
      run("mod.open",{name:"shortcuts"});
      return;
    }
    if (this.moving) {
      if (e.is_held && !steps[e.key]) return;
      if (!control && !alt && !platform)
        this.moveKey(e.key,pickerRows(spaces()).filter(r=>r.folderRow),cx);
      return;
    }
    if (e.key === "escape") return close();
    if (control || alt || platform) return close();
    const key = e.key_char === "?" || e.key === "?" ? "?" :
      (shift ? "shift-" : "") + e.key.toLowerCase();

    if (this.openingGit) return;
    if (!this.selection && !this.resizing && (this.waitingG || key === "g")) {
      if (e.is_held) return;
      if (this.waitingG) {
        this.waitingG.cancel();
        this.waitingG = null;
        if (key !== "g") return close();
        this.openingGit = true;
        cx.notify();
        this.lazygit(close);
        return;
      }
      this.waitingG = cx.timer.after(450, () => {
        this.waitingG = null;
        close();
        run("mod.open", { name: "picker" });
      });
      cx.notify();
      return;
    }

    // Preview without changing terminal focus until Enter.
    if (this.selection !== null || (!this.resizing && key === "w")) {
      const all = spaces();
      const list = pickerRows(all);
      if (!list.length) return close();
      const index = list.findIndex(s => this.selection === null ? s.active : s.id === this.selection);
      if (index < 0 && this.selection !== null) return close();
      const current=list[Math.max(0,index)];
      // A popup consumes Escape before JS. A focused window lets Move cancel
      // independently and leaves the picker open for the next command.
      if (!this.selection) {
        const {width}=globalThis.window.viewport_size(), z=settings().zoom;
        close();
        openOverlay({mod:"prefix",kind:"window",width:390,height:42,
          at:{x:Math.max(0,(width-390*z)/2),y:48*z},props:{pickerId:current.id}});
        return;
      }
      const folders=list.filter(row=>row.folderRow);
      if (key==="shift-j" || key==="shift-k")
        return this.reorder(current,folders,key==="shift-j"?1:-1,cx);
      if (key==="m") {
        if(current.folderRow || e.is_held) return;
        this.moving=current.id;
        return this.moveKey(key,folders,cx);
      }
      if (key === "r" || key === "c") {
        if (e.is_held || (key==="r" && !current.folderRow)) return;
        if(!folders.length) return notify({title:"Expand Spaces first",timeout:1800});
        const {id,name,machine,manual}=current;
        // Keep the picker and its highlighted folder beneath the rename dialog.
        setShared(PREVIEW,{id,owner:this.owner,at:Date.now(),editing:true});
        openOverlay({mod:"personal-spaces",kind:"dialog",width:340,height:150,
          props:{menu:"edit-category",machine:machine??null,group:key==="r"?{id,name,manual}:null,returnToPicker:this.owner}});
        this.resume=cx.timer.every(25,cx=>{
          const preview=shared(PREVIEW);
          if (preview?.owner===this.owner && preview.editing) return;
          this.resume.cancel();
          this.resume=null;
          if (preview?.owner===this.owner) {
            this.selection=preview.id;
            this.handle.focus();
            cx.notify();
          }
        });
        return;
      }
      if (key === "enter" && current.folderRow) {
        if (e.is_held) return;
        const data=shared("personal.spaceCategories") ?? {};
        const prefs={...data.prefs};
        prefs[current.id]={...prefs[current.id],folded:!current.folded};
        setShared("personal.spaceCategories",{...data,prefs});
        setShared(PREVIEW,{id:current.id,owner:this.owner,at:Date.now()});
        cx.notify();
        return;
      }
      if (key === "enter" || /^[1-9]$/.test(key)) {
        const space = key === "enter" ? current : all[Number(key)-1];
        close();
        if (space) {
          setShared("personal.spaceConfirmed",{id:space.id,at:Date.now()});
          run("space.select", { id: space.id });
        }
        return;
      }
      const step = key==="w"?0:steps[key];
      if (step === undefined) return close();
      return this.highlight(list[(Math.max(0,index)+step+list.length)%list.length].id,cx);
    }

    // Once resizing, never dispatch ordinary prefix commands (especially close).
    const direction = directions[e.key.toLowerCase()];
    if (this.resizing || (shift && direction)) {
      if (direction) {
        this.resizing = true;
        run("pane.resize", { direction, px: 40 });
        cx.notify();
      }
      return;
    }

    if (key === "q") {
      // Trigger the file watcher without rewriting JSON or restarting the app.
      const files = ["keys.json", "settings.json", "layouts/" + shared("layout") + ".json"];
      exec("touch", ["-c", ...files.map(file => appHome() + "/" + file)]).finally(close);
      return;
    }
    close();
    if (e.is_held) return;
    if (key === "tab" || key === "shift-tab") {
      const focus = focused();
      const list = panes().filter(p => p.tab === focus?.tab);
      const index = list.findIndex(p => p.pane === focus?.pane);
      if (index >= 0) run("pane.focus", { pane: list[(index + (shift ? -1 : 1) + list.length) % list.length].pane });
    } else if (key === "shift-g" && focused()?.space) {
      openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280,
        props: { space: focused().space, folder: focused().cwd, action: "new" } });
    } else if (key === "o") {
      const target = spaces().flatMap(s => s.tabs).find(t => t.status === "blocked");
      if (target) run("tab.select", { id: target.id });
    } else if (commands[key]) {
      const [command, args] = commands[key];
      run(command, args ?? {});
    }
  }

  render() {
    const t = theme();
    const space = this.selection && pickerRows(spaces()).find(s => s.id === this.selection);
    return h_flex().id("terminal-prefix").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down_out(()=>{if(props()?.pickerId && !this.resume) closeOverlay(props().overlay);})
      .size_full().items_center().px(12).gap(10).rounded(8).bg(t.popover).text_size(13)
      .child(div().text_color(t.accent).child(this.moving ? "MOVE" : this.resizing ? "RESIZE" : space ? "↑ H/K   ↓ J/L" : "Ctrl + Space"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
        .child(this.moving ? (spaces().find(s=>s.id===this.moving)?.name ?? "")+" → "+this.destination : this.openingGit ? "Opening LazyGit…" : this.waitingG ? "g  LazyGit    ·    Wait for Go to" : this.resizing ? "H ←    J ↓    K ↑    L →    ·    40 px" : space?.folderRow ? space.name : space ? space.index + " · " + space.name : "w  Spaces  ·  g  Go to  ·  gg  LazyGit"))
      .child(div().text_color(t.muted).child(this.moving ? "Enter Move · Esc Cancel" : space?.folderRow ? (space.folded ? "R Rename · Enter Expand" : "R Rename · Enter Collapse") : space ? "Enter / Esc" : "Esc"));
  }
}
