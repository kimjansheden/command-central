import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { z } from 'zod';
import type { CentralConfig, CentralRequest } from './config';
import type { Chat } from '../types';
import { ChatKey } from './config';
import { auditCentralMessage } from './transport';
import { writeCentralJson } from './storage';
import { centralLabel } from './model';
import { geminiRuntime, geminiWorkingCommand } from './geminiRuntime';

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
      source: z.enum(['claude', 'codex', 'gemini']),
      nativeId: z.string(),
      title: z.string(),
      project: z.string(),
      status: z.string(),
      touchedAtMs: z.number(),
      href: z.string().nullable(),
    })
    .optional(),
  folder: z.string(),
  familyId: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
});
export type CreatedChat = z.infer<typeof LaunchRecord>;

/** Reads only creation receipts owned by this server; no provider transcript files are read. */
export async function readCreatedChats(
  config: CentralConfig,
): Promise<CreatedChat[]> {
  const files = (await readdir(config.dataDir)).filter((file) =>
    /^launch-[0-9a-f-]{36}\.json$/.test(file),
  );
  return Promise.all(
    files.map(async (file) =>
      LaunchRecord.parse(
        JSON.parse(await readFile(path.join(config.dataDir, file), 'utf8')),
      ),
    ),
  );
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
  const caller = config.codexCallerThreadId ?? process.env.CODEX_THREAD_ID;
  if (!caller) throw new Error('Configure Codex caller context');
  const args = [
    path.join(
      config.skillsRoot,
      'codex-desktop-session-launcher/scripts/launch-session.mjs',
    ),
    '--caller-thread-id',
    caller,
    '--folder',
    request.folder,
    '--from',
    'Command Central operator',
    '--prompt-file',
    promptFile,
    '--wait-seconds',
    '0',
  ];
  if (request.title) args.push('--title', request.title);
  if (request.model) args.push('--model', request.model);
  if (request.effort) args.push('--thinking', request.effort);
  return [process.execPath, ...args];
}

/** Uses the existing Claude Desktop bootstrap/import command without assigning a role. */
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
  ];
  if (request.title) args.push('-Name', request.title);
  args.push('-Model', request.model || 'default');
  if (request.effort) args.push('-Effort', request.effort);
  return ['powershell.exe', ...args];
}

/** Maps native launcher identities into metadata without storing the first answer. */
async function launchDesktop(
  config: CentralConfig,
  request: CreateRequest,
  promptFile: string,
  run: Run,
): Promise<Chat> {
  const [executable, ...args] =
    request.provider === 'codex'
      ? codexCommand(config, request, promptFile)
      : claudeCommand(config, request, promptFile);
  const raw: unknown = JSON.parse(await run(executable!, args, request.folder));
  const nativeId =
    request.provider === 'codex'
      ? z.object({ threadId: z.uuid() }).parse(raw).threadId
      : z
          .object({ imported: z.literal(true), desktopSessionId: z.string() })
          .parse(raw).desktopSessionId;
  const key = ChatKey.parse(`${request.provider}:${nativeId}`);
  return {
    key,
    source: request.provider,
    nativeId,
    title: centralLabel(request.title || request.prompt).slice(0, 80),
    project: centralLabel(path.basename(request.folder)),
    status: 'unknown',
    touchedAtMs: Date.now(),
    href:
      request.provider === 'codex'
        ? `codex://threads/${nativeId}`
        : `claude://resume?session=${nativeId.replace(/^local_/, '')}`,
  };
}

/** Allocates a Gemini session id and waits for its first CLI turn before registering its metadata. */
async function launchGemini(
  config: CentralConfig,
  request: CreateRequest,
  run: Run,
): Promise<Chat> {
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

/** Persists intent before provider creation. Repeated ids return the recorded outcome without starting another chat. */
export async function createProviderChat(
  config: CentralConfig,
  request: CreateRequest,
  run: Run = runProcess,
): Promise<CreatedChat & { reused?: boolean }> {
  const file = `launch-${request.requestId}.json`;
  try {
    return {
      ...LaunchRecord.parse(
        JSON.parse(await readFile(path.join(config.dataDir, file), 'utf8')),
      ),
      reused: true,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!(await stat(request.folder)).isDirectory())
    throw new Error('Project folder required');
  if (request.provider === 'gemini' && !config.geminiCommand)
    throw new Error('Configure geminiCommand');
  if (request.provider !== 'gemini' && !config.skillsRoot)
    throw new Error('Configure skillsRoot');
  await auditCentralMessage(config, request.prompt);
  const record: CreatedChat = {
    requestId: request.requestId,
    state: 'creating',
    folder: request.folder,
    familyId: request.familyId,
    model: request.model,
    effort: request.effort,
  };
  await writeCentralJson(config, file, record);
  const privateDir = path.join(config.dataDir, 'launch-input');
  await mkdir(privateDir, { recursive: true });
  const promptFile = path.join(privateDir, `${request.requestId}.txt`);
  try {
    await writeFile(promptFile, request.prompt, 'utf8');
    if (request.provider === 'gemini') {
      record.chat = await launchGemini(config, request, run);
    } else record.chat = await launchDesktop(config, request, promptFile, run);
    record.state = 'created';
  } catch {
    record.state = 'indeterminate';
  } finally {
    const { unlink } = await import('node:fs/promises');
    await unlink(promptFile).catch(() => {});
  }
  await writeCentralJson(config, file, record);
  return record;
}
