import { consoleRequest } from './providerConsole';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OrderCommand } from '../shared/orders';
import { tagName } from '../shared/tags';
import { AdoConnectionSchema, ChatTitleSchema } from './requestSchemas';

const absolutePath = z
  .string()
  .min(1)
  .refine((value) => path.isAbsolute(value), 'Expected an absolute path');
export const ChatKey = z
  .string()
  .regex(
    /^(codex:[0-9a-f-]{36}|claude:local_[A-Za-z0-9-]{1,64}|claude-cli:[0-9a-f-]{36}|gemini:[0-9a-f-]{36}|(?:grok|grok-bot|muse|antigravity|kimi):(?:session_)?[0-9a-f-]{36})$/,
  );

/** The phone's address for the dashboard: an https URL whose path ends with a slash. */
const PublicUrl = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.href === value &&
      url.pathname.endsWith('/') &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}, 'Expected an https URL ending with a slash');

/** Phone access through a relay; absent or disabled means loopback only. */
const RemoteSchema = z.object({
  enabled: z.boolean(),
  port: z.number().int().min(1).max(65535).default(43124),
  publicUrl: PublicUrl,
  /**
   * The origins whose Titan logins count, in place of the public URL's origin.
   * An Android app that performs WebAuthn natively reports its signing key,
   * `android:apk-key-hash:...`; listing only that origin means no web page on
   * the public host, including another service's, can produce a valid login.
   */
  webAuthnOrigins: z
    .array(
      z
        .string()
        .regex(
          /^(android:apk-key-hash:[A-Za-z0-9_-]{43}|https:\/\/[a-z0-9.-]+)$/,
        ),
    )
    .min(1)
    .max(4)
    .optional(),
});

const CentralConfigSchema = z
  .object({
    codexHome: absolutePath,
    claudeSessionRoots: z.array(absolutePath).min(1),
    claudeTranscriptRoot: absolutePath,
    dataDir: absolutePath,
    /** The order register's existing folder; required, never derived from another setting. */
    orderRegisterDir: absolutePath,
    bridgeRoot: absolutePath.optional(),
    auditScript: absolutePath.optional(),
    providerHome: absolutePath.optional(),
    skillsRoot: absolutePath.optional(),
    /** Names the Claude Desktop operator chat; defaults to `~/.command-chain/desktop-operator.json`. */
    desktopOperatorFile: absolutePath.optional(),
    orderClassifierCommand: z.array(z.string().min(1)).min(1).optional(),
    geminiCommand: z.array(z.string().min(1)).min(1).optional(),
    geminiHomes: z.array(absolutePath).optional(),
    ado: AdoConnectionSchema.optional(),
    relations: z
      .array(z.object({ parent: ChatKey, child: ChatKey }))
      .default([]),
    remote: RemoteSchema.optional(),
    /**
     * Present enables semantic message search. Vectors and the model live in
     * the machine's local application data unless `indexDir` names another
     * machine-local folder; it may not lie inside the possibly synchronized
     * data directory.
     */
    semanticSearch: z
      .object({
        indexDir: absolutePath.optional(),
        threads: z.number().int().min(1).max(64).optional(),
      })
      .optional(),
  })
  .refine((config) => {
    if (!config.semanticSearch?.indexDir) return true;
    const relative = path.relative(
      config.dataDir,
      config.semanticSearch.indexDir,
    );
    return relative.startsWith('..') || path.isAbsolute(relative);
  }, 'The semantic index must stay outside the data directory');
export type CentralConfig = z.infer<typeof CentralConfigSchema>;

/**
 * Fingerprints normalized schema fields, independent of the input object's
 * property order. The register location is a live dashboard setting, so moving
 * it does not make clients treat the running server as another configuration.
 */
export function centralConfigDigest(config: CentralConfig): string {
  const identity: Partial<CentralConfig> = CentralConfigSchema.parse(config);
  delete identity.orderRegisterDir;
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

const configFiles = new WeakMap<CentralConfig, string>();

/** The file a loaded configuration came from; settings are written back only there. */
export function centralConfigFile(config: CentralConfig): string | undefined {
  return configFiles.get(config);
}

/** The order register must already exist; a missing folder is never recreated or replaced. */
export async function requireOrderRegisterDir(
  directory: string,
): Promise<void> {
  const found = await stat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT')
      throw new Error(
        `Beställningsregistrets mapp saknas: ${directory}. Återställ mappen eller välj en befintlig mapp för orderRegisterDir i Command Centrals inställningar.`,
      );
    throw error;
  });
  if (!found.isDirectory())
    throw new Error(
      `Beställningsregistrets plats är ingen mapp: ${directory}.`,
    );
}

export const GroupSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(80),
  chatKeys: z.array(ChatKey).max(10000),
  pinned: z.boolean().optional(),
});
export type CentralGroup = z.infer<typeof GroupSchema>;
export const FamilySortSchema = z.object({
  by: z.enum(['name', 'activity', 'manual']),
  direction: z.enum(['asc', 'desc']),
});
export type FamilySort = z.infer<typeof FamilySortSchema>;
export const TagColorSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .transform((value) => value.toLowerCase());
export const TagNameSchema = z
  .string()
  .max(120)
  .transform(tagName)
  .pipe(
    z
      .string()
      .min(1)
      .max(60)
      .refine((value) =>
        [...value].every(
          (character) =>
            character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
        ),
      ),
  );
export const DashboardLayoutSchema = z.object({
  familiesWidth: z.number().int().min(200).max(600),
  composerWidth: z.number().int().min(250).max(650),
  wrapTitles: z.boolean(),
  /** Chat search also covers message content. */
  searchMessages: z.boolean(),
});

/** A requested model, reasoning level and Codex Daybreak choice; the provider's catalog decides whether they are offered. */
const SettingsChoice = {
  model: z.string().min(1).max(100).optional(),
  effort: z.string().min(1).max(32).optional(),
  daybreak: z.boolean().optional(),
};

export const CentralRequestSchema = z.discriminatedUnion('action', [
  consoleRequest,
  z.object({ action: z.literal('orders'), command: OrderCommand }),
  z.object({ action: z.literal('snapshot') }),
  z.object({ action: z.literal('lifecycle-progress'), requestId: z.uuid() }),
  z
    .object({
      action: z.literal('manage-chats'),
      requestId: z.uuid(),
      operation: z.enum(['archive', 'unarchive', 'delete']),
      targets: z
        .array(z.object({ key: ChatKey, title: z.string().max(10000) }))
        .min(1)
        .max(1000),
      confirmDelete: z.boolean().optional(),
    })
    .refine(
      (request) =>
        request.operation !== 'delete' || request.confirmDelete === true,
      { message: 'Explicit deletion confirmation required' },
    ),
  z.object({
    action: z.literal('rename-chats'),
    requestId: z.uuid(),
    changes: z
      .array(
        z.object({
          key: ChatKey,
          before: z.string().max(10000),
          after: ChatTitleSchema,
        }),
      )
      .min(1)
      .max(1000),
  }),
  z.object({ action: z.literal('assigned-work-items') }),
  z.object({
    action: z.literal('ado-login'),
    connection: AdoConnectionSchema.omit({ credentialTarget: true }),
    username: z.string().trim().min(1).max(200),
    password: z.string().min(1).max(1000),
  }),
  z.object({
    action: z.literal('search'),
    query: z.string().trim().min(1).max(300),
  }),
  z.object({
    action: z.literal('provider-models'),
    provider: z.enum(['claude', 'codex', 'gemini']),
    folder: absolutePath.optional(),
  }),
  z.object({
    action: z.literal('provider-skills'),
    provider: z.enum(['claude', 'codex', 'gemini']),
  }),
  z.object({ action: z.literal('create-tag'), name: TagNameSchema }),
  z.object({
    action: z.literal('set-tag-color'),
    name: TagNameSchema,
    color: TagColorSchema.nullable(),
  }),
  z.object({
    action: z.literal('tag-chats'),
    chatKeys: z.array(ChatKey).min(1).max(10000),
    tags: z.array(TagNameSchema).min(1).max(100),
    mode: z.enum(['add', 'remove']),
  }),
  z.object({
    action: z.literal('set-family-selection'),
    scope: z.string().min(1).max(10000),
    chatKeys: z.array(ChatKey).max(10000),
  }),
  z.object({ action: z.literal('save-group'), group: GroupSchema }),
  z.object({ action: z.literal('delete-group'), id: z.string().min(1) }),
  z.object({
    action: z.literal('delete-groups'),
    ids: z.array(z.string().min(1)).min(1).max(1000),
  }),
  z.object({
    action: z.literal('pin-group'),
    id: z.string().min(1),
    pinned: z.boolean(),
  }),
  z.object({ action: z.literal('sort-families'), sort: FamilySortSchema }),
  z.object({
    action: z.literal('set-dashboard-layout'),
    layout: DashboardLayoutSchema.partial(),
  }),
  z.object({
    action: z.literal('reorder-families'),
    ids: z.array(z.string().min(1)).max(10000),
  }),
  z.object({
    action: z.literal('move-chats'),
    groupId: z.string().min(1).nullable(),
    chatKeys: z.array(ChatKey).min(1).max(10000),
  }),
  z.object({
    action: z.literal('merge-groups'),
    ids: z.array(z.string().min(1)).min(2).max(1000),
    targetId: z.string().min(1),
    name: z.string().trim().min(1).max(80).optional(),
  }),
  z.object({
    action: z.literal('rename-group'),
    id: z.string().min(1),
    name: z.string().trim().min(1).max(80),
  }),
  z
    .object({
      action: z.literal('create-chat'),
      requestId: z.uuid(),
      provider: z.enum([
        'grok',
        'grok-bot',
        'kimi',
        'muse',
        'antigravity',
        'claude',
        'codex',
        'gemini',
      ]),
      folder: absolutePath,
      title: z.string().trim().max(120).optional(),
      prompt: z.string().trim().min(1).max(20000),
      familyId: z.string().min(1).optional(),
      ...SettingsChoice,
    })
    .refine(
      (request) =>
        request.daybreak === undefined || request.provider === 'codex',
      { message: 'Daybreak applies to Codex' },
    ),
  z.object({ action: z.literal('chat-settings'), chatKey: ChatKey }),
  z.object({ action: z.literal('open'), chatKey: ChatKey }),
  z.object({ action: z.literal('image'), path: absolutePath }),
  z
    .object({
      action: z.literal('conversation'),
      chatKey: ChatKey,
      before: z
        .string()
        .regex(/^[bo]\d{1,15}$/)
        .optional(),
      after: z
        .string()
        .regex(/^[bu]\d{1,15}$/)
        .optional(),
    })
    .refine((request) => !(request.before && request.after), {
      message: 'Read either older items or changes',
    }),
  z
    .object({
      action: z.literal('send'),
      requestId: z.uuid(),
      chatKeys: z.array(ChatKey).min(1).max(100),
      message: z.string().trim().max(20000),
      /** Ids of files stored through the attachment upload. */
      attachments: z.array(z.uuid()).max(10).optional(),
      /** Switches the recipient from this reply on. */
      ...SettingsChoice,
    })
    .refine(
      (request) => request.message !== '' || !!request.attachments?.length,
      { message: 'Send text or an attachment' },
    )
    .refine(
      (request) =>
        (!request.model && !request.effort && request.daybreak === undefined) ||
        request.chatKeys.length === 1,
      { message: 'Model, effort and Daybreak apply to one chat at a time' },
    ),
]);
export type CentralRequest = z.infer<typeof CentralRequestSchema>;
export type CentralStateRequest = Exclude<
  CentralRequest,
  {
    action:
      | 'provider-console'
      | 'provider-models'
      | 'provider-skills'
      | 'chat-settings'
      | 'lifecycle-progress'
      | 'orders'
      | 'conversation'
      | 'image'
      | 'search'
      | 'open'
      | 'assigned-work-items'
      | 'ado-login';
  }
>;

/** Machine paths are explicit local JSON; the chosen data directory must already exist. */
export async function loadCentralConfig(file: string): Promise<CentralConfig> {
  const parsed = CentralConfigSchema.safeParse(
    JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')),
  );
  if (!parsed.success)
    throw new Error(
      parsed.error.issues.some((issue) => issue.path[0] === 'orderRegisterDir')
        ? 'Invalid Command Central configuration: orderRegisterDir must name the order register folder as an absolute path'
        : 'Invalid Command Central configuration',
    );
  if (!(await stat(parsed.data.dataDir)).isDirectory())
    throw new Error('The selected data directory is not a directory');
  await requireOrderRegisterDir(parsed.data.orderRegisterDir);
  configFiles.set(parsed.data, file);
  return parsed.data;
}
