import { z } from 'zod';

export const OrderStatus = z.enum([
  'new',
  'working',
  'waiting',
  'claimed',
  'partial',
  'delivered',
  'postponed',
  'cancelled',
]);
/** Status names in the report's evidence vocabulary; open states keep their detail after the dash. */
export const ORDER_LABELS: Record<z.infer<typeof OrderStatus>, string> = {
  delivered: 'Levererat inom beställt omfång',
  partial: 'Verifierat delomfång',
  new: 'Ofullständigt – ny',
  working: 'Ofullständigt – pågår',
  waiting: 'Ofullständigt – väntar på besked',
  claimed: 'Ofullständigt – uppges klar',
  postponed: 'Planerad senare',
  cancelled: 'Avbruten',
};
/** First line of the closing report a chat writes about its orders; the scan reads it there. */
export const ORDER_REPORT_MARKER = '[Command Central order report v1]';
export const SourceMessage = z.object({
  project: z.string().optional(),
  chatTitle: z.string().optional(),
  key: z.string().min(1),
  chatKey: z.string().min(1),
  messageId: z.string(),
  author: z.enum(['human', 'agent', 'unknown', 'observation']),
  role: z.enum(['user', 'assistant', 'observation']),
  observation: z
    .object({ kind: z.literal('tool-result'), status: z.literal('completed') })
    .optional(),
  text: z.string().max(40000),
  atMs: z.number().nullable(),
  truncated: z.boolean().default(false),
});
export type OrderSource = z.infer<typeof SourceMessage>;
export const OrderEvidence = z.object({
  label: z.string().max(2000),
  ref: z.string().max(4000),
  verification: z.enum(['reported', 'human', 'verified']).default('reported'),
});
const OrderFields = z.object({
  title: z.string().trim().min(1).max(240),
  request: z.string().min(1).max(20000),
  project: z.string().max(500),
  /** A report area, such as an imported register's group; empty uses the project. */
  group: z.string().max(200),
  /** The latest assessed delivery state in prose, kept apart from what remains. */
  assessment: z.string().max(10000),
  owners: z.array(z.string()).max(30),
  status: OrderStatus,
  remaining: z.string().max(10000),
  criteria: z.string().max(10000),
  requirements: z.array(z.string().max(4000)).max(200),
  evidence: z.array(OrderEvidence).max(200),
});
export const OrderPatch = OrderFields.partial();
export const OrderDraft = OrderFields.extend({
  project: OrderFields.shape.project.default(''),
  group: OrderFields.shape.group.default(''),
  assessment: OrderFields.shape.assessment.default(''),
  owners: OrderFields.shape.owners.default([]),
  status: OrderStatus.default('new'),
  remaining: OrderFields.shape.remaining.default(''),
  criteria: OrderFields.shape.criteria.default(''),
  requirements: OrderFields.shape.requirements.default([]),
  evidence: OrderFields.shape.evidence.default([]),
});
export const OrderRecord = OrderDraft.extend({
  id: z.uuid(),
  revision: z.number().int().positive(),
  requestedAtMs: z.number(),
  updatedAtMs: z.number(),
  progressAtMs: z.number(),
  checkedAtMs: z.number(),
  sourceKeys: z.array(z.string()),
  stateAtMs: z.number().default(0),
  humanAtMs: z.number().optional(),
  manualFields: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1).default(1),
  reviewRequired: z.boolean().default(false),
  mergedInto: z.uuid().optional(),
  /** The imported register the order belongs to; empty for orders found in chats or created here. */
  register: z.string().max(200).default(''),
});
export type Order = z.infer<typeof OrderRecord>;
export const ScanCursor = z.object({
  before: z.string().nullable(),
  after: z.string().nullable(),
  complete: z.boolean(),
  checkedAtMs: z.number(),
  touchedAtMs: z.number(),
  error: z.string().optional(),
});
export type OrderCursor = z.infer<typeof ScanCursor>;
export const OrderSettings = z.object({
  enabled: z.boolean().default(false),
  intervalMinutes: z.number().int().min(1).max(1440).default(5),
  chatsPerRun: z.number().int().min(1).max(20).default(4),
  classifierModel: z.string().min(1).max(200).default('haiku'),
});
export const ReminderReceipt = z.object({
  id: z.uuid(),
  ownerKey: z.string(),
  orderIds: z.array(z.uuid()),
  createdAtMs: z.number(),
  updatedAtMs: z.number(),
  status: z.enum([
    'preparing',
    'sending',
    'queued',
    'received',
    'failed',
    'indeterminate',
  ]),
  model: z.string().optional(),
  effort: z.string().optional(),
  daybreak: z.boolean().optional(),
  observedModel: z.string().nullable().default(null),
  observedEffort: z.string().nullable().default(null),
  settingsVerified: z.boolean().default(false),
  nativeTurnId: z.string().optional(),
  /** An owner reminder, or a request to coordinate the orders with their owners. */
  purpose: z.enum(['owner', 'coordinator']).default('owner'),
  /** The report page the coordinator is pointed to. */
  link: z.string().max(2000).optional(),
  handoffPath: z.string().optional(),
  prompt: z.string().optional(),
  error: z.string().optional(),
});
export type OrderReminder = z.infer<typeof ReminderReceipt>;
/** What a chat reports about one order it works on, in the reporting skill's vocabulary. */
export const ReportState = z.enum([
  'delivered',
  'in-progress',
  'waiting',
  'not-started',
]);
export const OrderReportEntry = z.object({
  id: z.uuid(),
  state: ReportState,
  /** Commits, merge requests, files, test results or links that show the work. */
  evidence: z.array(z.string().trim().min(1).max(4000)).max(50).default([]),
  remaining: z.string().max(10000).default(''),
  /** A concrete decision the work waits for. */
  decision: z.string().max(4000).default(''),
  /** The delivery state in prose, shown as the order's Leverans / status. */
  summary: z.string().max(10000).default(''),
});
export const OrderRegistration = z.object({
  title: z.string().trim().min(1).max(240),
  /** The human's request in their own words. */
  request: z.string().trim().min(1).max(20000),
  criteria: z.string().max(10000).default(''),
  remaining: z.string().max(10000).default(''),
  project: z.string().max(500).default(''),
  group: z.string().max(200).default(''),
});
export const OrderCommand = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('report'),
    /** The reporting chat's native session id, set by the agent CLI from its environment. */
    reporter: z.string().max(200).optional(),
    orders: z.array(OrderReportEntry).min(1).max(100),
  }),
  z.object({
    kind: z.literal('register'),
    reporter: z.string().max(200).optional(),
    order: OrderRegistration,
  }),
  z.object({ kind: z.literal('list') }),
  z.object({ kind: z.literal('scan') }),
  z.object({ kind: z.literal('inspect'), orderId: z.uuid() }),
  z.object({ kind: z.literal('settings'), settings: OrderSettings }),
  z.object({
    kind: z.literal('save'),
    id: z.uuid().optional(),
    revision: z.number().int().optional(),
    patch: OrderPatch,
  }),
  z.object({
    kind: z.literal('merge'),
    ids: z.array(z.uuid()).min(2).max(100),
    targetId: z.uuid(),
  }),
  z.object({
    kind: z.literal('import'),
    namespace: z.string().min(1).max(200).default('inventory'),
    inventory: z.unknown(),
    sources: z.unknown().optional(),
  }),
  z.object({
    kind: z.literal('preview'),
    ownerKey: z.string(),
    orderIds: z.array(z.uuid()).optional(),
  }),
  z.object({
    kind: z.literal('remind'),
    requestId: z.uuid(),
    ownerKey: z.string(),
    orderIds: z.array(z.uuid()).optional(),
    model: z.string().max(200).optional(),
    effort: z.string().max(40).optional(),
    daybreak: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('coordinate'),
    requestId: z.uuid(),
    coordinatorKey: z.string(),
    orderIds: z.array(z.uuid()).min(1).max(2000),
    link: z.url().max(2000),
  }),
  z.object({ kind: z.literal('receipt'), requestId: z.uuid() }),
  z.object({
    kind: z.literal('location'),
    directory: z.string().min(1).max(1000),
  }),
  z.object({ kind: z.literal('handoff'), requestId: z.uuid() }),
]);
export type OrdersCommand = z.infer<typeof OrderCommand>;

/** Eligibility concerns the order, never the chat's current activity. */
export function isOpenOrder(order: Order): boolean {
  return (
    !order.mergedInto &&
    !['delivered', 'cancelled', 'postponed'].includes(order.status)
  );
}

/** Labels, source membership and confidence changes are not evidence of delivery progress. */
export function deliveryProgress(
  previous: Order | undefined,
  patch: Partial<Order>,
): boolean {
  if (!previous) return true;
  return ['status', 'remaining', 'evidence'].some(
    (key) =>
      key in patch &&
      JSON.stringify(patch[key as keyof Order]) !==
        JSON.stringify(previous[key as keyof Order]),
  );
}

export type OrderOwner = {
  key: string;
  title: string;
  project: string;
  source: 'claude' | 'claude-cli' | 'codex' | 'gemini';
  nativeId: string;
  archived: boolean;
  model: string | null;
  effort: string | null;
  /** The chat's Daybreak choice, null when it has none; absent where none is followed. */
  daybreak?: boolean | null | undefined;
  settingsAtMs: number;
  canOverride: boolean;
  overrideReason: string;
  href: string | null;
};
export type OrderScan = {
  running: boolean;
  phase: string;
  startedAtMs?: number;
  finishedAtMs?: number;
  totalChats: number;
  checkedChats: number;
  completeChats: number;
  messages: number;
  error?: string;
  costUsd?: number;
  classifier?: string;
};
/** One paragraph of a register's coverage notes; a plain string is a paragraph without a lead label. */
export const CoverageBlock = z.preprocess(
  (value) => (typeof value === 'string' ? { text: value } : value),
  z.object({
    label: z.string().max(200).default(''),
    text: z.string().max(10000).default(''),
    items: z.array(z.string().max(4000)).max(100).default([]),
  }),
);
export type OrderCoverage = z.infer<typeof CoverageBlock>;
/** An imported register: one report of its own, named by its import name. */
export const OrderRegisterInfo = z.object({
  name: z.string(),
  title: z.string().default(''),
  period: z.string().default(''),
  checkedAt: z.string().default(''),
  importedAtMs: z.number().default(0),
  /** The register's own account of its selection, limitations and completeness. */
  coverage: z.array(CoverageBlock).max(50).default([]),
  /** The latest import, whose original sources the report shows. */
  inventoryKey: z.string().default(''),
});
export type OrderRegister = z.infer<typeof OrderRegisterInfo>;
/** An original message of an imported register, with the orders that cite it. */
export type OrderOriginal = {
  register: string;
  id: string;
  atMs: number | null;
  title: string;
  provider: string;
  line: string;
  provenance: string;
  /** The provider's native chat id, which opens the chat when it is known here. */
  thread: string;
  path: string;
  sha256: string;
  text: string;
  truncated: boolean;
  orderIds: string[];
};
export type OrdersView = {
  orders: Order[];
  registers: OrderRegister[];
  originals: OrderOriginal[];
  owners: OrderOwner[];
  sources: OrderSource[];
  receipts: OrderReminder[];
  settings: z.infer<typeof OrderSettings>;
  scan: OrderScan;
  registerDir: string;
};

/** The result of choosing the register folder in the dashboard settings. */
export type OrderLocation = { directory: string; copied: boolean };

/**
 * The report's four evidence states (Bevisläge). Every open order is
 * Ofullständigt until it is delivered, partly verified or planned for later;
 * cancelled and merged orders are outside the report.
 */
export const DELIVERY_GROUPS = {
  delivered: {
    label: 'Levererat inom beställt omfång',
    tone: 'verified',
    total: (count: number) => `${count} levererade inom beställt omfång`,
    description:
      'Hela beställningen är rapporterad som levererad eller har bekräftad leverans. Bevisens verifiering visas separat.',
  },
  partial: {
    label: 'Verifierat delomfång',
    tone: 'partial',
    total: (count: number) => `${count} verifierade delomfång`,
    description:
      'Angivna delar har bevis; statusen innebär inte att hela beställningen är levererad.',
  },
  incomplete: {
    label: 'Ofullständigt',
    tone: 'incomplete',
    total: (count: number) => `${count} ofullständiga`,
    description: 'Minst ett leveranssteg eller relevant slutbevis återstår.',
  },
  later: {
    label: 'Planerad senare',
    tone: 'unverified',
    total: (count: number) => `Planerade till senare: ${count}`,
    description: 'Beställningar som uttryckligen har skjutits till senare.',
  },
} as const;
export type DeliveryGroup = keyof typeof DELIVERY_GROUPS;

export function deliveryGroup(order: Order): DeliveryGroup | null {
  if (order.mergedInto || order.status === 'cancelled') return null;
  if (order.status === 'delivered') return 'delivered';
  if (order.status === 'partial') return 'partial';
  if (order.status === 'postponed') return 'later';
  return 'incomplete';
}
