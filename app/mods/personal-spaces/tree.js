// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.
import { agents, exec, home, watchFolder, window } from "herdr";

export class Tree {
  data = {};

  constructor(cx) {
    this.refresh(cx);
    cx.timer.every(3000, c => { if (window()?.visible) this.refresh(c); });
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
    const ids = agents().map(a => a.address).filter(id => /^t[0-9a-z]+$/.test(id));
    if (!ids.length) { this.data = {}; return; }
    this.busy = true;
    cx.spawn(async c => {
      try {
        const r = await exec("/usr/bin/python3", ["-I", home() + "/.local/share/herdr-agent-tree/tracker.py", "snapshot", ...ids], {timeout:2500});
        if (r.code !== 0 || r.stdout === this.raw) return;
        this.raw = r.stdout;
        this.data = JSON.parse(r.stdout);
        c.notify();
      } catch { /* Keep native activity available. */ }
      finally {
        this.busy = false;
        if (this.again) { this.again = false; this.refresh(c); }
      }
    });
  }

  active(agent) {
    const data = this.data[agent.address];
    if (!data) return 0;
    const app = agent.app || agent.program?.key;
    if (data.provider !== (app === "claude-code" ? "claude" : app)) return 0;
    return [...Object.values(data.nodes ?? {}), ...Object.values(data.tasks ?? {})]
      .filter(item => item.status === "working").length;
  }
}
