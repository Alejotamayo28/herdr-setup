// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, layout, spaces, props, openOverlay, closeOverlay, window, run, checking } from "herdr";
import { findNode, rememberWidth, toggleSidebar, sidebarMode, expanded, hideSidebar, showSidebar, railWidth, resizeSidebar, sidebarWidthKey, DEFAULT_SIDEBAR_WIDTH } from "./sidebar.js";

function setPanel(id) {
  if (id) run("layout.select",{stack:"panel-body",child:id});
  run(id ? "layout.show":"layout.hide",{id:"panel"});
}

function panel(space,id) {
  if (space) localStorage.setItem("panel:"+space,id || "");
  setPanel(id);
}

export function sync(root) {
  if(checking()) return;
  const sidebar=findNode(root,"sidebar"), margin=findNode(root,"sheet-left-margin");
  const mode=sidebarMode(), last=localStorage.getItem("sidebar-mode");
  if(sidebar) {
    rememberWidth(root,sidebar);
    if(margin && !!margin.hidden===!!sidebar.hidden)
      run(sidebar.hidden?"layout.show":"layout.hide",{id:margin.id});
    if(last!==mode) {
      localStorage.setItem("sidebar-mode",mode);
      if(mode==="rail" && last==="hide" && sidebar.hidden) {resizeSidebar(railWidth());showSidebar();}
      if(mode==="hide" && !expanded(sidebar.size?.px)) {
        if(!sidebar.hidden) hideSidebar();
        resizeSidebar(shared(sidebarWidthKey()) || DEFAULT_SIDEBAR_WIDTH);
      }
    }
  }
  const space=spaces().find(s=>s.active)?.id;
  if(!space) return;
  const prior=localStorage.getItem("current-space");
  const shown=findNode(root,"panel")?.hidden?"":findNode(root,"panel-body")?.active || "";
  if(prior!==space) {
    localStorage.setItem("current-space",space);
    const saved=localStorage.getItem("panel:"+space);
    const want=(shared("workspace.panels")??["files","changes"]).includes(saved)?saved:"";
    if(prior && shown!==want) {setPanel(want);return;}
  }
  if(localStorage.getItem("panel:"+space)!==shown) localStorage.setItem("panel:"+space,shown);
}

function actions(root,p) {
  const items=[];
  if(findNode(root,"sidebar")?.hidden) items.push(["Show sidebar","mods/workspace-chrome/sidebar.svg",toggleSidebar]);
  items.push(["Shortcuts","mods/shortcuts-button/keyboard.svg",()=>run("mod.open",{name:"shortcuts"})]);
  const enabled=shared("workspace.panels")??["files","changes"];
  for(const [id,name,icon] of [["files","Files","mods/files/file.svg"],["changes","Changes","mods/changes/changes.svg"]]) {
    if(!enabled.includes(id)) continue;
    const on=!findNode(root,"panel")?.hidden && findNode(root,"panel-body")?.active===id;
    items.push([name,icon,()=>panel(spaces().find(s=>s.active)?.id,on?null:id),on]);
  }
  if(window()?.buttons) for(const [name,icon,cmd] of [["Minimize","min","minimize"],["Maximize","max","maximize"],["Close window","close","close"]])
    items.push([name,"mods/tabs/win-"+icon+".svg",()=>run("window."+cmd)]);
  if (p && p.narrow) {
    for (const [name,icon,command,extra] of [
      ["Split right","split-right","pane.split",{direction:"right"}],
      ["Split down","split-down","pane.split",{direction:"down"}],
      ["Toggle zoom","zoom","pane.zoom",{}],
      ["Close pane","close","pane.close",{}]
    ]) items.push([name,"mods/pane/"+icon+".svg",()=>run(command,{pane:p.pane,...extra})]);
  }
  return items;
}

export function controls(t,root,p,width) {
  const target={pane:p.pane,narrow:width<=310};
  const items=actions(root,target);
  const compact=width<350+items.length*30;
  const more=()=>openOverlay({mod:"personal-pane",kind:"popup",width:200,height:12+29*items.length,props:{tools:target}});
  const visible=compact&&items.length>1 ? [["More actions","mods/workspace-chrome/layers.svg",more]]:items;
  return h_flex().items_center().flex_none().gap(3).children(visible.map(([name,path,act,on])=>{
    const label=name==="Shortcuts" && !compact;
    return h_flex().id("tools-"+name).h(25).px(label?9:5).rounded(6).gap(6).items_center().cursor_pointer()
      .when(on||label,el=>el.bg(on?t.selected:t.raised)).hover(s=>s.bg(t.hover)).tooltip(name)
      .on_click((e,cx)=>{cx.stop_propagation();act();})
      .child(svg(path).size(15).text_color(t.accent))
      .when(label,el=>el.text_size(12).text_color(t.foreground).child(name));
  }));
}

export function menu(t) {
  return v_flex().size_full().bg(t.popover).p(6).children(actions(layout(),props().tools).map(([name,path,act])=>
    h_flex().id("item-"+name).h(29).px(8).gap(8).items_center().text_color(t.foreground).text_size(13)
      .rounded(6).hover(s=>s.bg(t.hover)).cursor_pointer()
      .on_click(()=>{closeOverlay(props().overlay);act();}).child(svg(path).size(14)).child(name)));
}
