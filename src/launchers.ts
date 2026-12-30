import { extraSource } from '../shared/extraSources';
import { providerStarts, launchExtra } from './providerStart';
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { z } from 'zod';
import type { CentralConfig, CentralRequest } from './config';
import type { Chat } from '../types';
import { ChatKey } from './config';
import { auditCentralMessage } from './transport';
import { writeCentralJson } from './storage';
import { DaybreakOutcome, daybreakArguments, daybreakNote } from './daybreak';
import { centralLabel } from './model';
import { geminiRuntime, geminiWorkingCommand } from './geminiRuntime';
import { Refused } from './refused';
import { startFolder } from './startFolders';

type CreateRequest = Extract<CentralRequest, { action: 'create-chat' }>;
type Run = (
  file: string,
  args: string[],
  folder: string,
  env?: NodeJS.ProcessEnv,
) => Promise<string>;
const exec = promisify(execFile);

/** Launcher stdout is parsed in memory; provider answers and diagnostics never enter metadata storage. */
const runProcess: Run = async (file, args, cwd, env) => {
  const result = await exec(file, args, {
    cwd,
    ...(env ? { env } : {}),
    windowsHide: true,
    timeout: 600000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout;
};

const LaunchRecord = z.object({
  requestId: z.uuid(),
  state: z.enum(['creating', 'created', 'indeterminate']),
  chat: z
    .object({
      key: ChatKey,
      source: z.enum([
        'grok',
        'grok-bot',
        'kimi',
        'muse',
        'antigravity',
        'claude',
        'claude-cli',
        'codex',
        'gemini',
      ]),
      nativeId: z.string(),
      title: z.string(),
      project: z.string(),
      status: z.string(),
      touchedAtMs: z.number(),
      href: z.string().nullable(),
      // Kept here only for chats without a provider file of their own.
      archived: z.boolean().optional(),
      deleted: z.boolean().optional(),
    })
    .optional(),
  folder: z.string(),
  familyId: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  daybreak: z.boolean().optional(),
  /** What the chat did not get as chosen, in the operator's words. */
  note: z.string().optional(),
  /** The mode the launcher reported for a Claude session, which a later turn of the chat also gets. */
  permissionMode: z.string().optional(),
});
export type CreatedChat = z.infer<typeof LaunchRecord>;

/** Reads only creation receipts owned by this server; no provider transcript files are read. */
export async function readLaunchRecords(
  config: CentralConfig,
): Promise<{ records: CreatedChat[]; unreadable: number }> {
  const files = (await readdir(config.dataDir)).filter((file) =>
    /^launch-[0-9a-f-]{36}\.json$/.test(file),
  );
  const reads = await Promise.allSettled(
    files.map(async (file) =>
      LaunchRecord.parse(
        JSON.parse(await readFile(path.join(config.dataDir, file), 'utf8')),
      ),
    ),
  );
  const records = reads.flatMap((read) =>
    read.status === 'fulfilled' ? [read.value] : [],
  );
  return { records, unreadable: reads.length - records.length };
}

/** The readable creation receipts; the started Claude source reports unreadable ones as its failure. */
export async function readCreatedChats(
  config: CentralConfig,
): Promise<CreatedChat[]> {
  return (await readLaunchRecords(config)).records;
}

/** Gemini uses its existing CLI authentication and an explicit session id; arguments are never evaluated as shell text. */
export async function runGemini(
  config: CentralConfig,
  folder: string,
  id: string,
  message: string,
  resume: boolean,
  run: Run = runProcess,
  choice: Pick<CreateRequest, 'model' | 'effort'> & { home?: string } = {},
): Promise<void> {
  const command = config.geminiCommand;
  if (!command?.[0]) throw new Error('Configure geminiCommand');
  const args = [
    resume ? '--resume' : '--session-id',
    id,
    '--prompt',
    message,
    '--output-format',
    'json',
  ];
  if (choice.model) args.push('--model', choice.model);
  if (!choice.effort) {
    const launch = await geminiWorkingCommand(config, [...command, ...args], {
      folder,
      ...(choice.home ? { home: choice.home } : {}),
    });
    if (launch.env)
      await run(
        launch.command[0]!,
        launch.command.slice(1),
        launch.folder,
        launch.env,
      );
    else await run(launch.command[0]!, launch.command.slice(1), launch.folder);
    return;
  }
  const runtime = await geminiRuntime(config, 'gemini-run.mjs');
  const launch = await geminiWorkingCommand(
    config,
    [
      ...runtime.command,
      '--model',
      choice.model!,
      '--effort',
      choice.effort,
      '--',
      ...runtime.provider,
      ...args,
    ],
    { folder, ...(choice.home ? { home: choice.home } : {}) },
  );
  if (launch.env)
    await run(
      launch.command[0]!,
      launch.command.slice(1),
      launch.folder,
      launch.env,
    );
  else await run(launch.command[0]!, launch.command.slice(1), launch.folder);
}

/** Maps the existing native launchers' verified identity fields into a metadata-only chat. */
function codexCommand(
  config: CentralConfig,
  request: CreateRequest,
  promptFile: string,
): string[] {
  if (!config.skillsRoot) throw new Error('Configure skillsRoot');
  const args = [
    path.join(
      config.skillsRoot,
      'codex-desktop-session-launcher/scripts/launch-session.mjs',
    ),
    '--folder',
    request.folder,
    '--from',
    'Command Central operator',
    '--prompt-file',
    promptFile,
    '--wait-seconds',
    '0',
  ];
  // Naming the thread persists it so Desktop can load it for the first message.
  args.push('--title', launchTitle(request));
  if (request.model) args.push('--model', request.model);
  if (request.effort) args.push('--thinking', request.effort);
  args.push(...daybreakArguments(request.daybreak));
  return [process.execPath, ...args];
}

/**
 * Starts a live Claude Code session through the session launcher without assigning a role. The
 * request id is its task key, so a repeated request never starts a second session, and the launcher
 * decides the permission mode.
 */
function claudeCommand(
  config: CentralConfig,
  request: CreateRequest,
  promptFile: string,
): string[] {
  if (!config.skillsRoot) throw new Error('Configure skillsRoot');
  const args = [
    '-NoProfile',
    '-File',
    path.join(
      config.skillsRoot,
      'claude-desktop-session-launcher/scripts/launch_desktop_session.ps1',
    ),
    '-Folder',
    request.folder,
    '-PromptFile',
    promptFile,
    '-TaskKey',
    request.requestId,
    '-FromCommandCentral',
  ];
  if (request.title) args.push('-Name', request.title);
  args.push('-Model', request.model || 'default');
  if (request.effort) args.push('-Effort', request.effort);
  return ['powershell.exe', ...args];
}

/**
 * A launcher can return a native identity on a non-zero exit. Read its receipt
 * to distinguish a known thread from a confirmed start.
 */
function launcherReceipt(error: unknown): string {
  const { stdout } = Object(error) as { stdout?: unknown };
  if (typeof stdout === 'string' && stdout.trim()) return stdout;
  throw error;
}

const CodexReceipt = z.object({
  threadId: z.uuid(),
  promptDelivered: z.boolean().optional(),
  state: z.string().optional(),
  daybreak: DaybreakOutcome.optional(),
});
const ClaudeReceipt = z
  .object({
    working: z.boolean(),
    sessionId: z.uuid(),
    launcherExitCode: z.number().optional(),
    transcriptPermissionMode: z.string().nullish(),
    requestedPermissionMode: z.string().nullish(),
  })
  // Exit code 5: the session has its assignment, but no answer was seen in time.
  .refine((receipt) => receipt.working || receipt.launcherExitCode === 5);

function launchTitle(request: CreateRequest): string {
  return request.title || centralLabel(request.prompt).slice(0, 80).trimEnd();
}

/**
 * Maps native launcher identities into metadata without storing the receipt or an answer. A Claude
 * session that may be running is listed although its start is unconfirmed, so it can be followed.
 */
async function launchDesktop(
  config: CentralConfig,
  request: CreateRequest,
  promptFile: string,
  run: Run,
): Promise<Pick<CreatedChat, 'chat' | 'state' | 'permissionMode' | 'note'>> {
  const [executable, ...args] =
    request.provider === 'codex'
      ? codexCommand(config, request, promptFile)
      : claudeCommand(config, request, promptFile);
  const codex = request.provider === 'codex';
  const raw: unknown = JSON.parse(
    await run(executable!, args, request.folder).catch(launcherReceipt),
  );
  const claude = codex ? null : ClaudeReceipt.parse(raw);
  const launched: z.infer<typeof CodexReceipt> = claude
    ? { threadId: claude.sessionId }
    : CodexReceipt.parse(raw);
  const nativeId = launched.threadId;
  const note = daybreakNote(launched.daybreak);
  const source = codex ? 'codex' : 'claude-cli';
  // Without an answer there is only the requested mode, which the launcher checked before the assignment.
  const permissionMode =
    claude?.transcriptPermissionMode ?? claude?.requestedPermissionMode;
  return {
    state:
      claude?.working === false ||
      launched.promptDelivered === false ||
      launched.state === 'verification_failed'
        ? 'indeterminate'
        : 'created',
    ...(permissionMode ? { permissionMode } : {}),
    ...(note ? { note } : {}),
    chat: {
      key: ChatKey.parse(`${source}:${nativeId}`),
      source,
      nativeId,
      title: centralLabel(launchTitle(request)).slice(0, 80),
      project: centralLabel(path.basename(request.folder)),
      status: 'unknown',
      touchedAtMs: Date.now(),
      // Opening the Claude session through a link would start a second process for it.
      href: codex ? `codex://threads/${nativeId}` : null,
    },
  };
}

/** Allocates a Gemini session id and waits for its first CLI turn before registering its metadata. */
async function launchGemini(
  config: CentralConfig,
  request: CreateRequest,
  run: Run,
): Promise<Chat & { source: 'gemini' }> {
  const id = crypto.randomUUID();
  await runGemini(
    config,
    request.folder,
    id,
    request.prompt,
    false,
    run,
    request,
  );
  return {
    key: `gemini:${id}`,
    source: 'gemini',
    nativeId: id,
    title: centralLabel(request.title || request.prompt).slice(0, 80),
    project: centralLabel(path.basename(request.folder)),
    status: 'idle',
    touchedAtMs: Date.now(),
    href: null,
  };
}

type RecordedChat = CreatedChat & { reused?: boolean };

/** The recorded outcome of an earlier creation request with this id, or null when there is none. */
export async function recordedLaunch(
  config: CentralConfig,
  requestId: string,
): Promise<RecordedChat | null> {
  try {
    const file = path.join(config.dataDir, `launch-${requestId}.json`);
    const record = LaunchRecord.parse(JSON.parse(await readFile(file, 'utf8')));
    return { ...record, reused: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Persists intent before provider creation. Repeated ids return the recorded outcome without starting another chat. */
export async function createProviderChat(
  config: CentralConfig,
  requested: CreateRequest,
  run: Run = runProcess,
): Promise<RecordedChat> {
  const recorded = await recordedLaunch(config, requested.requestId);
  if (recorded) return recorded;
  const file = `launch-${requested.requestId}.json`;
  const request = { ...requested, folder: await startFolder(requested.folder) };
  if (
    extraSource(request.provider) &&
    !providerStarts(config).includes(request.provider)
  )
    throw new Refused(
      'Den här klienten kräver en konfigurerad Agent Bridge och lokal historik.',
    );
  if (request.provider === 'gemini' && !config.geminiCommand)
    throw new Refused(
      'Gemini kan inte startas från den här datorn: geminiCommand saknas i konfigurationen. Ingen chatt startades.',
    );
  if (request.provider !== 'gemini' && !config.skillsRoot)
    throw new Refused(
      'Claude och Codex kan inte startas från den här datorn: skillsRoot saknas i konfigurationen. Ingen chatt startades.',
    );
  await auditCentralMessage(config, request.prompt);
  const record: CreatedChat = {
    requestId: request.requestId,
    state: 'creating',
    folder: request.folder,
    familyId: request.familyId,
    model: request.model,
    effort: request.effort,
    daybreak: request.daybreak,
  };
  await writeCentralJson(config, file, record);
  const privateDir = path.join(config.dataDir, 'launch-input');
  await mkdir(privateDir, { recursive: true });
  const promptFile = path.join(privateDir, `${request.requestId}.txt`);
  try {
    await writeFile(promptFile, request.prompt, 'utf8');
    if (extraSource(request.provider))
      Object.assign(
        record,
        await launchExtra(config, request.provider, request),
      );
    else if (request.provider === 'gemini') {
      record.chat = await launchGemini(config, request, run);
      record.state = 'created';
    } else
      Object.assign(
        record,
        await launchDesktop(config, request, promptFile, run),
      );
  } catch {
    record.state = 'indeterminate';
  } finally {
    const { unlink } = await import('node:fs/promises');
    await unlink(promptFile).catch(() => {});
  }
  await writeCentralJson(config, file, record);
  return record;
}
