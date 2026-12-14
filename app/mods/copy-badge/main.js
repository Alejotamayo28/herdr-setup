import { View } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, props, theme } from "herdr";

export default class CopyBadge extends View {
  init(_, cx) {
    const id = props()?.overlay;
    if (id) cx.timer.after(props()?.durationMs ?? 1250, () => closeOverlay(id));
  }

  render() {
    const t = theme();
    return h_flex().h(30).px(12).items_center().justify_center().rounded(15)
      .bg(t.solid).text_color(t.solid_foreground).font_medium().text_size(13)
      .child(props()?.message ?? "Text copied");
  }
}
