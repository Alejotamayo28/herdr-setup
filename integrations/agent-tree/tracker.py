"""Local Herdr event receiver and read-only snapshot builder."""
import fcntl, json, os, re, shlex, sqlite3, sys, tempfile, time
from datetime import datetime
from pathlib import Path
from contextlib import suppress

HOME = Path.home()
STATE = HOME / ".local/state/herdr-agent-tree"
EVENTS = STATE / "events"
FINAL = {"completed", "failed", "cancelled"}
RETENTION_MS = {"completed": 30_000, "cancelled": 30_000, "failed": 300_000}


def now():
    return time.time_ns() // 1_000_000


def clean(value, limit=120):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def valid(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", value))


def load(path):
    try:
        return json.loads(path.read_text())
    except (ValueError, OSError):
        return {}


def save(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(data, f)
    os.replace(f.name, path)


def node(aid, name, start, turn):
    return dict(id=aid, name=name or "Agent", parentId=None, turnId=turn,
                startedAt=start, status="working", finishedAt=None)


def task(tid, name, start, turn):
    return dict(id=tid, kind="shell", name=name or "shell", parentId=None, turnId=turn,
                cwd=None, startedAt=start, status="working", finishedAt=None,
                exitCode=None, hasOutput=False)


SENSITIVE = re.compile(r"(?i)(token|password|passwd|secret|api[_-]?key|authorization|credential)")


def redact_command(value):
    value = clean(value, 4000)
    value = re.sub(r"(?i)([a-z][a-z0-9+.-]*://[^:/\s]+:)[^@\s]+@", r"\1***@", value)
    value = re.sub(r"(?i)(bearer\s+)[^\s'\"]+", r"\1***", value)
    try:
        parts = shlex.split(value)
    except ValueError:
        parts = value.split()
    safe, hide_next = [], False
    for part in parts:
        if hide_next:
            safe.append("***")
            hide_next = False
            continue
        key = part.split("=", 1)[0].lstrip("-")
        if part in ("-u", "--user"):
            safe.append(part); hide_next = True
        elif SENSITIVE.search(key):
            if "=" in part:
                safe.append(part.split("=", 1)[0] + "=***")
            else:
                safe.append(part if part.startswith("-") else "***")
                hide_next = True
        elif SENSITIVE.search(part):
            safe.append(part.split("=", 1)[0] + "=***" if "=" in part else "***")
            hide_next = ":" in part
        else:
            safe.append(part)
    return " ".join(safe)[:4000]


def command_name(value):
    if isinstance(value, str):
        chained = re.match(r"^\s*cd\s+(?:\"[^\"]+\"|'[^']+'|[^&]+?)\s*&&\s*(.+)$", value, re.S)
        if chained:
            return command_name(chained.group(1))
    try:
        parts = shlex.split(redact_command(value))
    except ValueError:
        parts = redact_command(value).split()
    while parts and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", parts[0]):
        parts.pop(0)
    if not parts:
        return "shell"
    exe = Path(parts[0]).name
    if exe in ("bash", "sh", "zsh") and len(parts) >= 3 and parts[1] in ("-c", "-lc"):
        return command_name(parts[2])
    visible = [exe]
    safe_words = {"npm": 3, "pnpm": 3, "yarn": 3, "bun": 3, "npx": 3, "next": 2,
                  "cargo": 2, "go": 2, "pytest": 1, "make": 2}
    remaining = safe_words.get(exe, 0)
    i = 1
    while i < len(parts) and remaining:
        part = parts[i]
        if part in ("-p", "--port") and i + 1 < len(parts) and parts[i + 1].isdigit():
            visible.extend([part, parts[i + 1]]); i += 2; continue
        if part.startswith("-") or not re.fullmatch(r"[A-Za-z0-9_.:@/-]+", part) or "/" in part:
            break
        visible.append(part); remaining -= 1; i += 1
    return clean(" ".join(visible), 120) or "shell"


def command_cwd(command, fallback=""):
    if isinstance(command, str):
        match = re.match(r"^\s*cd\s+(?:\"([^\"]+)\"|'([^']+)'|([^&]+?))\s*&&", command, re.S)
        if match:
            return clean(next((x for x in match.groups() if x), "").strip(), 400) or clean(fallback, 400)
    return clean(fallback, 400)


def task_name(command, description=""):
    name = command_name(command)
    return clean(description, 120) if name in {"shell", "for", "while", "if", "case", "function"} and clean(description, 120) else name


def working_tree(nodes):
    keep = {aid for aid, value in nodes.items() if value.get("status") == "working"}
    pending = list(keep)
    while pending:
        parent = nodes.get(pending.pop(), {}).get("parentId")
        if parent in nodes and parent not in keep:
            keep.add(parent)
            pending.append(parent)
    return {aid: value for aid, value in nodes.items() if aid in keep}


def retained_nodes(nodes, stamp=None):
    stamp = now() if stamp is None else stamp
    active = set(working_tree(nodes))
    kept = {}
    for aid, value in nodes.items():
        status = value.get("status")
        if aid in active or status not in FINAL:
            kept[aid] = value
            continue
        finished = value.get("finishedAt") or value.get("startedAt")
        ttl = RETENTION_MS.get(status, 0)
        if isinstance(finished, int) and stamp - finished <= ttl:
            kept[aid] = value
    return kept


def retained_tasks(tasks, stamp=None):
    return retained_nodes(tasks, stamp)


def terminal_id(provider):
    if provider == "pi":
        if os.getenv("HERDR_ENV") != "1":
            return ""
        return os.getenv("HERDR_PANE_ID", "")
    if not os.getenv("HC_SCOPE"):
        return ""
    return os.getenv("HC_TERMINAL_ID", "")


def provider_base(provider):
    if provider == "codex":
        return Path(os.getenv("CODEX_HOME") or HOME / ".codex").resolve()
    if provider == "claude":
        return Path(os.getenv("CLAUDE_CONFIG_DIR") or HOME / ".claude").resolve()
    if provider == "pi":
        return Path(os.getenv("PI_CODING_AGENT_DIR") or HOME / ".pi/agent").resolve()
    raise ValueError("unsupported provider")


def scan(data):
    base = Path(data["base"])
    if data["provider"] == "codex":
        codex(data, base)
    elif data["provider"] == "claude":
        claude(data, base)
    elif data["provider"] == "pi":
        pi(data, base)


def receive(provider, event):
    terminal = terminal_id(provider)
    if not re.fullmatch(r"t[0-9a-z]+", terminal):
        return
    sid, aid = event.get("session_id"), event.get("agent_id")
    kind = event.get("hook_event_name")
    if not valid(sid) or provider not in ("codex", "claude", "pi"):
        return
    stamp = now()
    EVENTS.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = EVENTS / (terminal + ".json")
    with (STATE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = load(path)
        same = data.get("sessionId") == sid and data.get("provider") == provider
        if kind in ("SessionStart", "UserPromptSubmit") and not aid:
            if not same:
                base = provider_base(provider)
                if provider != "pi" and not base.is_relative_to(HOME):
                    return
                data = dict(terminalId=terminal, provider=provider, sessionId=sid,
                            base=str(base), since=stamp, turnId=str(stamp), nodes={}, tasks={})
            data.setdefault("nodes", {})
            data.setdefault("tasks", {})
            if provider == "pi":
                session = event.get("session_path")
                if isinstance(session, str):
                    p = Path(session).resolve()
                    reported_root = event.get("session_root")
                    configured = Path(os.getenv("PI_CODING_AGENT_SESSION_DIR") or Path(data["base"]) / "sessions").resolve()
                    session_root = Path(reported_root).resolve() if isinstance(reported_root, str) else configured
                    if p.is_file() and p.is_relative_to(session_root):
                        data.update(sessionPath=str(p), sessionRoot=str(session_root))
            if kind == "UserPromptSubmit":
                turn = event.get("turn_id") or str(stamp)
                if data["turnId"] != turn:
                    data.update(since=stamp, turnId=turn)
                    with suppress(OSError, sqlite3.Error, ValueError, KeyError, TypeError):
                        scan(data)
                    data["nodes"] = retained_nodes(data["nodes"], stamp)
                    data["tasks"] = retained_tasks(data["tasks"], stamp)
                    if provider == "pi":
                        data["piChildren"] = {k: v for k, v in data.get("piChildren", {}).items()
                                              if k in data["nodes"]}
            if provider == "claude" and event.get("transcript_path"):
                p = Path(event["transcript_path"]).resolve()
                if p.is_relative_to(Path(data["base"]) / "projects") and p.stem == sid:
                    data["transcriptPath"] = str(p)
                    data["dir"] = str(p.with_suffix("") / "subagents")
        elif not same:
            return
        elif kind == "SessionEnd" and not aid:
            path.unlink(missing_ok=True)
            return
        elif provider == "pi" and kind in ("PiSubagentStart", "PiSubagentStop"):
            live_id = event.get("activity_id")
            if not valid(live_id):
                return
            nodes = data["nodes"]
            live = nodes.get(live_id)
            if kind == "PiSubagentStart":
                started = event.get("started_at") if isinstance(event.get("started_at"), int) else stamp
                n = live or node(live_id, clean(event.get("agent_type")), started, data["turnId"])
                n.update(name=clean(event.get("agent_type")) or "Agent",
                         description=clean(event.get("description"), 180), status="working", finishedAt=None)
                nodes[live_id] = n
                tool = event.get("tool_call_id")
                if isinstance(tool, str):
                    data.setdefault("piLive", {})[tool] = live_id
            else:
                real_id = event.get("agent_id")
                status = event.get("activity_status")
                status = status if status in FINAL | {"working", "unknown"} else "unknown"
                source = live or node(live_id, clean(event.get("agent_type")), stamp, data["turnId"])
                if valid(real_id):
                    nodes.pop(live_id, None)
                    n = nodes.get(real_id) or node(real_id, source.get("name"), source.get("startedAt"), data["turnId"])
                    n.update(name=clean(event.get("agent_type")) or source.get("name") or "Agent",
                             description=clean(event.get("description"), 180) or source.get("description", ""),
                             status=status, finishedAt=None if status == "working" else event.get("finished_at") or stamp)
                    nodes[real_id] = n
                    data.setdefault("piLinks", {})[real_id] = live_id
                elif live:
                    live.update(status=status, finishedAt=None if status == "working" else event.get("finished_at") or stamp)
        elif kind in ("SubagentStart", "SubagentStop") and valid(aid):
            nodes = data["nodes"]
            if kind == "SubagentStop" and aid not in nodes and not event.get("agent_type"):
                return
            n = nodes.setdefault(aid, node(aid, clean(event.get("agent_type")), stamp, data["turnId"]))
            if valid(event.get("parent_agent_id")):
                n["parentId"] = event["parent_agent_id"]
            if kind == "SubagentStop" and n["status"] not in FINAL:
                n.update(status="completed", finishedAt=stamp)
        else:
            return
        save(path, data)


def lifecycle(path):
    # Read only the latest lifecycle record from a bounded tail, never return messages.
    with path.open("rb") as f:
        f.seek(max(0, path.stat().st_size - 2097152))
        for line in reversed(f.read().splitlines()):
            if b'"event_msg"' not in line:
                continue
            with suppress(ValueError):
                obj = json.loads(line)
                if obj.get("type") != "event_msg":
                    continue
                event = obj["payload"]
                state = {"task_started": "working", "task_complete": "completed",
                         "turn_aborted": "cancelled", "error": "failed"}.get(event.get("type"))
                if state:
                    return state, event.get("started_at"), event.get("completed_at")
    return None, None, None


def codex_shell(data, base, rollout):
    if not rollout or not rollout.is_file() or not rollout.resolve().is_relative_to(base):
        return
    cursor = data.setdefault("taskCursors", {}).setdefault(str(rollout), {})
    for raw in incremental_lines(rollout, cursor, tail_initial=True):
        if b'"exec_command"' not in raw and b'"CommandExecution"' not in raw:
            continue
        with suppress(ValueError, TypeError):
            obj = json.loads(raw)
            payload = obj.get("payload") or {}
            if obj.get("type") == "response_item" and payload.get("type") == "function_call" and payload.get("name") == "exec_command":
                tid = payload.get("call_id")
                args = json.loads(payload.get("arguments") or "{}")
                command = args.get("cmd")
                if not valid(tid) or not isinstance(command, str):
                    continue
                item = data["tasks"].get(tid) or task(tid, command_name(command), iso_ms(obj.get("timestamp")) or now(), data["turnId"])
                item.update(name=command_name(command), cwd=clean(args.get("workdir") or args.get("cwd"), 400) or None,
                            status="working", finishedAt=None)
                item["_command"] = command
                data["tasks"][tid] = item
            elif payload.get("type") == "item_completed":
                event = payload.get("item") or {}
                if event.get("type") != "CommandExecution":
                    continue
                tid = event.get("id")
                if not valid(tid):
                    continue
                command = event.get("command")
                if isinstance(command, list) and all(isinstance(x, str) for x in command):
                    command = shlex.join(command)
                item = data["tasks"].get(tid) or task(tid, command_name(command), iso_ms(obj.get("timestamp")) or now(), data["turnId"])
                code = event.get("exit_code")
                status = "completed" if code == 0 else "failed" if isinstance(code, int) else "cancelled" if event.get("status") in ("cancelled", "canceled") else "unknown"
                item.update(name=command_name(command or item.get("_command")), status=status,
                            finishedAt=iso_ms(obj.get("timestamp")) or now(), exitCode=code,
                            cwd=clean(event.get("cwd"), 400) or item.get("cwd"),
                            hasOutput=bool(event.get("aggregated_output")))
                if isinstance(command, str):
                    item["_command"] = command
                if isinstance(event.get("aggregated_output"), str):
                    item["_output"] = event["aggregated_output"][-32768:]
                data["tasks"][tid] = item


def codex(data, base):
    nodes = data["nodes"]
    db = sqlite3.connect((base / "state_5.sqlite").as_uri() + "?mode=ro", uri=True, timeout=.1)
    try:
        rows = db.execute("""WITH RECURSIVE family(parent,id) AS (
            SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges WHERE parent_thread_id=?
            UNION SELECT e.parent_thread_id,e.child_thread_id FROM thread_spawn_edges e JOIN family f ON e.parent_thread_id=f.id)
            SELECT parent,id,agent_role,agent_nickname,model,created_at_ms,rollout_path
            FROM family JOIN threads USING(id) WHERE created_at_ms>=? OR id IN (SELECT key FROM json_each(?))""",
            (data["sessionId"], data["since"], json.dumps(nodes))).fetchall()
        root_row = db.execute("SELECT rollout_path FROM threads WHERE id=?", (data["sessionId"],)).fetchone()
    finally:
        db.close()
    if root_row and root_row[0]:
        with suppress(OSError, ValueError):
            codex_shell(data, base, Path(root_row[0]).resolve())
    for parent, aid, role, nick, model, start, path in rows:
        if not valid(aid):
            continue
        if aid not in nodes:
            nodes[aid] = node(aid, role, start, data["turnId"])
            nodes[aid]["status"] = "unknown"
        n = nodes[aid]
        nickname = clean(nick)
        role_name = clean(role) or clean(n["name"])
        if role_name.casefold() in ("", "agent", "default"):
            role_name = nickname or "Agent"
        n.update(parentId=None if parent == data["sessionId"] else parent,
                 name=role_name, nickname=nickname if nickname != role_name else "",
                 model=clean(model))
        with suppress(OSError, ValueError):
            p = Path(path).resolve()
            if not p.is_relative_to(base):
                continue
            status, beg, end = lifecycle(p)
            if status and (status != "working" or n["status"] not in FINAL):
                n.update(status=status, finishedAt=int(end * 1000) if end else n["finishedAt"])
                if beg:
                    n["startedAt"] = int(beg * 1000)
                if status in FINAL and not n["finishedAt"]:
                    n["finishedAt"] = int(p.stat().st_mtime * 1000)


def claude_shell(data, base):
    value = data.get("transcriptPath")
    if not isinstance(value, str):
        return
    path = Path(value).resolve()
    if not path.is_file() or not path.is_relative_to(base / "projects") or path.stem != data["sessionId"]:
        return
    cursor = data.setdefault("taskCursors", {}).setdefault(str(path), {})
    pending = data.setdefault("claudePending", {})
    stopping = data.setdefault("claudeStopping", {})
    for raw in incremental_lines(path, cursor, tail_initial=True):
        if not any(mark in raw for mark in (b'"run_in_background"', b'"backgroundTaskId"', b'task-notification', b'"TaskStop"', b'"task_status"', b'Successfully stopped task:')):
            continue
        with suppress(ValueError, TypeError):
            obj = json.loads(raw)
            content = (obj.get("message") or {}).get("content")
            if obj.get("type") == "assistant" and isinstance(content, list):
                for use in content:
                    if use.get("type") != "tool_use":
                        continue
                    args = use.get("input") or {}
                    if use.get("name") == "Bash" and args.get("run_in_background") is True and valid(use.get("id")):
                        pending[use["id"]] = {"command": args.get("command", ""), "description": clean(args.get("description"), 240),
                                               "cwd": clean(obj.get("cwd"), 400), "startedAt": iso_ms(obj.get("timestamp")) or now()}
                    elif use.get("name") == "TaskStop" and valid(use.get("id")) and valid(args.get("task_id")):
                        stopping[use["id"]] = args["task_id"]
            if obj.get("type") == "user" and isinstance(content, list):
                for result in content:
                    tool = result.get("tool_use_id")
                    tr = obj.get("toolUseResult") or {}
                    if tool in pending and valid(tr.get("backgroundTaskId")):
                        tid = tr["backgroundTaskId"]
                        source = pending.pop(tool)
                        item = data["tasks"].get(tid) or task(tid, task_name(source["command"], source["description"]), source["startedAt"], data["turnId"])
                        item.update(name=task_name(source["command"], source["description"]), cwd=command_cwd(source["command"], source["cwd"]) or None, status="working", finishedAt=None)
                        item.update(_command=source["command"], _description=source["description"], _toolUseId=tool)
                        output = safe_output_path(tr.get("backgroundOutputPath"), tid)
                        if output:
                            item["_outputPath"] = str(output)
                            item["hasOutput"] = output.exists() and output.stat().st_size > 0
                        data["tasks"][tid] = item
                    elif tool in stopping:
                        tid = stopping.pop(tool)
                        if tid in data["tasks"] and not result.get("is_error"):
                            data["tasks"][tid].update(status="cancelled", finishedAt=iso_ms(obj.get("timestamp")) or now())
            attachment = obj.get("attachment") or {}
            if obj.get("type") == "attachment" and attachment.get("type") == "task_status" and valid(attachment.get("taskId")):
                tid = attachment["taskId"]
                shell = attachment.get("shell") or {}
                command = shell.get("command", "")
                item = data["tasks"].get(tid) or task(tid, command_name(command), iso_ms(obj.get("timestamp")) or now(), data["turnId"])
                mapped = {"running": "working", "completed": "completed", "failed": "failed", "stopped": "cancelled"}.get(attachment.get("status"), "unknown")
                item.update(name=command_name(command or item.get("_command")), cwd=command_cwd(command, item.get("cwd")) or None, status=mapped,
                            finishedAt=None if mapped == "working" else iso_ms(obj.get("timestamp")) or now(),
                            _description=clean(attachment.get("description"), 240) or item.get("_description", ""))
                if command:
                    item["_command"] = command
                output = safe_output_path(attachment.get("outputFilePath"), tid)
                if output:
                    item["_outputPath"] = str(output)
                    item["hasOutput"] = output.exists() and output.stat().st_size > 0
                data["tasks"][tid] = item
            notification = ""
            if obj.get("type") == "attachment" and attachment.get("type") == "queued_command" and (attachment.get("origin") or {}).get("kind") == "task-notification":
                notification = attachment.get("prompt", "")
            elif obj.get("type") == "user" and isinstance(content, str):
                notification = content
            if "<task-notification>" in notification:
                fields = {k: re.search(fr"<{k}>(.*?)</{k}>", notification, re.S) for k in ("task-id", "tool-use-id", "output-file", "status", "summary")}
                tid = fields["task-id"].group(1).strip() if fields["task-id"] else ""
                tool = fields["tool-use-id"].group(1).strip() if fields["tool-use-id"] else ""
                status = fields["status"].group(1).strip() if fields["status"] else ""
                mapped = {"completed": "completed", "failed": "failed", "cancelled": "cancelled", "canceled": "cancelled"}.get(status)
                if not valid(tid) or not valid(tool) or not mapped or tid not in data["tasks"] or data["tasks"][tid].get("_toolUseId") != tool:
                    continue
                summary = fields["summary"].group(1) if fields["summary"] else ""
                exit_match = re.search(r"exit code\s+(-?\d+)", summary, re.I)
                data["tasks"][tid].update(status=mapped, finishedAt=iso_ms(obj.get("timestamp")) or now(),
                                          exitCode=int(exit_match.group(1)) if exit_match else None)
                output = safe_output_path(fields["output-file"].group(1).strip() if fields["output-file"] else None, tid)
                if output:
                    data["tasks"][tid]["_outputPath"] = str(output)
                    data["tasks"][tid]["hasOutput"] = output.exists() and output.stat().st_size > 0


def claude(data, base):
    claude_shell(data, base)
    folder = Path(data["dir"]) if data.get("dir") else next((base / "projects").glob("*/" + data["sessionId"] + "/subagents"), None)
    if not folder or not folder.resolve().is_relative_to(base / "projects"):
        return
    for p in folder.glob("agent-*.meta.json"):
        aid = p.name[6:-10]
        stamp = int(p.stat().st_mtime * 1000)
        if not valid(aid) or (stamp < data["since"] and aid not in data["nodes"]):
            continue
        meta = load(p)
        if not meta:
            continue
        if aid not in data["nodes"]:
            n = node(aid, clean(meta.get("agentType")), None, data["turnId"])
            n["status"] = "unknown"
            data["nodes"][aid] = n
        n = data["nodes"][aid]
        n.update(description=clean(meta.get("description"), 180), model=clean(meta.get("model")))
        if valid(meta.get("parentAgentId")):
            n["parentId"] = meta["parentAgentId"]
        if meta.get("finished") is True and n["status"] not in FINAL:
            n.update(status="completed", finishedAt=stamp)


def pi_header(path):
    try:
        with path.open("rb") as f:
            line = f.readline(1048576)
        obj = json.loads(line)
        return obj if obj.get("type") == "session" else {}
    except (OSError, ValueError):
        return {}


def incremental_lines(path, cursor, limit=2 * 1024 * 1024, tail_initial=False):
    stat = path.stat()
    same = cursor.get("device") == stat.st_dev and cursor.get("inode") == stat.st_ino
    offset = cursor.get("offset", 0) if same and stat.st_size >= cursor.get("offset", 0) else max(0, stat.st_size - limit) if tail_initial else 0
    with path.open("rb") as f:
        f.seek(offset)
        chunk = f.read(limit)
        if offset and not same:
            cut = chunk.find(b"\n")
            if cut >= 0:
                offset += cut + 1
                chunk = chunk[cut + 1:]
        if len(chunk) == limit and b"\n" not in chunk:
            chunk += f.readline(16 * 1024 * 1024)
    consumed = 0
    lines = []
    for raw in chunk.splitlines(keepends=True):
        if not raw.endswith((b"\n", b"\r")):
            break
        consumed += len(raw)
        lines.append(raw)
    cursor.update(device=stat.st_dev, inode=stat.st_ino, offset=offset + consumed,
                  size=stat.st_size, mtimeNs=stat.st_mtime_ns)
    return lines


def pi_lines(path, cursor):
    return incremental_lines(path, cursor)


def iso_ms(value):
    try:
        return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
    except (AttributeError, ValueError):
        return None


def safe_output_path(value, tid):
    if not isinstance(value, str) or not valid(tid):
        return None
    p = Path(value).resolve()
    root = Path(f"/tmp/claude-{os.getuid()}").resolve()
    return p if p.is_relative_to(root) and p.parent.name == "tasks" and p.name == tid + ".output" else None


def process_start(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().split()[21]
    except (OSError, IndexError):
        return None


def pi_managed_tasks(data):
    folder = STATE / "pi-tasks" / data["sessionId"]
    if not folder.is_dir():
        return
    for path in folder.glob("bgs_*.json"):
        meta = load(path)
        tid = meta.get("id")
        if not valid(tid) or path.stem != tid:
            continue
        status = "working" if meta.get("status") == "launching" else meta.get("status")
        if status == "working" and isinstance(meta.get("pid"), int) and process_start(meta["pid"]) != meta.get("processStart"):
            status = "unknown"
        item = data["tasks"].get(tid) or task(tid, task_name(meta.get("_command") or meta.get("name"), meta.get("_description")), meta.get("startedAt"), data["turnId"])
        item.update(status=status if status in FINAL | {"working", "unknown"} else "unknown",
                    startedAt=meta.get("startedAt") or item.get("startedAt"), finishedAt=meta.get("finishedAt"),
                    exitCode=meta.get("exitCode"), cwd=clean(meta.get("cwd"), 400) or None,
                    hasOutput=bool(meta.get("hasOutput")))
        if isinstance(meta.get("_command"), str):
            item.update(name=task_name(meta["_command"], meta.get("_description")), _command=meta["_command"])
        item["_description"] = clean(meta.get("_description"), 240)
        output = meta.get("_outputPath")
        if isinstance(output, str):
            resolved = Path(output).resolve()
            if resolved.is_relative_to(folder.resolve()) and resolved.name == tid + ".output":
                item["_outputPath"] = str(resolved)
                with suppress(OSError): item["hasOutput"] = resolved.stat().st_size > 0
        data["tasks"][tid] = item


def pi(data, base):
    pi_managed_tasks(data)
    root_value = data.get("sessionPath")
    if not isinstance(root_value, str):
        return
    fallback = Path(root_value).resolve().parent.parent
    sessions = Path(data.get("sessionRoot") or fallback).resolve()
    root = Path(root_value).resolve()
    if not root.is_file() or not root.is_relative_to(sessions):
        return
    cursors = data.setdefault("piCursors", {})
    children = data.setdefault("piChildren", {})
    queue = [(root, None, None)]
    seen = set()
    status_map = {"running": "working", "background": "working",
                  "completed": "completed", "steered": "completed",
                  "stopped": "cancelled", "failed": "failed", "error": "failed"}
    while queue:
        path, owner, expected_parent = queue.pop(0)
        key = str(path)
        if key in seen or not path.is_file() or not path.is_relative_to(sessions):
            continue
        seen.add(key)
        header = pi_header(path)
        if owner is None:
            if header.get("id") != data["sessionId"]:
                continue
        else:
            parent = header.get("parentSession")
            if not isinstance(parent, str) or Path(parent).resolve() != expected_parent:
                continue
        cursor = cursors.setdefault(key, {})
        for raw in pi_lines(path, cursor):
            if b'"subagents:record"' not in raw:
                continue
            with suppress(ValueError, TypeError):
                obj = json.loads(raw)
                if obj.get("type") != "custom" or obj.get("customType") != "subagents:record":
                    continue
                record = obj.get("data") or {}
                aid = record.get("id")
                if not valid(aid):
                    continue
                status = status_map.get(record.get("status"), "unknown")
                linked = data.get("piLinks", {}).pop(aid, None)
                if linked:
                    data["nodes"].pop(linked, None)
                current = data["nodes"].get(aid)
                if current and current.get("status") in FINAL and status == "working":
                    continue
                start = record.get("startedAt") if isinstance(record.get("startedAt"), int) else None
                finish = record.get("completedAt") if isinstance(record.get("completedAt"), int) else None
                n = current or node(aid, clean(record.get("type")), start, data["turnId"])
                n.update(name=clean(record.get("type")) or n.get("name") or "Agent",
                         description=clean(record.get("description"), 180),
                         parentId=owner, status=status,
                         startedAt=start or n.get("startedAt"),
                         finishedAt=finish if status in FINAL else None)
                data["nodes"][aid] = n
                child_value = record.get("sessionFile")
                if isinstance(child_value, str):
                    child = Path(child_value).resolve()
                    if child.is_relative_to(sessions):
                        children[aid] = {"path": str(child), "parentSession": key}
        for aid, child in list(children.items()):
            if aid not in data["nodes"] or child.get("parentSession") != key:
                continue
            child_path = Path(child.get("path", "")).resolve()
            if child_path.is_relative_to(sessions):
                queue.append((child_path, aid, path))


def public_task(item):
    return {k: v for k, v in item.items() if not k.startswith("_")}


def output_lines(item):
    text = item.get("_output", "")
    value = item.get("_outputPath")
    if isinstance(value, str):
        with suppress(OSError):
            path = Path(value)
            with path.open("rb") as f:
                f.seek(max(0, path.stat().st_size - 32768))
                text = f.read().decode("utf-8", "replace")
    return text.splitlines()[-40:]


def details(terminal, item_id):
    if not re.fullmatch(r"t[0-9a-z]+", terminal) or not valid(item_id):
        return {}
    data = load(EVENTS / (terminal + ".json"))
    item = data.get("tasks", {}).get(item_id)
    if not item:
        return {}
    return {"id": item_id, "status": item.get("status"), "command": redact_command(item.get("_command", "")),
            "description": item.get("_description", ""), "exitCode": item.get("exitCode"),
            "output": output_lines(item)}


def snapshot(ids):
    result = {}
    EVENTS.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for terminal in ids:
            if not re.fullmatch(r"t[0-9a-z]+", terminal):
                continue
            path = EVENTS / (terminal + ".json")
            data = load(path)
            if data.get("terminalId") != terminal:
                continue
            data.setdefault("nodes", {})
            data.setdefault("tasks", {})
            original = json.dumps(data, sort_keys=True, separators=(",", ":"))
            with suppress(OSError, sqlite3.Error, ValueError, KeyError, TypeError):
                scan(data)
            data.setdefault("tasks", {})
            data["nodes"] = retained_nodes(data["nodes"])
            data["tasks"] = retained_tasks(data["tasks"])
            if json.dumps(data, sort_keys=True, separators=(",", ":")) != original:
                save(path, data)
            result[terminal] = {"provider": data["provider"], "sessionId": data["sessionId"],
                                "nodes": data["nodes"], "tasks": {k: public_task(v) for k, v in data["tasks"].items()}}
    return result


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "snapshot":
        print(json.dumps(snapshot(sys.argv[2:])))
    elif sys.argv[1] == "details" and len(sys.argv) == 4:
        print(json.dumps(details(sys.argv[2], sys.argv[3])))
    else:
        # A diagnostic integration must never block a provider.
        with suppress(Exception):
            receive(sys.argv[1], json.load(sys.stdin))
