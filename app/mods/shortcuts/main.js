import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, theme } from "herdr";

// Each pair follows the order of the actions in its label.
const left = [
  ["Tabs", [
    ["New / Rename", "C", "R"],
    ["Previous / Next", "P", "N"],
    ["Close tab", "Shift D"],
    ["Shortcuts / Herdr help", "/", "?"],
  ]],
  ["Spaces", [
    ["New / Rename", "Shift C", "Shift R"],
    ["Close space", "Shift X"],
    ["Space picker", "W"],
    ["Go to", "G"],
    ["LazyGit · active pane", "G G"],
    ["Needs attention", "O"],
    ["New worktree", "Shift G"],
  ]],
];
const right = [
  ["Panes", [
    ["Focus  ← ↓ ↑ →", "H", "J", "K", "L"],
    ["Resize  ← ↓ ↑ →", "Shift + H / J / K / L"],
    ["Split right", "Enter"],
    ["Split down", "Shift Enter"],
    ["Cycle panes", "Tab", "Shift Tab"],
    ["Zoom / Close", "Z", "X"],
    ["Rename pane", "Shift P"],
  ]],
  ["Window", [
    ["Toggle sidebar", "B"],
    ["Settings / Reload", "S", "Q"],
    ["Detach", "D"],
  ]],
];

export default class Shortcuts extends View {
  init(_, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme();
    const close = () => closeOverlay(props().overlay);
    const key = label => div().flex_none().rounded(5).px(6).py(2).bg(t.raised)
      .border_1().border_color(t.border).text_color(t.foreground).text_size(11.5).font_medium().child(label);
    const row = ([label, ...keys]) => h_flex().h(24).flex_none().gap(4).items_center()
      .child(div().flex_1().min_w(0).truncate().child(label)).children(keys.map(key));
    const heading = title => div().text_color(t.accent).font_semibold().text_size(13).child(title);
    const column = sections => v_flex().flex_1().min_w(0).gap(11)
      .children(sections.map(([title, rows]) => v_flex().gap(2).child(heading(title)).children(rows.map(row))));
    return v_flex().id("shortcuts").track_focus(this.handle).size_full().min_h(0)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); close(); }
      })
      .bg(t.popover).rounded(12).p(18).gap(10).text_color(t.foreground).text_size(12.5)
      .child(h_flex().items_center().gap(8).flex_none()
        .child(div().flex_1().text_size(18).font_semibold().child("Shortcuts"))
        .child(key("Ctrl + Shift + H"))
        .child(div().id("close-shortcuts").cursor_pointer().rounded(5).px(7).text_size(18)
          .accessibility_label("Close shortcuts").tooltip("Close  Esc").hover(s => s.bg(t.hover))
          .on_click(close).child("×")))
      .child(h_flex().flex_none().items_center().gap(7).child(key("Ctrl + Space"))
        .child(div().text_color(t.muted).child("Release, then press a shortcut in the groups below.")))
      .child(v_flex().id("shortcuts-list").flex_1().min_h(0).overflow_y_scrollbar().gap(6)
        .child(h_flex().flex_none().gap(26).child(column(left)).child(column(right)))
        .child(div().flex_none().text_color(t.muted).child("Resize mode   ·   Keep pressing H / J / K / L without Shift. Esc exits."))
        .child(div().h(1).flex_none().bg(t.border))
        .child(h_flex().flex_none().gap(8).items_center().child(heading("Space picker")).child(key("Ctrl + Space")).child(key("W")))
        .child(h_flex().flex_none().gap(26)
          .child(v_flex().flex_1().child(row(["Navigate", "H J K L"])).child(row(["New / Rename folder","C","R"]))
            .child(row(["Toggle folder / Open space","Enter"])))
          .child(v_flex().flex_1().child(row(["Move space","M","H J K L","Enter"]))
            .child(row(["Reorder folder or space","Shift + J / K"])).child(row(["Cancel move / Exit picker","Esc"]))))
        .child(div().h(1).flex_none().bg(t.border))
        .child(heading("Direct shortcuts"))
        .child(h_flex().flex_none().gap(26)
          .child(v_flex().flex_1().child(row(["Select tab", "Alt + 1–9"])).child(row(["Switch space", "Alt + ↑ / ↓"])))
          .child(v_flex().flex_1().child(row(["Select space", "Ctrl + 1–9"])).child(row(["Shortcuts", "Ctrl + Shift + H"]))))
        .child(div().flex_none().text_color(t.muted).child("Drag to select text in Codex. Release to copy.")))
  }
}
