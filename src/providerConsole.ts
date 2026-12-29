import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { glob, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { startFolder } from './startFolders';

const providers = ['antigravity', 'kimi', 'grok', 'grok-bot', 'muse'] as const;
type Provider = (typeof providers)[number];
const session = /^(?:session_)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const consoleRequest = z
  .object({
    action: z.literal('provider-console'),
    provider: z.enum(providers),
    operation: z.enum([
      'list',
      'catalog',
      'desktop',
      'ide',
      'terminal',
      'send',
      'stop',
      'history',
      'follow',
      'search',
      'versions',
    ]),
    id: z.uuid().optional(),
    session: z.string().regex(session).optional(),
    folder: z.string().max(2048).optional(),
    text: z.string().trim().min(1).max(20000).optional(),
  })
  .strict();
type Request = z.infer<typeof consoleRequest>;
type Run = {
  id: string;
  provider: Provider;
  folder: string;
  session?: string;
  state: string;
  response?: string;
  child?: ChildProcess;
  started: number;
};
const runs = new Map<string, Run>();
const execute = promisify(execFile);
const local = process.env.LOCALAPPDATA || '';
const programs = path.join(local, 'Programs');
const desktop = {
  antigravity: 'antigravity/Antigravity.exe',
  kimi: 'Kimi Code/Kimi Code.exe',
  grok: 'cursor/Cursor.exe',
  'grok-bot': 'Grok Bot/Grok Bot.exe',
  muse: '',
};
function desktopPath(provider: Provider, ide = false) {
  if (ide && provider !== 'antigravity') throw Error('Separat IDE saknas');
  const file = ide ? 'Antigravity IDE/Antigravity IDE.exe' : desktop[provider];
  return file && local ? path.join(programs, file) : '';
}
function cli(provider: Exclude<Provider, 'grok-bot'>): string[] {
  const file = path.join(
    process.env.APPDATA || '',
    'npm/node_modules/@moonshot-ai/kimi-code/dist/main.mjs',
  );
  if (provider === 'kimi' && existsSync(file)) return [process.execPath, file];
  if (provider === 'grok' && local) {
    const packages = path.join(local, 'Microsoft/WinGet/Packages');
    const pkg =
      existsSync(packages) &&
      readdirSync(packages).find((d) => d.startsWith('xAI.GrokBuild_'));
    if (pkg) return [path.join(packages, pkg, 'grok.exe')];
  }
  const bin = { antigravity: 'agy', grok: 'grok', muse: 'muse', kimi: 'kimi' }[
    provider
  ];
  const installed = {
    antigravity: 'agy/bin/agy.exe',
    grok: 'Microsoft/WinGet/Links/grok.exe',
    muse: 'Programs/MuseCode/muse.exe',
    kimi: '',
  }[provider];
  return [
    installed && local && existsSync(path.join(local, installed))
      ? path.join(local, installed)
      : bin,
  ];
}
async function launch(bin: string, args: string[], cwd?: string) {
  const child = spawn(bin, args, {
    cwd,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  return { state: 'started' };
}
export function providerRun(id: string) {
  const run = runs.get(id);
  return run ? view(run) : undefined;
}
function view(run: Run) {
  const { id, provider, folder, session, state, response, started } = run;
  return {
    id,
    provider,
    folder: provider === 'grok-bot' ? 'Grok Bot · molnet' : folder,
    session,
    state,
    response,
    started,
  };
}
const receipt = z.object({
  status: z.string(),
  session: z.string().regex(session).nullable(),
  response: z.string().optional(),
  provider: z.enum(providers),
});
export function parseReply(raw: string, provider: Provider, target?: string) {
  const data = receipt.parse(JSON.parse(raw));
  if (
    data.provider !== provider ||
    (target && data.session && data.session !== target)
  )
    throw Error('Fel session');
  if (data.status === 'replied' && (!data.session || !data.response?.trim()))
    throw Error('Svar saknas');
  return data;
}
function start(run: Run, bridge: string, text: string) {
  const target = run.provider + '.' + (run.session ?? 'new');
  const child = execFile(
    process.execPath,
    [
      bridge,
      'send',
      '--to',
      target,
      '--from',
      'command-central.operator',
      '--from-role',
      'Commander-in-Chief',
      '--to-role',
      'Worker',
      '--message',
      text,
      '--json',
    ],
    { cwd: run.folder, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    (err, out) => {
      run.child = undefined;
      if (run.state === 'stopping') {
        run.state = 'stopped';
        return;
      }
      try {
        if (err) throw Error('Bridge exited');
        const result = parseReply(out, run.provider, run.session);
        const expected =
          /^Reply only with (ACK-[a-f0-9-]{36})\. Use no tools\.$/.exec(
            text,
          )?.[1];
        run.state =
          expected && result.status === 'replied'
            ? result.response?.trim() === expected
              ? 'acknowledged'
              : 'mismatch'
            : result.status;
        run.session = result.session ?? run.session;
        run.response = result.response;
      } catch {
        run.state = 'unconfirmed';
      }
    },
  );
  run.child = child;
  let line = '';
  child.stderr?.setEncoding('utf8').on('data', (s: string) => {
    line = (line + s).slice(-4096);
    const id = line
      .split('Bridge session ' + run.provider + '.')[1]
      ?.split(/\r?\n/)[0];
    if (id && session.test(id) && !run.session) run.session = id;
  });
}
function journal(provider: Provider) {
  return path.join(
    homedir(),
    '.local/state/agent-channel-bridge/live',
    provider,
  );
}
export function resumeArgs(provider: Provider, id?: string) {
  if (provider === 'grok-bot') throw Error('Grok Bot använder molnrutiner.');
  if (!id) return [];
  if (!session.test(id) || (provider !== 'kimi' && id.startsWith('session_')))
    throw Error('Fel sessions-ID');
  return [
    {
      antigravity: '--conversation',
      kimi: '--session',
      grok: '--resume',
      muse: 'resume',
    }[provider],
    id,
  ];
}

export async function providerFiles(provider: Provider, home = homedir()) {
  const stores: Record<Provider, [string, string][]> = {
    antigravity: ['antigravity', 'antigravity-cli', 'antigravity-ide'].map(
      (name) => [path.join(home, '.gemini', name), 'conversations/*.db'],
    ),
    kimi: [
      [
        process.env.KIMI_CODE_HOME || path.join(home, '.kimi-code'),
        'sessions/*/*/agents/main/wire.jsonl',
      ],
    ],
    'grok-bot': [
      [
        path.join(home, '.local/state/agent-channel-bridge/live/grok-bot'),
        '*.jsonl',
      ],
    ],
    grok: [
      [
        process.env.GROK_HOME || path.join(home, '.grok'),
        'sessions/*/*/chat_history.jsonl',
      ],
    ],
    muse: [
      [path.join(home, '.local/share/muse'), 'sessions/*/*/*/*/session.jsonl'],
    ],
  };
  const results = new Map<string, { time: number; file: string }>();
  const bridge = path.join(
    home,
    '.local/state/agent-channel-bridge/live',
    provider,
  );
  if (provider !== 'grok-bot') stores[provider].push([bridge, '*.jsonl']);
  for (const [cwd, pattern] of stores[provider]) {
    if (!existsSync(cwd)) continue;
    for await (const file of glob(pattern, { cwd })) {
      const parts = file.split(path.sep);
      const id =
        cwd === bridge
          ? path.basename(file, '.jsonl')
          : provider === 'antigravity'
            ? path.basename(file, '.db')
            : parts.at(provider === 'kimi' ? -4 : -2);
      if (!id || !session.test(id)) continue;
      const info = await stat(path.join(cwd, file)).catch(() => null);
      if (!info?.isFile() || results.has(id)) continue;
      let transcript = path.join(cwd, file);
      if (provider === 'antigravity' && cwd !== bridge) {
        transcript = path.join(
          cwd,
          'brain',
          id,
          '.system_generated/logs/transcript.jsonl',
        );
        if (!existsSync(transcript)) continue;
      }
      results.set(id, { file: transcript, time: info.mtimeMs });
    }
  }
  return results;
}
export async function nativeCatalog(provider: Provider, home = homedir()) {
  const results = await providerFiles(provider, home);
  return [...results]
    .map(([session, { time }]) => ({ session, time }))
    .sort((a, b) => b.time - a.time);
}

async function list(provider: Provider, ready: boolean) {
  const directory = journal(provider);
  const files = await readdir(directory).catch(() => [] as string[]);
  const sessions = await Promise.all(
    files
      .filter((f) => f.endsWith('.jsonl') && session.test(f.slice(0, -6)))
      .map(async (f) => ({
        session: f.slice(0, -6),
        time:
          (await stat(path.join(directory, f)).catch(() => null))?.mtimeMs ?? 0,
      })),
  );
  return {
    ready,
    desktop: existsSync(desktopPath(provider)),
    ide: provider === 'antigravity' && existsSync(desktopPath(provider, true)),
    sessions: sessions.sort((a, b) => b.time - a.time),
    runs: [...runs.values()]
      .filter((r) => r.provider === provider)
      .reverse()
      .map(view),
  };
}
const entry = z.object({
  role: z.string(),
  session: z.string(),
  text: z.string(),
  source: z.string(),
});
async function history(root: string, r: Request) {
  if (r.operation === 'follow') {
    if (!r.session || !r.id) throw Error('Välj en session');
    const native = !existsSync(
      path.join(journal(r.provider), r.session + '.jsonl'),
    );
    const script = path.join(
      root,
      'agent-chat-follow/scripts/follow_agent_chat.py',
    );
    const { stdout } = await execute(
      'python',
      [
        '-B',
        '-X',
        'utf8',
        script,
        '--provider',
        r.provider,
        '--session-id',
        r.session,
        '--wait-seconds',
        '0',
        '--consumer',
        'central-' + r.id,
        '--start',
        'now',
        ...(native ? ['--native'] : []),
      ],
      { windowsHide: true, timeout: 10000, maxBuffer: 8388608 },
    );
    const batch = z
      .object({
        events: z.array(
          z.object({
            role: z.string().optional(),
            text: z.string().optional(),
          }),
        ),
      })
      .parse(JSON.parse(stdout));
    return {
      entries: batch.events
        .filter((e) => e.text)
        .map((e) => ({
          role: e.role ?? 'event',
          session: r.session,
          text: e.text,
          source: native ? 'CLI' : 'Bridge',
        })),
    };
  }
  if (r.operation === 'history' && !r.session) throw Error('Välj en session');
  if (r.operation === 'search' && !r.text) throw Error('Ange sökord');
  const script = path.join(
    root,
    'agent-chat-follow/scripts/provider_history.py',
  );
  const args = [
    '-B',
    '-X',
    'utf8',
    script,
    'recall',
    r.provider,
    '--limit',
    '250',
    ...(r.session ? ['--session', r.session] : []),
    ...(r.text ? ['--query=' + r.text] : []),
  ];
  const result = await execute('python', args, {
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 4194304,
  }).catch((e: unknown) => {
    if (
      e instanceof Error &&
      'code' in e &&
      e.code === 1 &&
      'stderr' in e &&
      !e.stderr
    )
      return { stdout: '' };
    throw Error(
      'Historiken kunde inte läsas. Kontrollera Python och agent-chat-follow.',
    );
  });
  return {
    entries: result.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => entry.parse(JSON.parse(line))),
  };
}
export async function providerConsole(root: string | undefined, r: Request) {
  const bridge = path.join(
    root ?? '',
    'agent-channel-bridge/scripts/mailbox_send.mjs',
  );
  const ready =
    !!root &&
    existsSync(
      path.join(
        path.dirname(bridge),
        r.provider === 'grok-bot' ? 'grok_bot.py' : 'provider_turn.mjs',
      ),
    ) &&
    existsSync(bridge);
  const provider = r.provider;
  if (provider === 'grok-bot') {
    if (r.operation === 'stop') throw Error('Stoppa molnkörningen i Grok Bot.');
    if (r.operation === 'versions') {
      const exe = desktopPath(provider);
      if (!existsSync(exe)) throw Error('Grok Bot saknas');
      const { stdout } = await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-Item -LiteralPath $env:CC_BOT_EXE).VersionInfo.ProductVersion',
        ],
        {
          env: { ...process.env, CC_BOT_EXE: exe },
          windowsHide: true,
          timeout: 10000,
        },
      );
      return { version: 'Grok Bot ' + stdout.trim() };
    }
    if (r.operation === 'terminal') {
      const setup = path.join(path.dirname(bridge), 'setup-grok-bot.ps1');
      if (!ready || !existsSync(setup))
        throw Error('Installera Grok Bot-adaptern i agent-channel-bridge.');
      return launch('wt.exe', [
        '-w',
        'new',
        'new-tab',
        'powershell.exe',
        '-NoProfile',
        '-NoExit',
        '-File',
        setup,
      ]);
    }
  }
  if (r.operation === 'catalog')
    return { sessions: await nativeCatalog(provider) };
  if (r.operation === 'list') return list(provider, ready);
  if (r.operation === 'versions' && provider !== 'grok-bot') {
    const [bin, ...args] = cli(provider);
    const { stdout, stderr } = await execute(bin!, [...args, '--version'], {
      windowsHide: true,
      timeout: 10000,
    });
    return { version: (stdout || stderr).trim().slice(0, 150) };
  }
  if (r.operation === 'desktop' || r.operation === 'ide') {
    if (provider === 'muse' && r.operation === 'desktop')
      return launch('explorer.exe', ['https://muse.ai/']);
    const app = desktopPath(provider, r.operation === 'ide');
    if (!existsSync(app)) throw Error('Skrivbordsappen saknas');
    const project =
      r.folder && (provider === 'grok' || r.operation === 'ide')
        ? await startFolder(r.folder)
        : undefined;
    return launch(app, project ? [project] : []);
  }
  if (r.operation === 'terminal' && provider !== 'grok-bot') {
    if (
      r.session &&
      [...runs.values()].some(
        (t) => t.provider === provider && t.session === r.session && t.child,
      )
    )
      throw Error('Sessionen arbetar redan');
    const [bin, ...args] = cli(provider);
    return launch(
      'wt.exe',
      [
        '-w',
        'new',
        'new-tab',
        '-d',
        '.',
        bin!,
        ...args,
        ...resumeArgs(provider, r.session),
      ],
      await startFolder(r.folder ?? ''),
    );
  }
  if (
    (r.operation === 'follow' ||
      r.operation === 'history' ||
      r.operation === 'search') &&
    !root
  )
    throw Error('Konfigurera skillsRoot');
  if (
    r.operation === 'follow' ||
    r.operation === 'history' ||
    r.operation === 'search'
  )
    return history(root ?? '', r);
  if (!r.id) throw Error('Uppdrags-ID saknas');
  const known = runs.get(r.id);
  if (known && known.provider !== provider) throw Error('Fel leverantör');
  if (r.operation === 'stop') {
    if (!known?.child?.pid || known.state !== 'running')
      throw Error('Ingen aktiv körning');
    known.state = 'stopping';
    try {
      await execute(
        'taskkill.exe',
        ['/PID', String(known.child.pid), '/T', '/F'],
        { windowsHide: true },
      );
    } catch {
      if (known.child) known.state = 'running';
      throw Error('Stopp kunde inte bekräftas');
    }
    return view(known);
  }
  if (known) return view(known);
  const directory = provider === 'grok-bot' ? homedir() : r.folder;
  if (!ready || !r.text || !directory || !path.isAbsolute(directory))
    throw Error('Kontrollera brygga, projektmapp och uppdrag');
  const folder = await startFolder(directory);
  const existing = runs.get(r.id);
  if (existing) return view(existing);
  if (
    r.session &&
    [...runs.values()].some(
      (t) => t.provider === provider && t.session === r.session && t.child,
    )
  )
    throw Error('Sessionen arbetar redan');
  const run: Run = {
    id: r.id,
    folder,
    provider,
    session: r.session,
    state: 'running',
    started: Date.now(),
  };
  start(run, bridge, r.text);
  runs.set(run.id, run);
  const finished = [...runs.values()].filter((t) => !t.child);
  for (const old of finished.slice(0, -50)) runs.delete(old.id);
  return view(run);
}
