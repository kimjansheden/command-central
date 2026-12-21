// Removes archived Codex and Claude chats from the live provider folders once
// the Markdown backup and a Kopia snapshot both hold their current version.
// Without --apply it only reports what would be deleted and why the rest stays.
import { register } from 'node:module';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

register(
  new URL('./lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { loadCentralConfig } = await import('../src/config.ts');
const { withCentralLock, writeCentralJson } = await import('../src/storage.ts');
const { livePurgeDeps, purgeArchivedChats } =
  await import('../src/archivePurge.ts');

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    'codex-backup': { type: 'string' },
    'claude-backup': { type: 'string' },
    'kopia-receipts': { type: 'string' },
    'codex-exe': { type: 'string' },
    'wsl-codex-home': { type: 'string' },
    'wsl-kopia-config': { type: 'string' },
    'wsl-kopia-snapshot': { type: 'string' },
    // A JSON report from an earlier run: only its eligible chats may be
    // deleted, so an approved preview is never widened by later changes.
    approved: { type: 'string' },
    apply: { type: 'boolean', default: false },
  },
});

if (values['wsl-codex-home']) {
  if (process.platform !== 'linux')
    throw new Error('Run the WSL purge inside WSL');
  for (const option of ['wsl-codex-home', 'wsl-kopia-config', 'codex-backup']) {
    if (!values[option] || !path.isAbsolute(values[option]))
      throw new Error(`Absolute --${option} required`);
  }
  if (!values['wsl-kopia-snapshot'])
    throw new Error('--wsl-kopia-snapshot is required');
  const { purgeWslCodex } = await import('../src/wslArchivePurge.ts');
  const rows = await purgeWslCodex(
    {
      codexHome: values['wsl-codex-home'],
      codexBackup: values['codex-backup'],
      kopiaConfig: values['wsl-kopia-config'],
    },
    {
      snapshotId: values['wsl-kopia-snapshot'],
      approvedFile: values.approved,
      apply: values.apply,
    },
    values['codex-exe'] ?? 'codex',
  );
  printReport(rows, 'wsl-codex');
  process.exitCode = rows.some((row) => row.status === 'failed') ? 1 : 0;
} else {
  await purgeDesktop();
}

async function purgeDesktop() {
  for (const name of ['config', 'codex-backup', 'claude-backup'])
    if (!values[name] || !path.isAbsolute(values[name]))
      throw new Error(`Absolute --${name} required`);

  const config = await loadCentralConfig(values.config);
  const options = {
    codexBackupDir: values['codex-backup'],
    claudeBackupDir: values['claude-backup'],
    kopiaReceiptDir:
      values['kopia-receipts'] ??
      path.join(
        process.env.LOCALAPPDATA ?? '',
        'KopiaBackup',
        'source-receipts',
      ),
    apply: values.apply,
  };
  const live = livePurgeDeps(config, installedCodex);
  if (values.approved) {
    const report = JSON.parse(await readFile(values.approved, 'utf8'));
    const approved = new Set(
      report.rows
        .filter((row) => row.status === 'eligible')
        .map((row) => row.key),
    );
    const chats = live.chats;
    live.chats = async () =>
      (await chats()).filter((chat) => approved.has(chat.key));
  }
  /**
   * Each deletion holds the dashboard's mutation lock on its own, so a long run
   * never blocks other actions for more than one chat. The server takes the
   * lock often but briefly, so a busy lock is waited for instead of failing.
   */
  async function locked(operation) {
    const deadline = Date.now() + 120_000;
    for (;;) {
      try {
        return await withCentralLock(config, operation);
      } catch (error) {
        if (error?.code !== 'EEXIST' || Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }
  const rows = await purgeArchivedChats(config, options, {
    ...live,
    deleteCodex: (id) => locked(() => live.deleteCodex(id)),
    deleteClaude: (chat) => locked(() => live.deleteClaude(chat)),
  });
  if (options.apply) {
    const stamp = new Date().toISOString().replaceAll(':', '-');
    await writeCentralJson(config, `archive-purge-${stamp}.json`, rows);
  }
  printReport(rows, 'desktop');
}

/** Locate the executable bundled with Codex Desktop unless an override was supplied. */
async function installedCodex() {
  if (values['codex-exe']) return values['codex-exe'];
  const { stdout } = await promisify(execFile)(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation',
    ],
    { windowsHide: true },
  );
  const root = stdout.trim().split(/\r?\n/).at(-1);
  if (!root) throw new Error('Codex Desktop is not installed');
  return path.join(root, 'app', 'resources', 'codex.exe');
}

function printReport(rows, mode) {
  const count = (status) => rows.filter((row) => row.status === status).length;
  console.log(
    JSON.stringify(
      {
        mode,
        apply: values.apply,
        archived: rows.length,
        eligible: count('eligible'),
        deleted: count('deleted'),
        failed: count('failed'),
        kept: count('kept'),
        rows,
      },
      null,
      2,
    ),
  );
}
