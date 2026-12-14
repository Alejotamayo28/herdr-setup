// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.
import { shared, setShared, openOverlay, checking } from "herdr";

const KEY = "personal.spaceCategories";
export function state() {
  return {manual:{}, assigned:{}, prefs:{}, order:{}, ...(shared(KEY) ?? {})};
}
export function update(edit) {
  const data = state();
  edit(data);
  if (!checking()) setShared(KEY,data);
}
export function prefs(id, values) {
  update(d => { d.prefs[id] = {...d.prefs[id],...values}; });
}
export function assign(space, id) {
  update(d => {
    if (id && d.manual[id]) d.assigned[space] = id;
    else delete d.assigned[space];
    if (id) d.prefs[id] = {...d.prefs[id], folded:false};
  });
}
export function remove(id) {
  update(d => {
    delete d.manual[id];
    delete d.prefs[id];
    for (const [space,group] of Object.entries(d.assigned)) if(group===id) delete d.assigned[space];
    for (const key of Object.keys(d.order)) d.order[key]=d.order[key].filter(k=>k!==id);
  });
}
export function editor(machine, space=null, group=null) {
  openOverlay({mod:"personal-spaces",kind:"dialog",width:340,height:150,
    props:{menu:"edit-category",machine,space,group}});
}

export function groupRows(rows, machine, d) {
  const groups = new Map();
  const add = (id,label,manual=false) => {
    if (!groups.has(id)) groups.set(id,{id,machine,manual,label,rows:[],...d.prefs[id]});
    return groups.get(id);
  };
  const other = "other:"+JSON.stringify(machine);
  for (const row of rows) {
    const {w,g} = row;
    row.auto = g ? "repo:"+g.repo : other;
    const id = d.assigned[w.id];
    const group = d.manual[id]?.machine === machine
      ? add(id,d.manual[id].label,true)
      : add(row.auto,g?.name ?? "Uncategorized");
    row.group = group.id;
    group.rows.push(row);
  }
  for (const [id,m] of Object.entries(d.manual)) if(m.machine===machine) add(id,m.label,true);
  const order = d.order[JSON.stringify(machine)] ?? [];
  const rank = g => order.includes(g.id) ? order.indexOf(g.id) : g.id===other ? Infinity : order.length;
  for (const group of groups.values()) {
    const list = group.members;
    const position = r => list?.includes(r.w.id) ? list.indexOf(r.w.id) :
      (list?.length ?? 0) + Number(!group.manual && !!r.g?.linked);
    group.rows.sort((a,b)=>position(a)-position(b));
  }
  return [...groups.values()].sort((a,b)=>rank(a)-rank(b));
}
export function reorder(ids, source, target) {
  const from = ids.indexOf(source), to = ids.indexOf(target);
  if (from<0 || to<0 || from===to) return ids;
  ids.splice(to,0,...ids.splice(from,1));
  return ids;
}
