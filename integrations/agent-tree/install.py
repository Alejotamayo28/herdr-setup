import json, os, sys, tempfile
from pathlib import Path

home=Path.home()
remove="--remove" in sys.argv
source=Path(__file__).resolve().with_name("pi-extension.ts")
agent_dir=Path(os.getenv("PI_CODING_AGENT_DIR") or home/".pi/agent").expanduser().resolve()
target=agent_dir/"extensions/herdr-agent-tree.ts"
marker="// installed by herdr-setup agent tree\n"


def prepare(provider,path,data):
    hooks=data.setdefault("hooks",{})
    if not isinstance(hooks,dict):
        raise SystemExit(f"Invalid hooks object: {path}")
    cmd="/usr/bin/python3 -I "+str(Path(__file__).resolve().with_name("tracker.py"))+" "+provider
    for event in ("SessionStart","UserPromptSubmit","SubagentStart","SubagentStop","SessionEnd"):
        group=hooks.setdefault(event,[])
        if not isinstance(group,list) or any(not isinstance(item,dict) for item in group):
            raise SystemExit(f"Invalid hook group {event}: {path}")
        group[:]=[item for item in group if item.get("hooks")!=[dict(type="command",command=cmd,timeout=3)]]
        if not remove:
            group.append({"hooks":[dict(type="command",command=cmd,timeout=3)]})
        if not group:
            del hooks[event]
    return data


# Build and validate every change before replacing the first destination.
prepared=[]
for provider,filename in (("codex",".codex/hooks.json"),("claude",".claude/settings.json")):
    path=home/filename
    if not path.exists():
        continue
    prepared.append((path,prepare(provider,path,json.loads(path.read_text()))))
if not remove and target.exists() and not target.read_text().startswith(marker):
    raise SystemExit(f"Refusing to overwrite unmanaged Pi extension: {target}")
text=None if remove else source.read_text()

for path,data in prepared:
    with tempfile.NamedTemporaryFile("w",dir=path.parent,delete=False) as f:
        json.dump(data,f,indent=2,ensure_ascii=False)
        f.write("\n")
    os.chmod(f.name,path.stat().st_mode & 0o777)
    os.replace(f.name,path)

if remove:
    if target.exists() and target.read_text().startswith(marker):
        target.unlink()
else:
    target.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile("w",dir=target.parent,delete=False) as f:
        f.write(text)
    os.chmod(f.name,0o644)
    os.replace(f.name,target)
