# Removing archived chats after backup

`scripts/purge-archived.mjs` removes archived Codex and Claude chats from the live provider folders, but only those whose current version exists in two independent copies:

1. **The Markdown backup.**
   - For Codex, the exporter's `.state.json` must record an export in the current format, made from exactly this rollout (same path, size and modification time). Both `__human.md` and `__full.md.gz` must exist.
   - For Claude, the backup's `.state.json` must hold the same size and modification time for the transcript, the copied transcript must exist with that size, and `.md_state.json` must point to an existing Markdown export.
2. **A Kopia snapshot.** The per-source receipt for the provider folder must report a successful snapshot that started after the chat's last change.

Every other archived chat stays, and the report states why: for example, it changed after the snapshot, it has not been exported yet, or a turn is in progress. A home whose Kopia receipt is missing or stale is never purged.

Deletion uses each provider's own mechanism, so no provider index points at a missing file:

- Codex: `codex delete --force <id>` from the installed Codex Desktop app, with `CODEX_HOME` set to the configured home. The run then confirms that Codex no longer lists the session.
- Claude: the same deletion as the dashboard, which removes the Desktop metadata file and its CLI transcript. A copy of the metadata file, which holds the title and folder, is kept under `archive/desktop-sessions/` in the Claude backup. A chat started from Command Central has no metadata file. Its transcript is removed, and its title stays in the creation receipt.

Each deletion takes the dashboard's mutation lock on its own. A run with `--apply` writes `archive-purge-<time>.json` to the data directory.

```powershell
node scripts/purge-archived.mjs --config <absolute config> --codex-backup <Codex Markdown backup> --claude-backup <Claude backup>
```

Without `--apply` the command only reports which chats are eligible and why the rest are kept. Save that report and pass it with `--approved <report>` to delete only the chats it lists as eligible, even if more became eligible since. A busy mutation lock is waited for, up to two minutes per chat. `--kopia-receipts` overrides the receipt folder (default `%LOCALAPPDATA%\KopiaBackup\source-receipts`). `--codex-exe` overrides the Codex executable.

Deleted chats remain in older Kopia snapshots until retention removes them. After that, the Markdown backup is the only copy.

## WSL Codex

Run the command inside the distribution whose Codex home is being cleaned. Use a read-only Kopia filesystem connection to the independent destination repository. Select a completed snapshot by ID from `kopia snapshot list --all --json` using that connection. Mount the backup volume in WSL if needed. The Codex home, Markdown export and destination repository must be on separate filesystems, and the destination must reside on a different physical disk from the live distribution.

```bash
node scripts/purge-archived.mjs \
  --wsl-codex-home "$HOME/.codex" \
  --codex-backup "$CODEX_MARKDOWN_BACKUP" \
  --wsl-kopia-config "$KOPIA_DESTINATION_CONFIG" \
  --wsl-kopia-snapshot "$KOPIA_SNAPSHOT_ID" > preview.json
```

The preview checks the native archive index, the exact Markdown export version and the SHA-256 of the rollout read from the destination snapshot. Records with child chats or attachments stay outside the selection. A missing volume, outdated snapshot or unreadable rollout never qualifies. Review the exact `eligible` rows before repeating the command with `--approved preview.json --apply`. The approved rows bind the thread ID, rollout hash and snapshot ID. Each deletion rechecks the archive before calling the WSL Codex CLI and verifies that the index entry and rollout have disappeared. The command writes the result to standard output.
