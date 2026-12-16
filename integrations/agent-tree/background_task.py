#!/usr/bin/env python3
"""Managed background shell supervisor for the Herdr Pi integration."""
import fcntl, json, os, re, signal, subprocess, sys, tempfile, time, uuid
from pathlib import Path

ROOT = Path.home() / ".local/state/herdr-agent-tree/pi-tasks"
VALID = re.compile(r"[a-zA-Z0-9_-]{1,160}")
FINAL = {"completed", "failed", "cancelled"}


def now(): return time.time_ns() // 1_000_000

def valid(value): return isinstance(value, str) and bool(VALID.fullmatch(value))

def paths(session, task):
    if not valid(session) or not valid(task): raise ValueError("invalid identifier")
    folder = ROOT / session
    return folder, folder / f"{task}.json", folder / f"{task}.lock", folder / f"{task}.output"

def load(path):
    try: return json.loads(path.read_text())
    except (OSError, ValueError): return {}

def save(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(data, f)
        f.flush(); os.fsync(f.fileno())
    os.chmod(f.name, 0o600); os.replace(f.name, path)

def start_token(pid):
    try: return Path(f"/proc/{pid}/stat").read_text().split()[21]
    except (OSError, IndexError): return None

def locked(lock_path):
    lock_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    handle = lock_path.open("a")
    fcntl.flock(handle, fcntl.LOCK_EX)
    return handle

def launch(payload):
    session, command = payload.get("sessionId"), payload.get("command")
    if not valid(session) or not isinstance(command, str) or not command.strip(): raise ValueError("invalid launch request")
    cwd = Path(payload.get("cwd") or os.getcwd()).expanduser().resolve()
    if not cwd.is_dir(): raise ValueError("cwd is not a directory")
    task = "bgs_" + uuid.uuid4().hex[:12]
    folder, meta_path, lock_path, output_path = paths(session, task)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    meta = {"id": task, "kind": "shell", "name": command[:120], "status": "launching", "startedAt": now(),
            "finishedAt": None, "exitCode": None, "cwd": str(cwd), "hasOutput": False,
            "stopRequested": False, "_command": command, "_description": str(payload.get("description") or "")[:240],
            "_outputPath": str(output_path)}
    with locked(lock_path): save(meta_path, meta)
    try:
        subprocess.Popen([sys.executable, "-I", str(Path(__file__).resolve()), "run", session, task],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True, close_fds=True)
    except Exception:
        with locked(lock_path):
            meta = load(meta_path); meta.update(status="failed", finishedAt=now()); save(meta_path, meta)
        raise
    return {"taskId": task, "status": "working"}

def run(session, task):
    folder, meta_path, lock_path, output_path = paths(session, task)
    proc = None
    try:
        with locked(lock_path):
            meta = load(meta_path)
            if meta.get("stopRequested"):
                meta.update(status="cancelled", finishedAt=now()); save(meta_path, meta); return
            output = output_path.open("ab", buffering=0); os.chmod(output_path, 0o600)
            proc = subprocess.Popen(["/bin/bash", "-lc", meta["_command"]], cwd=meta["cwd"],
                                    stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                                    start_new_session=True, close_fds=True)
            meta = load(meta_path)
            if meta.get("stopRequested"):
                os.killpg(proc.pid, signal.SIGTERM)
            meta.update(status="working", pid=proc.pid, processStart=start_token(proc.pid)); save(meta_path, meta)
        code = proc.wait()
        output.close()
        with locked(lock_path):
            meta = load(meta_path)
            cancelled = bool(meta.get("stopRequested"))
            meta.update(status="cancelled" if cancelled else "completed" if code == 0 else "failed",
                        finishedAt=now(), exitCode=code, hasOutput=output_path.exists() and output_path.stat().st_size > 0)
            save(meta_path, meta)
    except Exception:
        with locked(lock_path):
            meta = load(meta_path) or {"id": task, "startedAt": now()}
            meta.update(status="failed", finishedAt=now(), exitCode=None)
            save(meta_path, meta)

def stop(session, task):
    folder, meta_path, lock_path, _ = paths(session, task)
    with locked(lock_path):
        meta = load(meta_path)
        if not meta: raise ValueError("task not found")
        if meta.get("status") in FINAL: return {"taskId": task, "status": meta["status"]}
        meta["stopRequested"] = True
        pid, token = meta.get("pid"), meta.get("processStart")
        if not isinstance(pid, int): meta.update(status="cancelled", finishedAt=now())
        save(meta_path, meta)
        if isinstance(pid, int) and token and start_token(pid) == token:
            with context_suppress(ProcessLookupError): os.killpg(pid, signal.SIGTERM)
    if isinstance(pid, int) and token:
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline and start_token(pid) == token: time.sleep(.05)
        if start_token(pid) == token:
            with context_suppress(ProcessLookupError): os.killpg(pid, signal.SIGKILL)
    return {"taskId": task, "status": "cancelled"}

class context_suppress:
    def __init__(self, *errors): self.errors = errors
    def __enter__(self): return self
    def __exit__(self, kind, value, tb): return kind is not None and issubclass(kind, self.errors)

if __name__ == "__main__":
    os.umask(0o077)
    action = sys.argv[1]
    if action == "launch": print(json.dumps(launch(json.load(sys.stdin))))
    elif action == "run": run(sys.argv[2], sys.argv[3])
    elif action == "stop": print(json.dumps(stop(sys.argv[2], sys.argv[3])))
