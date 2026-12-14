// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.
import { exec, focused, notify, openOverlay, panes, run, settings } from "herdr";

// Only the exit code leaves the helper. Never put clipboard text in mod state or logs.
async function matchesPrimary() {
  const result = await exec("/usr/bin/python3", ["-I", "-c", `
import subprocess as sp
def read(*options):
    return sp.run(["/usr/bin/wl-paste", "-n", "--type", "text", *options],
                  stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=1, check=True).stdout
primary = read("--primary")
raise SystemExit(0 if primary and primary == read() else 1)
`], { timeout: 2500 });
  return result.code === 0;
}

function selection() {
  const f = focused();
  return f?.terminal && f.selection ? JSON.stringify([f.terminal, f.selection]) : null;
}

function showCopied() {
  const { width, height } = globalThis.window.viewport_size();
  const zoom = settings().zoom;
  openOverlay({
    mod: "copy-badge", kind: "window", frame: "none",
    width: 92, height: 30,
    at: { x: Math.max(0, (width - 92 * zoom) / 2), y: Math.max(0, height - 46 * zoom) },
  });
}

// Codex handles its own drag and writes the clipboard on release.
// Compare fingerprints only for a drag in the chat. Never store the text.
function clipboardMark(cx) {
  const text = cx.read_from_clipboard();
  if (!text) return null;
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return text.length + ":" + hash;
}

export class SelectionFeedback {
  generation = 0;

  press(e) {
    if (e.button !== "left") return;
    this.generation++;
    this.chat = null;
    this.moved = false;
    this.start = e.position;
    this.before = selection();
  }

  move(e, cx) {
    if (!this.start || this.moved || e.pressed_button !== "left" || e.modifiers.shift) return;
    this.moved = true;
    const pane = panes().find(p => p.focused);
    if (pane?.app === "codex" || pane?.program?.key === "codex") {
      this.chat = { terminal: focused()?.terminal, mark: clipboardMark(cx) };
    }
  }

  release(e, cx) {
    const start = this.start;
    this.start = null;
    if (!start) return;
    const drag = Math.abs(e.position.x - start.x) + Math.abs(e.position.y - start.y) > 3;
    if (!drag && e.click_count < 2 && !e.modifiers.shift) return;
    const generation = this.generation;
    const chat = this.chat;
    this.chat = null;
    // Let Herdr finish mouse-up and publish the native Wayland selection.
    cx.timer.after(65, cx => {
      if (generation !== this.generation) return;
      const target = selection();
      if (!target) {
        if (drag && chat?.terminal && chat.terminal === focused()?.terminal) {
          const check = (cx, attempts) => {
            if (generation !== this.generation || focused()?.terminal !== chat.terminal) return;
            const mark = clipboardMark(cx);
            if (mark && mark !== chat.mark) showCopied();
            else if (attempts) cx.timer.after(120, cx => check(cx, attempts - 1));
          };
          check(cx, 3);
        }
        return;
      }
      if (target === this.before && e.click_count < 2) return;
      const current = () => generation === this.generation && target === selection();
      cx.spawn(async () => {
        let copied = false;
        try {
          copied = await matchesPrimary();
          if (!copied && current()) {
            run("terminal.copy");
            copied = await matchesPrimary();
          }
        } catch {
          // Missing Wayland tools must not interfere with native selection.
        }
        if (generation !== this.generation) return;
        if (copied) showCopied();
        else notify({ title: "Copy not verified", body: "Try Ctrl + Shift + C", level: "warning", timeout: 2400 });
      });
    });
  }
}
