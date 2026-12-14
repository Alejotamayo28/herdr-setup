"""Local Herdr event receiver and read-only snapshot builder."""
import fcntl, json, os, re, sqlite3, sys, tempfile, time
from pathlib import Path
from contextlib import suppress

HOME = Path.home()
STATE = HOME / ".local/state/herdr-agent-tree"
EVENTS = STATE / "events"
FINAL = {"completed", "failed", "cancelled"}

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

def node(aid, name, start, turn):
    return dict(id=aid, name=name or "Agent", parentId=None, turnId=turn,
                startedAt=start, status="working", finishedAt=None)

def receive(provider, event):
    terminal = os.getenv("HC_TERMINAL_ID", "")
    if not re.fullmatch(r"t[0-9a-z]+", terminal) or not os.getenv("HC_SCOPE"):
        return
    sid, aid = event.get("session_id"), event.get("agent_id")
    kind = event.get("hook_event_name")
    if not valid(sid) or provider not in ("codex","claude"):
        return
    stamp = now()
    EVENTS.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = EVENTS / (terminal + ".json")
    with (STATE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = load(path)
        same = data.get("sessionId") == sid and data.get("provider") == provider
        if kind in ("SessionStart","UserPromptSubmit") and not aid:
            if not same:
                root = HOME / (".codex" if provider == "codex" else ".claude")
                base = Path(os.getenv("CODEX_HOME" if provider == "codex" else "CLAUDE_CONFIG_DIR") or root).resolve()
                if not base.is_relative_to(HOME): return
                data = dict(terminalId=terminal, provider=provider, sessionId=sid,
                            base=str(base), since=stamp, turnId=str(stamp), nodes={})
            if kind == "UserPromptSubmit":
                turn = event.get("turn_id") or str(stamp)
                if data["turnId"] == turn: return
                data.update(since=stamp, turnId=turn)
                with suppress(OSError,sqlite3.Error,ValueError,KeyError,TypeError):
                    (codex if provider=="codex" else claude)(data,Path(data["base"]))
                data["nodes"] = {k:v for k,v in data["nodes"].items() if v["status"]=="working"}
            if provider == "claude" and event.get("transcript_path"):
                p = Path(event["transcript_path"]).resolve()
                if p.is_relative_to(Path(data["base"])/"projects") and p.stem == sid:
                    data["dir"] = str(p.with_suffix("")/"subagents")
        elif not same:
            return
        elif kind == "SessionEnd" and not aid:
            path.unlink(missing_ok=True)
            return
        elif kind in ("SubagentStart","SubagentStop") and valid(aid):
            nodes = data["nodes"]
            if kind == "SubagentStop" and aid not in nodes and not event.get("agent_type"): return
            n = nodes.setdefault(aid,node(aid,clean(event.get("agent_type")),stamp,data["turnId"]))
            if valid(event.get("parent_agent_id")): n["parentId"]=event["parent_agent_id"]
            if kind=="SubagentStop" and n["status"] not in FINAL:
                n.update(status="completed", finishedAt=stamp)
        else:
            return
        with tempfile.NamedTemporaryFile("w",dir=STATE,delete=False) as f:
            json.dump(data,f)
        os.replace(f.name,path)

def lifecycle(path):
    # Read only the latest lifecycle record from a bounded tail, never return messages.
    with path.open("rb") as f:
        f.seek(max(0,path.stat().st_size-2097152))
        for line in reversed(f.read().splitlines()):
            if b'"event_msg"' not in line: continue
            with suppress(ValueError):
                obj=json.loads(line)
                if obj.get("type")!="event_msg": continue
                e=obj["payload"]
                state={"task_started":"working","task_complete":"completed",
                       "turn_aborted":"cancelled","error":"failed"}.get(e.get("type"))
                if state: return state, e.get("started_at"), e.get("completed_at")
    return None,None,None

def codex(data,base):
    nodes=data["nodes"]
    db=sqlite3.connect((base/"state_5.sqlite").as_uri()+"?mode=ro",uri=True,timeout=.1)
    try:
        rows=db.execute("""WITH RECURSIVE family(parent,id) AS (
            SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges WHERE parent_thread_id=?
            UNION SELECT e.parent_thread_id,e.child_thread_id FROM thread_spawn_edges e JOIN family f ON e.parent_thread_id=f.id)
            SELECT parent,id,agent_role,agent_nickname,model,created_at_ms,rollout_path
            FROM family JOIN threads USING(id) WHERE created_at_ms>=? OR id IN (SELECT key FROM json_each(?))""",
            (data["sessionId"],data["since"],json.dumps(nodes))).fetchall()
    finally:
        db.close()
    for parent,aid,role,nick,model,start,path in rows:
        if not valid(aid): continue
        if aid not in nodes:
            nodes[aid]=node(aid,role,start,data["turnId"])
            nodes[aid]["status"]="unknown"
        n=nodes[aid]
        nickname = clean(nick)
        role_name = clean(role) or clean(n["name"])
        if role_name.casefold() in ("", "agent", "default"):
            role_name = nickname or "Agent"
        n.update(parentId=None if parent==data["sessionId"] else parent,
                 name=role_name, nickname=nickname if nickname != role_name else "",
                 model=clean(model))
        with suppress(OSError,ValueError):
            p=Path(path).resolve()
            if not p.is_relative_to(base): continue
            status,beg,end=lifecycle(p)
            if status and (status!="working" or n["status"] not in FINAL):
                n.update(status=status,finishedAt=int(end*1000) if end else n["finishedAt"])
                if beg: n["startedAt"]=int(beg*1000)
                if status in FINAL and not n["finishedAt"]: n["finishedAt"]=int(p.stat().st_mtime*1000)

def claude(data,base):
    folder=Path(data["dir"]) if data.get("dir") else next((base/"projects").glob("*/"+data["sessionId"]+"/subagents"),None)
    if not folder or not folder.resolve().is_relative_to(base/"projects"): return
    for p in folder.glob("agent-*.meta.json"):
        aid=p.name[6:-10]
        stamp=int(p.stat().st_mtime*1000)
        if not valid(aid) or (stamp<data["since"] and aid not in data["nodes"]): continue
        meta=load(p)
        if not meta: continue
        if aid not in data["nodes"]:
            n=node(aid,clean(meta.get("agentType")),None,data["turnId"])
            n["status"]="unknown"
            data["nodes"][aid]=n
        n=data["nodes"][aid]
        n.update(description=clean(meta.get("description"),180),model=clean(meta.get("model")))
        if valid(meta.get("parentAgentId")): n["parentId"]=meta["parentAgentId"]
        if meta.get("finished") is True and n["status"] not in FINAL:
            n.update(status="completed",finishedAt=stamp)

def snapshot(ids):
    result={}
    for terminal in ids:
        if not re.fullmatch(r"t[0-9a-z]+",terminal): continue
        data=load(EVENTS/(terminal+".json"))
        if data.get("terminalId")!=terminal: continue
        with suppress(OSError,sqlite3.Error,ValueError,KeyError,TypeError):
            (codex if data["provider"]=="codex" else claude)(data,Path(data["base"]))
        data["nodes"]={k:v for k,v in data["nodes"].items()
                       if not v.get("finishedAt") or v["finishedAt"] >= data["since"]}
        result[terminal]={k:data[k] for k in ("provider","sessionId","nodes")}
    return result

if __name__=="__main__":
    os.umask(0o077)
    if sys.argv[1]=="snapshot":
        print(json.dumps(snapshot(sys.argv[2:])))
    else:
        # A diagnostic integration must never block a provider.
        with suppress(Exception):
            receive(sys.argv[1],json.load(sys.stdin))
