import { extraSource } from '../shared/extraSources';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { writeWholeFile } from './wholeFile';
import { z } from 'zod';
import type { CentralConfig } from './config';
import type { Chat } from '../types';
import { centralSources } from './sources';
import { changeClaudeStart } from './claudeStarts';
import { geminiSession } from './geminiHistory';
import { readCodexTitles } from './codexTitles';
import { readJsonProcess } from './jsonProcess';

/** Replaces only a native metadata field, retaining unrecognized provider fields and refusing a changed file. */
export async function updateNativeMetadata(
  file: string,
  identity: { field: string; id: string },
  value: string | boolean,
): Promise<void> {
  const signature = await stat(file);
  const raw = await readFile(file, 'utf8');
  const record = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (record['sessionId'] !== identity.id)
    throw new Error('Native identity changed');
  record[identity.field] = value;
  const current = await stat(file);
  if (
    current.mtimeMs !== signature.mtimeMs ||
    current.size !== signature.size ||
    (await readFile(file, 'utf8')) !== raw
  )
    throw new Error('Native metadata changed');
  await writeWholeFile(file, `${JSON.stringify(record)}\n`);
  const saved = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await readFile(file, 'utf8')));
  if (saved['sessionId'] !== identity.id || saved[identity.field] !== value)
    throw new Error('Native title not confirmed');
}

/**
 * Codex uses its running Desktop API; Claude and Gemini update their enumerated native metadata while
 * idle. A Claude session started here has no such file, so its launch record is updated under the same rule.
 */
export async function renameNativeChat(
  config: CentralConfig,
  chat: Chat,
  title: string,
): Promise<void> {
  if (extraSource(chat.source)) throw Error('Byt namn i leverantörens app.');
  if (chat.source === 'codex') {
    if (!config.bridgeRoot) throw new Error('Codex Desktop bridge unavailable');
    const result = await readJsonProcess(
      [
        process.execPath,
        fileURLToPath(
          new URL('../scripts/codex-chat-action.mjs', import.meta.url),
        ),
        config.bridgeRoot,
      ],
      JSON.stringify({ nativeId: chat.nativeId, title }),
      (value) => value,
      true,
    );
    if (
      !z.object({ ok: z.literal(true) }).safeParse(result).success ||
      (await readCodexTitles(config.codexHome)).get(chat.nativeId) !== title
    )
      throw new Error('Codex title not confirmed');
    return;
  }
  if (chat.status === 'working')
    throw new Error('Wait for the active turn to finish');
  if (chat.source === 'claude-cli')
    return changeClaudeStart(config, chat.nativeId, { title });
  if (chat.source === 'claude') {
    const file = centralSources(config).claude.sessionFileOf(chat.nativeId);
    if (!file) throw new Error('Claude session unavailable');
    await updateNativeMetadata(
      file,
      { field: 'title', id: chat.nativeId },
      title,
    );
    return;
  }
  const session = await geminiSession(config, chat.nativeId);
  await updateNativeMetadata(
    session.file,
    { field: 'summary', id: chat.nativeId },
    title,
  );
}
