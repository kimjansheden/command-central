import {
  execFile,
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { CentralConfig } from './config';
import { Refused } from './refused';
import { DELIVERY_TIMEOUT_MS, DaybreakOutcome, daybreakNote } from './daybreak';
import type { CentralReceipt } from './storage';
import { hasCodexReply } from '../chat-core/main/sources/codex/conversationPage';
import { createNodeReadOnlyFs } from '../chat-core/main/sources/fs';

const exec = promisify(execFile);
const metadataScript = fileURLToPath(
  new URL('../scripts/lib/central-bridge-metadata.mjs', import.meta.url),
);

/** Child commands receive argv and stdin without a shell; no command text is constructed. */
export async function centralProcess(
  argv: string[],
  timeout = 30000,
): Promise<string> {
  const executable = argv[0];
  if (!executable) throw new Error('Missing executable');
  const result = await exec(executable, argv.slice(1), {
    windowsHide: true,
    timeout,
    maxBuffer: 1024 * 1024,
  });
  return result.stdout;
}

export async function publishOperatorVerifier(
  bridgeRoot: string,
  url: string,
): Promise<void> {
  await centralProcess([
    process.execPath,
    metadataScript,
    bridgeRoot,
    'publish-operator-verifier',
    url,
  ]);
}

/** The audit script ends with this code when it stops a text; any other failure is its own. */
const AUDIT_STOPPED = 2;

/** Why a message did not pass the audit, with the passages that the script quotes from it. */
function auditRefusal(error: unknown): Refused {
  const { code, stderr } = Object(error) as {
    code?: unknown;
    stderr?: unknown;
  };
  if (code !== AUDIT_STOPPED)
    return new Refused(
      'Granskningen av meddelandet kunde inte köras. Inget skickades.',
      { cause: error },
    );
  // The script prints each passage as a JSON string, in which a quotation mark of its own is escaped.
  const quoted = [...String(stderr).matchAll(/\] ("(?:[^"\\]|\\.)*")/g)]
    .map(([, passage]) => passage)
    .slice(0, 3);
  return new Refused(
    `Granskningen stoppade meddelandet${quoted.length ? ` för ${quoted.join(', ')}` : ''}. Skriv om det och försök igen. Inget skickades.`,
  );
}

/** Audits the exact outgoing body before invoking the existing bridge; failures send nothing. */
export async function auditCentralMessage(
  config: CentralConfig,
  message: string,
  run = centralProcess,
): Promise<void> {
  if (!config.auditScript)
    throw new Refused(
      'Granskningen av meddelanden är inte inställd (auditScript). Inget skickades.',
    );
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'command-central-audit-'),
  );
  try {
    const file = path.join(temporary, 'message.txt');
    await writeFile(file, message, 'utf8');
    await run([
      process.execPath,
      config.auditScript,
      file,
      '--audience',
      'Selected AI chat recipients',
      '--purpose',
      'Deliver the operator request to the selected chats',
    ]);
  } catch (error) {
    throw auditRefusal(error);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

const DeliverySchema = z.object({
  status: z
    .enum([
      'delivered',
      'pending',
      'accepted',
      'sent',
      'undeliverable',
      'indeterminate',
    ])
    .transform((status) => (status === 'sent' ? 'accepted' : status)),
  id: z.string().optional(),
  reason: z.string().optional(),
  daybreak: DaybreakOutcome.optional(),
});

/** Why the bridge sent nothing, for the reasons that concern a choice made with the message. */
const REFUSALS: Record<string, string> = {
  'chat-running':
    'Chatten arbetar. Ändra Daybreak när den är klar med sin omgång.',
  'daybreak-not-set': 'Codex tog inte emot Daybreak-valet för chatten.',
};

/** The part of a bridge result that a receipt keeps, with a refused or unused choice explained. */
function deliveryOutcome({
  reason = '',
  daybreak,
  ...delivery
}: z.infer<typeof DeliverySchema>) {
  const refusal = REFUSALS[reason];
  if (delivery.status === 'undeliverable' && refusal)
    return { ...delivery, status: 'blocked' as const, reason: refusal };
  const note = daybreakNote(daybreak);
  return note ? { ...delivery, note } : delivery;
}

/**
 * Reuses mailbox_send's wake, signing and receipt contract; caller role guards
 * remain active. `turnArguments` are bridge options for the turn the message
 * starts, such as a Codex thread's model or how an ended session is resumed.
 * A choice that the turn cannot take is reported as blocked, with nothing sent.
 */
export async function deliverCentralMessage(
  config: CentralConfig,
  target: string,
  message: string,
  desktopSessionId?: string,
  run = centralProcess,
  operatorTicket?: string,
  turnArguments: string[] = [],
) {
  if (!config.bridgeRoot)
    throw new Error('Configure bridgeRoot before sending');
  const { role } = z
    .object({ role: z.string() })
    .parse(
      JSON.parse(
        await run([
          process.execPath,
          metadataScript,
          config.bridgeRoot,
          'role',
          target,
        ]),
      ),
    );
  const command = [
    process.execPath,
    path.join(config.bridgeRoot, 'scripts', 'mailbox_send.mjs'),
    'send',
    '--to',
    target,
    ...(desktopSessionId ? ['--desktop-session', desktopSessionId] : []),
    ...(operatorTicket ? ['--operator-ticket', operatorTicket] : []),
    ...turnArguments,
    '--from',
    'command-central.operator',
    '--from-role',
    'Commander-in-Chief',
    '--to-role',
    role,
    '--message',
    message,
    '--wait-timeout',
    '2',
    '--json',
  ];
  const stdout = await run(command, DELIVERY_TIMEOUT_MS);
  return deliveryOutcome(DeliverySchema.parse(JSON.parse(stdout)));
}

/** Confirms OS launcher startup without waiting for the provider application's lifetime. */
export async function openCentralLink(
  href: string,
  launch: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcess = spawn,
): Promise<void> {
  if (process.platform !== 'win32')
    throw new Error('Desktop links require Windows');
  await new Promise<void>((resolve, reject) => {
    const child = launch(
      'rundll32.exe',
      ['url.dll,FileProtocolHandler', href],
      {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      },
    );
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** A direct Codex reply has no mailbox receipt. The recipient's history confirms its message ID. */
async function confirmCodexReplies(
  config: CentralConfig,
  receipts: CentralReceipt[],
): Promise<CentralReceipt[]> {
  const awaitsCodex = (item: CentralReceipt['results'][number]) =>
    (item.status === 'sending' ||
      item.status === 'accepted' ||
      item.status === 'pending') &&
    item.key.startsWith('codex:') &&
    !!item.id;
  if (!receipts.some((receipt) => receipt.results.some(awaitsCodex)))
    return receipts;
  const deps = {
    fs: createNodeReadOnlyFs(),
    historyDbPath: path.join(config.codexHome, 'thread_history_1.sqlite'),
    stateDbPath: path.join(config.codexHome, 'state_5.sqlite'),
  };
  return Promise.all(
    receipts.map(async (receipt) => ({
      ...receipt,
      results: await Promise.all(
        receipt.results.map(async (item) =>
          awaitsCodex(item) &&
          (await hasCodexReply(deps, item.key.slice('codex:'.length), item.id!))
            ? { ...item, status: 'delivered' as const }
            : item,
        ),
      ),
    })),
  );
}

/** Confirms direct Codex replies and checks queued bridge receipts without consuming them. */
export async function refreshCentralReceipts(
  config: CentralConfig,
  saved: CentralReceipt[],
  run = centralProcess,
): Promise<CentralReceipt[]> {
  const receipts = await confirmCodexReplies(config, saved);
  const ids = receipts.flatMap((receipt) =>
    receipt.results
      .filter((item) => item.status === 'pending' && item.id)
      .map((item) => item.id!),
  );
  if (!config.bridgeRoot || ids.length === 0) return receipts;
  try {
    const rows = z
      .array(
        z.object({
          id: z.string(),
          status: z.enum(['pending', 'delivered', 'undeliverable']),
        }),
      )
      .parse(
        JSON.parse(
          await run([
            process.execPath,
            metadataScript,
            config.bridgeRoot,
            'receipts',
            ...ids,
          ]),
        ),
      );
    return receipts.map((receipt) => ({
      ...receipt,
      results: receipt.results.map((item) => {
        const status = rows.find((row) => row.id === item.id)?.status;
        return item.status === 'pending' && status ? { ...item, status } : item;
      }),
    }));
  } catch {
    return receipts;
  }
}
