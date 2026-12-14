# Herdr personal agent tree

The personal layout uses the personal-agents mod for Agents. Local hooks from Codex and Claude Code write only session and agent metadata under ~/.local/state/herdr-agent-tree/events. The sidebar refreshes on file changes and every three seconds. Terminals without an event binding retain native behavior. A session opened before installation needs a new SessionStart or UserPromptSubmit. Review new command hooks in Codex /hooks. Never copy trusted_hash values.

The Python tracker reads the current user's Codex state_5 SQLite database in read-only mode and examines lifecycle events in the last 2 MiB of child logs. Claude descriptions and completion come from agent metadata. Unknown status means no reliable execution event was found. A task completion indicates a stopped turn and does not guarantee task success. Nested rows need a known parent identifier.

Run python3 test_tracker.py for isolated lifecycle tests. Run herdr-app check ~/.config/herdr-app/mods/personal-agents for the view. To uninstall, run python3 install.py --remove and change only the agents block in the personal layout back to sheet-side. Original configuration copies are in ~/.local/state/herdr-agent-tree/backup. Keep unrelated later changes when restoring. The duplicate mod is not updated automatically by Herdr.
