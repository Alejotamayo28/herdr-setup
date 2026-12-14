import json, os, sys, tempfile
from pathlib import Path
home=Path.home()
for provider,filename in (("codex",".codex/hooks.json"),("claude",".claude/settings.json")):
    path=home/filename
    data=json.loads(path.read_text())
    hooks=data.setdefault("hooks",{})
    cmd="/usr/bin/python3 -I "+str(Path(__file__).resolve().with_name("tracker.py"))+" "+provider
    for event in ("SessionStart","UserPromptSubmit","SubagentStart","SubagentStop","SessionEnd"):
        group=hooks.setdefault(event,[])
        group[:]=[g for g in group if g.get("hooks")!=[dict(type="command",command=cmd,timeout=3)]]
        if "--remove" not in sys.argv:
            group.append({"hooks":[dict(type="command",command=cmd,timeout=3)]})
        if not group: del hooks[event]
    with tempfile.NamedTemporaryFile("w",dir=path.parent,delete=False) as f:
        json.dump(data,f,indent=2,ensure_ascii=False)
        f.write("\n")
    os.chmod(f.name,path.stat().st_mode & 0o777)
    os.replace(f.name,path)
