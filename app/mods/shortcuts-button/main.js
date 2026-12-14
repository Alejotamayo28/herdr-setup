import { SelectionFeedback } from "./selection.js";
import { View, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, theme } from "herdr";

export default class ShortcutsButton extends View {
  feedback = new SelectionFeedback();

  render() {
    const t = theme();
    return h_flex().size_full().items_center()
      .on_mouse_down_out(e => this.feedback.press(e))
      .on_window_mouse_move((e, cx) => this.feedback.move(e, cx))
      .on_window_mouse_up("left", (e, cx) => this.feedback.release(e, cx))
      .child(
        h_flex().id("show-shortcuts").h(28).px(10).gap(7).items_center().rounded(7)
          .bg(t.raised).hover(s => s.bg(t.hover)).cursor_pointer()
          .text_size(12.5).font_medium().text_color(t.foreground)
          .accessibility_label("Shortcuts").tooltip("Shortcuts   Ctrl + Shift + H")
          .on_click(() => run("mod.open", { name: "shortcuts" }))
          .child(svg("mods/shortcuts-button/keyboard.svg").size(16).text_color(t.accent)).child("Shortcuts")
    );
  }
}
