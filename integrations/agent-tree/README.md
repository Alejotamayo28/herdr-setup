# Herdr personal agent tree

The personal layout uses the personal-agents and personal-spaces mods for Agents. Local integrations from Codex, Claude Code, and Pi write sanitized session, agent, and task metadata under `~/.local/state/herdr-agent-tree/events`. The sidebar refreshes on file changes and every three seconds. Terminals without an event binding retain native behavior. A session opened before installation needs a new session event or extension reload.

`install.py` adds the Codex and Claude hooks and installs the sibling Pi extension as `~/.pi/agent/extensions/herdr-agent-tree.ts`. It never modifies Herdr's managed `herdr-agent-state.ts` extension. Reload Pi or open a new Pi session after installation. To uninstall all three integrations, run `python3 install.py --remove`.

The Python tracker reads the current user's Codex `state_5.sqlite` database in read-only mode and follows direct `exec_command` calls in rollout JSONL. Claude descriptions and completion come from agent metadata; managed background Bash tasks come from the main transcript and validated task output paths. Pi subagents come from incremental `subagents:record` entries in the registered Pi session JSONL. Child Pi sessions are accepted only when their header points back to the expected `parentSession`.

The Pi extension provides `background_shell` and `background_shell_stop` for long-running commands. Its supervisor stores private metadata and mode-0600 output under `~/.local/state/herdr-agent-tree/pi-tasks`. Use it instead of `&`, `nohup`, or `disown`, which Pi cannot track reliably. Each Space shows only a spinner and the combined count of currently working subagents and managed shell tasks, immediately before its branch name. Completed, failed, cancelled and unknown activities are not counted, and individual activity rows are not displayed. The global Agents section remains limited to items that need attention.

Unknown status means no reliable execution event was found. A task completion indicates a stopped turn and does not guarantee task success. Nested rows need a known parent identifier.

Run `python3 test_tracker.py` for isolated lifecycle tests. Run `herdr-app check ~/.config/herdr-app/mods/personal-spaces` for the view. Original configuration copies created during installation are under `~/.local/state/herdr-restore-*`. Keep unrelated later changes when restoring. The duplicate mod is not updated automatically by Herdr.
