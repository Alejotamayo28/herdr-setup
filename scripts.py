"""Sync selected settings only. Never import live session data or credentials."""
import argparse
import json
import shutil
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOME = Path.home()
APP = HOME / ".config/herdr-app"
TREE = HOME / ".local/share/herdr-agent-tree"
MODS = ("personal-spaces", "personal-agents", "personal-pane", "prefix",
        "shortcuts", "shortcuts-button", "copy-badge")
DERIVED_MODS = {"personal-spaces", "personal-agents", "personal-pane"}
DERIVATIVE_NOTICE = "// Modified derivative of Herdr App 0.1.21; see LICENSE and NOTICE.\n"
FILES = {
    "app/keys.json": APP / "keys.json",
    "app/settings.json": APP / "settings.json",
    "app/themes/omarchy.json": APP / "themes/omarchy.json",
    "app/layouts/personal.json": APP / "layouts/personal.json",
    "terminal/config.toml": HOME / ".config/herdr/config.toml",
}
for name in ("tracker.py", "test_tracker.py", "install.py", "pi-extension.ts", "background_task.py", "README.md"):
    FILES["integrations/agent-tree/" + name] = TREE / name


def layout(src):
    data = json.loads(src.read_text())
    state = APP / "layouts/.state/personal.json"
    if state.exists():
        prefs = json.loads(state.read_text())
        if prefs.get("theme"):
            data["theme"] = prefs["theme"]

        def apply(node):
            opts = prefs.get("nodes", {}).get(node.get("id"), {})
            for key in ("size", "active"):
                if key in opts:
                    node[key] = opts[key]
            for child in node.get("children", []):
                apply(child)

        apply(data)
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def sync(backup):
    files = FILES.copy()
    for mod in MODS:
        relative = Path("mods") / mod
        folder = (APP if backup else ROOT / "app") / relative
        if not (folder / "mod.json").is_file():
            raise SystemExit(f"Missing mod: {folder}")
        for f in folder.iterdir():
            if f.name == "mod.json" or f.suffix in (".js", ".svg"):
                files[str(Path("app") / relative / f.name)] = APP / relative / f.name
    copies = []
    for relative, live in files.items():
        tracked = ROOT / relative
        src, dst = (live, tracked) if backup else (tracked, live)
        if src.is_symlink() or dst.is_symlink():
            raise SystemExit(f"Check symlink before copying: {relative}")
        text = src.read_text()
        if backup and relative == "app/layouts/personal.json":
            text = layout(src)
        parts = Path(relative).parts
        if (backup and len(parts) == 4 and parts[:2] == ("app", "mods")
                and parts[2] in DERIVED_MODS and src.suffix == ".js"
                and not text.startswith(DERIVATIVE_NOTICE)):
            text = DERIVATIVE_NOTICE + text
        if backup and str(HOME) + "/" in text:
            raise SystemExit(f"Review local paths: {relative}")
        if src.suffix == ".json":
            json.loads(text)
        if not dst.exists() or dst.read_text() != text:
            copies.append((dst, text))
    if not backup and copies:
        parent = HOME / ".local/state"
        parent.mkdir(parents=True, exist_ok=True)
        restore = Path(tempfile.mkdtemp(prefix="herdr-restore-", dir=parent))
        print("Backup:", restore)
        for dst, _ in copies:
            if dst.exists():
                saved = restore / dst.relative_to(HOME)
                saved.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dst, saved)
    for dst, text in copies:
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(text)
    print(f"Updated {len(copies)} files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("backup", "install"))
    sync(parser.parse_args().action == "backup")
