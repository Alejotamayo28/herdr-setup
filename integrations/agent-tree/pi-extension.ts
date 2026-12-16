// installed by herdr-setup agent tree
// Reports only Pi session references; tracker.py reads sanitized subagent metadata.
// @ts-nocheck

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";

const paneId = process.env.HERDR_PANE_ID;
const enabled = process.env.HERDR_ENV === "1" && /^t[0-9a-z]+$/.test(paneId ?? "");
const tracker = path.join(os.homedir(), ".local/share/herdr-agent-tree/tracker.py");
const backgroundTask = path.join(os.homedir(), ".local/share/herdr-agent-tree/background_task.py");

function sessionRef(ctx) {
  try {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    const sessionPath = ctx?.sessionManager?.getSessionFile?.();
    if (typeof sessionId !== "string" || !sessionId || typeof sessionPath !== "string") return;
    if (!path.isAbsolute(sessionPath)) return;
    const customRoot = ctx?.sessionManager?.getCustomSessionDir?.();
    const sessionRoot = typeof customRoot === "string" && path.isAbsolute(customRoot)
      ? customRoot
      : path.dirname(path.dirname(sessionPath));
    return { session_id: sessionId, session_path: sessionPath, session_root: sessionRoot };
  } catch {
    return;
  }
}

function runHelper(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/python3", ["-I", backgroundTask, ...args], {env:process.env,stdio:["pipe","pipe","pipe"]});
    let stdout="", stderr="";
    child.stdout.on("data", chunk => { if (stdout.length < 1048576) stdout += chunk; });
    child.stderr.on("data", chunk => { if (stderr.length < 1048576) stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve(stdout) : reject(new Error(stderr || `helper exited ${code}`)));
    child.stdin.end(input ? JSON.stringify(input) : undefined);
  });
}

function liveId(sessionId, toolCallId) {
  return "pilive_" + createHash("sha256").update(sessionId + "|" + toolCallId).digest("hex").slice(0, 16);
}

function report(kind, ctx, turnId, extra = {}) {
  if (!enabled) return;
  const ref = sessionRef(ctx);
  if (!ref) return;
  try {
    const child = spawn("/usr/bin/python3", ["-I", tracker, "pi"], {
      env: process.env,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.end(JSON.stringify({
      hook_event_name: kind,
      ...ref,
      ...(turnId ? { turn_id: turnId } : {}),
      ...extra,
    }));
    const timer = setTimeout(() => child.kill(), 2000);
    timer.unref?.();
    child.once("close", () => clearTimeout(timer));
    child.unref();
  } catch {
    // Diagnostic integration: never interrupt Pi.
  }
}

export default function (pi) {
  if (!enabled) return;
  let rootSession = false;

  pi.registerTool({
    name:"background_shell", label:"Background Shell",
    description:"Start a managed long-running shell command and return immediately with a task ID.",
    promptSnippet:"Start a managed background shell command",
    promptGuidelines:["Use background_shell for long-running commands that must continue after the tool returns; never append & or use nohup/disown with bash."],
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true},
    parameters:Type.Object({command:Type.String({minLength:1}),description:Type.Optional(Type.String()),cwd:Type.Optional(Type.String())}),
    async execute(_id, params, _signal, _update, ctx) {
      const ref=sessionRef(ctx); if(!ref) throw new Error("No persistent Pi session is available");
      const result=JSON.parse(await runHelper(["launch"],{sessionId:ref.session_id,command:params.command,description:params.description,cwd:params.cwd||ctx?.cwd||process.cwd()}));
      return {content:[{type:"text",text:`Background shell started: ${result.taskId}`}],details:result};
    },
  });

  pi.registerTool({
    name:"background_shell_stop", label:"Stop Background Shell",
    description:"Stop a managed background shell task created by background_shell.",
    promptSnippet:"Stop a managed background shell task",
    promptGuidelines:["Use background_shell_stop only with a task ID returned by background_shell."],
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
    parameters:Type.Object({task_id:Type.String({pattern:"^[a-zA-Z0-9_-]{1,160}$"})}),
    async execute(_id, params, _signal, _update, ctx) {
      const ref=sessionRef(ctx); if(!ref) throw new Error("No persistent Pi session is available");
      const result=JSON.parse(await runHelper(["stop",ref.session_id,params.task_id]));
      return {content:[{type:"text",text:`Background shell ${result.taskId}: ${result.status}`}],details:result};
    },
  });

  pi.on("session_start", (_event, ctx) => {
    // Subagents run headless; only the visible root TUI owns the Herdr pane.
    if (ctx?.mode !== "tui") return;
    rootSession = true;
    report("SessionStart", ctx);
  });

  pi.on("before_agent_start", (_event, ctx) => {
    if (!rootSession) return;
    report("UserPromptSubmit", ctx, String(Date.now()));
  });

  pi.on("tool_execution_start", (event, ctx) => {
    if (!rootSession || event?.toolName !== "Agent") return;
    const ref = sessionRef(ctx);
    if (!ref || typeof event.toolCallId !== "string") return;
    const args = event.args ?? {};
    report("PiSubagentStart", ctx, undefined, {
      activity_id: liveId(ref.session_id, event.toolCallId),
      tool_call_id: event.toolCallId,
      agent_type: typeof args.subagent_type === "string" ? args.subagent_type : "Agent",
      description: typeof args.description === "string" ? args.description : "",
      started_at: Date.now(),
    });
  });

  pi.on("tool_execution_end", (event, ctx) => {
    if (!rootSession || event?.toolName !== "Agent") return;
    const ref = sessionRef(ctx);
    if (!ref || typeof event.toolCallId !== "string") return;
    const details = event.result?.details ?? {};
    const raw = details.status;
    const status = event.isError ? "failed"
      : raw === "background" || raw === "running" ? "working"
      : raw === "stopped" ? "cancelled"
      : "completed";
    report("PiSubagentStop", ctx, undefined, {
      activity_id: liveId(ref.session_id, event.toolCallId),
      tool_call_id: event.toolCallId,
      agent_id: typeof details.agentId === "string" ? details.agentId : undefined,
      agent_type: typeof details.subagentType === "string" ? details.subagentType : "Agent",
      description: typeof details.description === "string" ? details.description : "",
      activity_status: status,
      finished_at: status === "working" ? undefined : Date.now(),
    });
  });

  pi.on("agent_start", (_event, ctx) => {
    if (!rootSession) return;
    // Refresh the session binding after reloads or extension-driven runs.
    report("SessionStart", ctx);
  });

  pi.on("session_shutdown", (event, ctx) => {
    if (!rootSession) return;
    // Replacement sessions emit shutdown/start in separate extension instances;
    // deleting only on quit avoids a cross-process ordering race.
    if (event?.reason === "quit") report("SessionEnd", ctx);
    rootSession = false;
  });
}
