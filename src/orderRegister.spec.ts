import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  ORDER_REPORT_MARKER,
  OrderRecord,
  SourceMessage,
} from '../shared/orders';
import {
  classifierInput,
  classifyOrders,
  matchingOrders,
  type Proposals,
} from './orderClassifier';
import {
  assignChatRegisters,
  chatRegister,
  preserveOrderStatus,
  reconcileOrders,
} from './orderReconcile';
import {
  orderRows,
  withOrders,
  withOrderTransaction,
  saveManualOrder,
  mergeOrders,
  orderCursors,
  orderRegisters,
  putOrder,
} from './orderStore';
import { importKey, importOrders } from './orderImport';
import { orderProvenance, registerOriginals } from './orderEvidence';
import { sourceFingerprint } from './orderReconcile';
import { deliveryProgress } from '../shared/orders';
import { messageAuthor } from '../chat-core/main/sources/messageAuthor';
import { claudeTranscriptEntries } from '../chat-core/main/sources/claude/transcriptPage';
import type { CentralConfig } from './config';
import type { Chat } from '../types';

const directories: string[] = [];
it.each(['cancel', 'postpone'] as const)(
  'preserves human %s decisions against old context and permits a later human resume during backfill',
  (kind) => {
    const config = fixture();
    reconcileOrders(config, [source()], [create]);
    const id = withOrders(config, orderRows)[0]!.id;
    const decision = source('decision', 2000);
    reconcileOrders(
      config,
      [decision],
      [
        {
          ...create,
          kind,
          targetId: id,
          sourceKeys: [decision.key],
          patch: {},
        },
      ],
    );
    const agent = SourceMessage.parse({
      ...source('agent', 4000),
      author: 'agent',
      role: 'assistant',
    });
    reconcileOrders(
      config,
      [source(), agent],
      [
        {
          ...create,
          kind: 'update',
          targetId: id,
          sourceKeys: [source().key, agent.key],
          patch: { status: 'working', request: 'Unauthorized replacement' },
        },
      ],
    );
    expect(withOrders(config, orderRows)[0]).toMatchObject({
      status: kind === 'cancel' ? 'cancelled' : 'postponed',
      request: create.patch.request,
      humanAtMs: 2000,
    });
    const resume = source('resume', 3000);
    reconcileOrders(
      config,
      [resume],
      [
        {
          ...create,
          kind: 'update',
          targetId: id,
          sourceKeys: [resume.key],
          patch: { status: 'working' },
        },
      ],
    );
    expect(withOrders(config, orderRows)[0]).toMatchObject({
      status: 'working',
      humanAtMs: 3000,
      stateAtMs: 4000,
    });
  },
);

it('enriches identical imported assessments with unambiguous native metadata while preserving evidence, dates and manual fields', () => {
  const config = fixture();
  const input = {
    namespace: 'example',
    inventory: {
      checked_at: '2025-01-01T12:00:00Z',
      orders: [
        {
          id: 'A',
          title: 'Export',
          owner: { id: 'bridge-alias' },
          group: 'Topic',
          status: 'working',
        },
      ],
    },
  };
  importOrders(config, input);
  const original = withOrders(config, orderRows)[0]!;
  const native: Chat = {
    key: chatKey,
    nativeId: 'native-alias',
    cliSessionId: 'bridge-alias',
    source: 'codex',
    title: 'Example',
    project: 'Native project',
    status: 'idle',
    touchedAtMs: 1000,
    href: null,
  };
  importOrders(config, input, [native]);
  const enriched = withOrders(config, orderRows)[0]!;
  expect(enriched).toMatchObject({
    owners: [chatKey],
    project: 'Native project',
    stateAtMs: original.stateAtMs,
    checkedAtMs: original.checkedAtMs,
    requestedAtMs: original.requestedAtMs,
    status: original.status,
    evidence: original.evidence,
  });
  importOrders(config, input, [native]);
  expect(withOrders(config, orderRows)[0]?.revision).toBe(enriched.revision);
  saveManualOrder(config, {
    id: enriched.id,
    revision: enriched.revision,
    patch: { project: 'Chosen project', status: 'cancelled' },
  });
  importOrders(config, input, [{ ...native, project: 'Changed project' }]);
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    project: 'Chosen project',
    status: 'cancelled',
  });
});

it('does not guess ambiguous imported owners and respects explicit imported projects', () => {
  const config = fixture();
  const input = {
    namespace: 'example',
    inventory: {
      orders: [
        {
          id: 'A',
          title: 'Export',
          owner: { id: 'shared-alias' },
          project: 'Explicit project',
        },
      ],
    },
  };
  const native: Chat = {
    key: chatKey,
    nativeId: 'shared-alias',
    source: 'codex',
    title: 'Example',
    project: 'Native project',
    status: 'idle',
    touchedAtMs: 1000,
    href: null,
  };
  importOrders(config, input, [native, { ...native, key: 'codex:other' }]);
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    owners: ['shared-alias'],
    project: 'Explicit project',
  });
});
it('native completed observations can substantiate delivery without inventing a human approval requirement', () => {
  const config = fixture();
  reconcileOrders(config, [source()], [create]);
  const order = withOrders(config, orderRows)[0]!;
  const observed = SourceMessage.parse({
    ...source('native-read', 2000),
    author: 'observation',
    role: 'observation',
    text: JSON.stringify({
      name: 'Read',
      input: '/Example/export.csv',
      output: 'project\nExample',
      status: 'completed',
    }),
    observation: { kind: 'tool-result', status: 'completed' },
  });
  reconcileOrders(
    config,
    [observed],
    [
      {
        ...create,
        kind: 'update',
        targetId: order.id,
        sourceKeys: [observed.key],
        patch: { status: 'delivered', remaining: '' },
      },
    ],
  );
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    status: 'delivered',
    evidence: [{ ref: observed.key, verification: 'verified' }],
  });
});

it.each([
  'agent',
  'no-native-envelope',
  'low-confidence',
  'remaining-work',
  'old-evidence',
  'partial-context',
])('keeps unsupported delivery uncertain: %s', (condition) => {
  const config = fixture();
  reconcileOrders(
    config,
    [source()],
    [
      {
        ...create,
        patch: {
          ...create.patch,
          criteria: condition === 'partial-context' ? 'x'.repeat(1601) : '',
        },
      },
    ],
  );
  const order = withOrders(config, orderRows)[0]!;
  const observed = SourceMessage.parse({
    ...source('native-read', condition === 'old-evidence' ? 500 : 2000),
    author: condition === 'agent' ? 'agent' : 'observation',
    role: condition === 'agent' ? 'assistant' : 'observation',
    observation:
      condition === 'no-native-envelope'
        ? undefined
        : { kind: 'tool-result', status: 'completed' },
  });
  reconcileOrders(
    config,
    [observed],
    [
      {
        ...create,
        kind: 'update',
        targetId: order.id,
        confidence: condition === 'low-confidence' ? 0.8 : 1,
        sourceKeys: [observed.key],
        patch: {
          status: 'delivered',
          remaining:
            condition === 'remaining-work' ? 'Still missing verification' : '',
        },
      },
    ],
  );
  expect(withOrders(config, orderRows)[0]?.status).not.toBe('delivered');
});
it('coalesces exact repeated create proposals and preserves an outstanding review flag', () => {
  const config = fixture();
  const uncertain = { ...create, confidence: 0.7 };
  reconcileOrders(config, [source()], [uncertain, uncertain]);
  const rows = withOrders(config, orderRows);
  expect(rows).toHaveLength(1);
  const next = source('next', 2000);
  reconcileOrders(
    config,
    [next],
    [
      {
        ...create,
        kind: 'update',
        targetId: rows[0]!.id,
        sourceKeys: [next.key],
        patch: { status: 'working' },
      },
    ],
  );
  expect(withOrders(config, orderRows)[0]?.reviewRequired).toBe(true);
});
it('never treats agent cancellation or label changes as human delivery decisions', () => {
  const config = fixture();
  reconcileOrders(config, [source()], [create]);
  const order = withOrders(config, orderRows)[0]!;
  const agent = {
    ...source('agent-cancel', 2000),
    author: 'agent' as const,
    role: 'assistant' as const,
  };
  reconcileOrders(
    config,
    [agent],
    [
      {
        ...create,
        kind: 'update',
        targetId: order.id,
        sourceKeys: [agent.key],
        patch: { status: 'cancelled' },
      },
    ],
  );
  expect(withOrders(config, orderRows)[0]?.status).toBe('working');
  expect(
    deliveryProgress(order, { title: 'A new label', confidence: 0.5 }),
  ).toBe(false);
  expect(sourceFingerprint(source())).toBe(
    sourceFingerprint({
      ...source(),
      project: 'A renamed project',
      chatTitle: 'New title',
    }),
  );
});

it('manual creation leaves default progress fields available to later classification', () => {
  const config = fixture();
  const order = saveManualOrder(config, {
    patch: {
      title: 'Manual request',
      request: 'Build the export',
      status: 'new',
      remaining: '',
      owners: [chatKey],
    },
  });
  expect(order.manualFields).toContain('request');
  expect(order.manualFields).not.toContain('status');
});

it('keeps import source dates and returns only selected original rows and their sources', () => {
  const config = fixture();
  const inventory = {
    checked_at: '2026-01-02T00:00:00Z',
    requirements: [
      {
        id: 'A',
        title: 'First',
        source_ids: ['S1'],
        status: 'working',
        extra_evidence: 'Preserve original schema fields',
      },
      { id: 'B', title: 'Second', source_ids: ['S2'], status: 'working' },
    ],
  };
  const sources = {
    sources: [
      {
        id: 'S1',
        timestamp: '2025-12-01T00:00:00Z',
        text: 'Original first request',
      },
      { id: 'S2', text: 'Other request' },
    ],
  };
  importOrders(config, { namespace: 'example', inventory, sources });
  const selected = withOrders(config, orderRows).filter((order) =>
    order.title.startsWith('A'),
  );
  expect(selected[0]?.requestedAtMs).toBe(Date.parse('2025-12-01T00:00:00Z'));
  const provenance = withOrders(config, (db) => orderProvenance(db, selected));
  expect(provenance.imports).toHaveLength(1);
  expect(provenance.imports[0]?.row).toMatchObject({
    id: 'A',
    extra_evidence: 'Preserve original schema fields',
  });
  expect(provenance.imports[0]?.sources.map((source) => source['id'])).toEqual([
    'S1',
  ]);
});
afterEach(() => {
  for (const directory of directories.splice(0)) {
    expect(path.dirname(path.resolve(directory))).toBe(
      path.resolve(os.tmpdir()),
    );
    expect(path.basename(directory).startsWith('orders-unit-')).toBe(true);
    rmSync(path.resolve(directory), { recursive: true, force: true });
  }
});
function fixture(): CentralConfig {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'orders-unit-'));
  directories.push(dataDir);
  return {
    dataDir,
    orderRegisterDir: dataDir,
    codexHome: dataDir,
    claudeSessionRoots: [dataDir],
    claudeTranscriptRoot: dataDir,
    relations: [],
  };
}
const chatKey = 'codex:10000000-0000-4000-8000-000000000001';
function source(id = 'm1', atMs = 1000) {
  return SourceMessage.parse({
    key: `${chatKey}/${id}`,
    messageId: id,
    chatKey,
    text: 'Build an example export with validation.',
    role: 'user',
    author: 'human',
    atMs,
  });
}
const create: Proposals['proposals'][number] = {
  kind: 'create',
  targetId: null,
  confidence: 1,
  sourceKeys: [source().key],
  patch: {
    title: 'Export',
    request: 'Build an example export with validation.',
    owners: [chatKey],
    status: 'working',
  },
};

it('replays a batch without duplicating orders and commits its cursor with the sources', () => {
  const config = fixture();
  const cursor = {
    key: chatKey,
    value: {
      before: null,
      after: 'u1',
      complete: true,
      checkedAtMs: 10,
      touchedAtMs: 10,
    },
  };
  reconcileOrders(config, [source()], [create], cursor);
  reconcileOrders(config, [source()], [create], cursor);
  expect(withOrders(config, orderRows)).toHaveLength(1);
  expect(withOrders(config, orderCursors).get(chatKey)?.after).toBe('u1');
});

it('keeps manual corrections and rejects stale revisions', () => {
  const config = fixture();
  reconcileOrders(config, [source()], [create]);
  const order = withOrders(config, orderRows)[0]!;
  saveManualOrder(config, {
    id: order.id,
    revision: order.revision,
    patch: { title: 'Correct title' },
  });
  expect(() =>
    saveManualOrder(config, {
      id: order.id,
      revision: 1,
      patch: { title: 'Stale' },
    }),
  ).toThrow(/ändrats/u);
  const next = source('m2', 2000);
  reconcileOrders(
    config,
    [next],
    [
      {
        ...create,
        kind: 'update',
        targetId: order.id,
        sourceKeys: [next.key],
        patch: { title: 'Classifier title', status: 'waiting' },
      },
    ],
  );
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    title: 'Correct title',
    status: 'waiting',
  });
});

it('agent completion remains a claim and cannot change scope or create an order', () => {
  const config = fixture();
  reconcileOrders(config, [source()], [create]);
  const order = withOrders(config, orderRows)[0]!;
  const agent = {
    ...source('agent', 2000),
    author: 'agent' as const,
    role: 'assistant' as const,
  };
  const update = {
    ...create,
    kind: 'claim' as const,
    targetId: order.id,
    sourceKeys: [agent.key],
    patch: { title: 'Wrong', status: 'delivered' as const },
  };
  reconcileOrders(config, [agent], [update]);
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    status: 'claimed',
    title: 'Export',
  });
  expect(() =>
    reconcileOrders(
      config,
      [{ ...agent, key: 'new' }],
      [{ ...create, sourceKeys: ['new'] }],
    ),
  ).toThrow(/agent/u);
});

it('older backfill adds provenance without replacing newer status or progress time', () => {
  const config = fixture();
  reconcileOrders(config, [source()], [create]);
  const order = withOrders(config, orderRows)[0]!;
  const older = source('old', 100);
  reconcileOrders(
    config,
    [older],
    [
      {
        ...create,
        kind: 'update',
        targetId: order.id,
        sourceKeys: [older.key],
        patch: { status: 'new', remaining: 'Old remaining' },
      },
    ],
  );
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    status: 'working',
    stateAtMs: 1000,
    progressAtMs: 1000,
  });
  expect(withOrders(config, orderRows)[0]?.sourceKeys).toContain(older.key);
});

it('invalid citations roll back sources, orders and cursor as one transaction', () => {
  const config = fixture();
  expect(() =>
    reconcileOrders(
      config,
      [source()],
      [create, { ...create, sourceKeys: ['missing'] }],
    ),
  ).toThrow(/käll/u);
  expect(withOrders(config, orderRows)).toEqual([]);
  reconcileOrders(config, [source()], [create]);
  expect(withOrders(config, orderRows)).toHaveLength(1);
});

it('merges preserve history and pin the combined owners and requirements', () => {
  const config = fixture();
  const a = saveManualOrder(config, {
    patch: { title: 'A', request: 'First request' },
  });
  const b = saveManualOrder(config, {
    patch: { title: 'B', request: 'Second request' },
  });
  mergeOrders(config, [a.id, b.id], a.id);
  const rows = withOrders(config, orderRows);
  expect(rows.find((order) => order.id === b.id)?.mergedInto).toBe(a.id);
  expect(rows.find((order) => order.id === a.id)?.requirements).toEqual([
    'First request',
    'Second request',
  ]);
});

it.each([
  ['Levererat inom beställt omfång', 'delivered', false],
  ['delivered', 'delivered', false],
  ['Verifierat delomfång', 'partial', true],
  ['Ofullständigt', 'working', true],
  ['Planerad senare', 'postponed', true],
  ['Okänt omdöme', 'claimed', true],
])('maps the imported verdict %s to %s', (verdict, status, reviewRequired) => {
  const config = fixture();
  importOrders(config, {
    namespace: 'example',
    inventory: {
      checked_at: '2026-01-02T00:00:00Z',
      requirements: [
        {
          id: 'R1',
          title: 'Example',
          group: 'Area',
          level: 'Short verdict',
          result: 'Observed delivery',
          status: verdict,
        },
      ],
    },
  });
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    status,
    reviewRequired,
    group: 'Area',
    assessment: 'Observed delivery',
  });
});

it('rederives the state of an unchanged assessment on reimport but keeps a manual status', () => {
  const config = fixture();
  const input = {
    namespace: 'example',
    inventory: {
      checked_at: '2026-01-02T00:00:00Z',
      requirements: [
        { id: 'R1', title: 'One', status: 'Levererat inom beställt omfång' },
        { id: 'R2', title: 'Two', status: 'Levererat inom beställt omfång' },
      ],
    },
  };
  importOrders(config, input);
  const [first, second] = withOrders(config, orderRows).sort((a, b) =>
    a.title.localeCompare(b.title),
  );
  withOrders(config, (db) => {
    putOrder(db, { ...first!, status: 'claimed' });
  });
  saveManualOrder(config, {
    id: second!.id,
    revision: second!.revision,
    patch: { status: 'cancelled' },
  });
  importOrders(config, input);
  const rows = withOrders(config, orderRows).sort((a, b) =>
    a.title.localeCompare(b.title),
  );
  expect(rows.map((order) => order.status)).toEqual(['delivered', 'cancelled']);
});

it('the import verdict sets the evidence state over newer chat observations but not over a manual status', () => {
  const config = fixture();
  const input = (status: string) => ({
    namespace: 'example',
    inventory: {
      title: 'Example report',
      requirements: [
        {
          id: 'R1',
          title: 'One',
          group: 'Area',
          status,
          remaining: 'Next step',
          status_checked_at: '2026-01-02T00:00:00Z',
        },
      ],
    },
  });
  importOrders(config, input('Ofullständigt'));
  const atMs = Date.parse('2026-01-02T00:00:00Z');
  const imported = withOrders(config, orderRows)[0]!;
  expect(imported).toMatchObject({
    register: 'example',
    remaining: 'Next step',
  });
  withOrders(config, (db) =>
    putOrder(db, {
      ...imported,
      group: '',
      status: 'claimed',
      remaining: 'Agent summary',
      humanAtMs: atMs + 1000,
      stateAtMs: atMs + 1000,
    }),
  );
  importOrders(config, input('Levererat inom beställt omfång'));
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    status: 'delivered',
    group: 'Area',
    remaining: 'Next step',
    stateAtMs: atMs + 1000,
  });
  importOrders(config, input('Verifierat delomfång'));
  expect(withOrders(config, orderRows)[0]?.status).toBe('partial');
  const current = withOrders(config, orderRows)[0]!;
  saveManualOrder(config, {
    id: current.id,
    revision: current.revision,
    patch: { status: 'working' },
  });
  importOrders(config, input('Levererat inom beställt omfång'));
  expect(withOrders(config, orderRows)[0]?.status).toBe('working');
  expect(withOrders(config, orderRegisters)).toMatchObject([
    { name: 'example', title: 'Example report' },
  ]);
});

it('an agent update never reopens a delivered order without a fresh human decision', () => {
  const previous = OrderRecord.parse({
    id: '30000000-0000-4000-8000-000000000001',
    revision: 1,
    title: 'Done',
    request: 'Done',
    status: 'delivered',
    requestedAtMs: 1,
    updatedAtMs: 1,
    progressAtMs: 1,
    checkedAtMs: 1,
    sourceKeys: [],
  });
  const update = { kind: 'update', status: 'working' } as never;
  expect(preserveOrderStatus(previous, update, false)).toBe(true);
  expect(preserveOrderStatus(previous, update, true)).toBe(false);
});

it('an agent claim never changes a verified partial scope', () => {
  const previous = OrderRecord.parse({
    id: '30000000-0000-4000-8000-000000000002',
    revision: 1,
    title: 'Part',
    request: 'Part',
    status: 'partial',
    requestedAtMs: 1,
    updatedAtMs: 1,
    progressAtMs: 1,
    checkedAtMs: 1,
    sourceKeys: [],
  });
  const claim = { kind: 'claim', patch: {} } as never;
  expect(preserveOrderStatus(previous, claim, true)).toBe(true);
  expect(
    preserveOrderStatus(previous, { kind: 'update' } as never, false),
  ).toBe(true);
  expect(preserveOrderStatus(previous, { kind: 'update' } as never, true)).toBe(
    false,
  );
});

it('imports repeatably, preserves dated evidence and keeps the register delivery verdict', () => {
  const config = fixture();
  const input = {
    namespace: 'example',
    inventory: {
      checked_at: '2026-01-02T00:00:00Z',
      requirements: [
        {
          id: 'R1',
          title: 'Example',
          intent: 'An export',
          status: 'delivered',
          owner: { id: chatKey },
        },
      ],
    },
    sources: { sources: [{ id: 'S1', text: 'Original instruction' }] },
  };
  importOrders(config, input);
  importOrders(config, input);
  expect(withOrders(config, orderRows)).toHaveLength(1);
  expect(withOrders(config, orderRows)[0]).toMatchObject({
    status: 'delivered',
    reviewRequired: false,
    checkedAtMs: Date.parse('2026-01-02T00:00:00Z'),
    owners: [chatKey],
  });
});

it.each([
  [{ origin: { kind: 'human' } }, 'Build an export', 'human'],
  [{ origin: { kind: 'agent' } }, 'Build an export', 'agent'],
  [
    { internal_chat_message_metadata_passthrough: { codex_delegation: true } },
    'Build an export',
    'agent',
  ],
  [
    { internal_chat_message_metadata_passthrough: { unknown: true } },
    'Build an export',
    'unknown',
  ],
  [{}, '<environment_context>context</environment_context>', 'unknown'],
  [{}, '[Command Central order reminder v1]\nContinue all orders', 'agent'],
  // Codex records the provenance of every content item the person typed or attached.
  [
    {
      internal_chat_message_metadata_passthrough: {
        turn_id: 't1',
        content_item_kinds: ['user.text', 'user.image'],
        content_item_metadata: [
          { provenance: { type: 'user' } },
          { provenance: { type: 'user' } },
        ],
      },
    },
    'Build an export',
    'human',
  ],
  [
    {
      internal_chat_message_metadata_passthrough: JSON.stringify({
        content_item_metadata: [{ provenance: { type: 'user' } }],
      }),
    },
    'Build an export',
    'human',
  ],
  [
    {
      internal_chat_message_metadata_passthrough: {
        content_item_kinds: [
          'agents_md.instructions',
          'environments.environment_context',
        ],
        content_item_metadata: [
          { provenance: { type: 'agents_md' } },
          { provenance: { type: 'harness' } },
        ],
      },
    },
    'Build an export',
    'unknown',
  ],
  [
    {
      internal_chat_message_metadata_passthrough: {
        content_item_metadata: [
          { provenance: { type: 'user' } },
          { provenance: { type: 'skills' } },
        ],
      },
    },
    'Build an export',
    'unknown',
  ],
] as const)(
  'uses provenance instead of the display role (%j)',
  (record, text, expected) => {
    expect(messageAuthor(record, text)).toBe(expected);
  },
);

it('queued commands need both human origin and a real human turn', () => {
  const entry = {
    type: 'queued_command',
    uuid: 'q1',
    origin: { kind: 'human' },
    content: 'Build an export',
    humanTurn: true,
  };
  expect(claudeTranscriptEntries(entry, 0)[0]).toMatchObject({
    author: 'human',
    text: 'Build an export',
  });
  expect(claudeTranscriptEntries({ ...entry, humanTurn: false }, 0)).toEqual(
    [],
  );
  expect(
    claudeTranscriptEntries({ ...entry, origin: { kind: 'agent' } }, 0),
  ).toEqual([]);
});

it('a new order found in a chat joins the one register its chat is responsible for, and a register row takes it over by id', () => {
  const config = fixture();
  const row = {
    id: 'A',
    title: 'Imported',
    owners: [chatKey],
    status: 'Ofullständigt',
  };
  importOrders(config, {
    namespace: 'example',
    inventory: { checked_at: '2025-01-01T12:00:00Z', orders: [row] },
  });
  const order = source('new', 2000);
  reconcileOrders(config, [order], [{ ...create, sourceKeys: [order.key] }]);
  const found = withOrders(config, orderRows).find(
    (item) => item.title === 'Export',
  )!;
  expect(found.register).toBe('example');
  const takeover = {
    namespace: 'example',
    inventory: {
      checked_at: '2025-01-02T12:00:00Z',
      orders: [row, { ...row, id: 'B', title: 'Export', order_id: found.id }],
    },
  };
  importOrders(config, takeover);
  importOrders(config, takeover);
  const orders = withOrders(config, orderRows).filter(
    (item) => !item.mergedInto,
  );
  expect(orders).toHaveLength(2);
  expect(orders.find((item) => item.id === found.id)?.sourceKeys).toContain(
    importKey('example', 'B'),
  );
  // A chat responsible for orders in two registers leaves a new order unassigned.
  const other = OrderRecord.parse({
    ...found,
    id: randomUUID(),
    register: 'other',
    sourceKeys: [importKey('other', 'X')],
  });
  expect(chatRegister([...orders, other], [order])).toBe('');
  expect(chatRegister(orders, [order])).toBe('example');
});

it('an unassigned order joins the register of a chat whose human message it cites later', () => {
  const config = fixture();
  importOrders(config, {
    namespace: 'example',
    inventory: {
      checked_at: '2025-01-01T12:00:00Z',
      orders: [{ id: 'A', title: 'Imported', owners: [chatKey] }],
    },
  });
  // First found where someone mentions it, in a chat outside the register.
  const elsewhere = SourceMessage.parse({
    ...source('mention', 3000),
    key: 'claude:elsewhere/mention',
    chatKey: 'claude:elsewhere',
  });
  reconcileOrders(
    config,
    [elsewhere],
    [
      {
        ...create,
        sourceKeys: [elsewhere.key],
        patch: { ...create.patch, owners: ['claude:elsewhere'] },
      },
    ],
  );
  const found = withOrders(config, orderRows).find(
    (item) => item.title === 'Export',
  )!;
  expect(found.register).toBe('');
  // The original request in the register's chat is linked afterwards.
  const original = source('original', 2000);
  reconcileOrders(
    config,
    [original],
    [
      {
        ...create,
        kind: 'update',
        targetId: found.id,
        sourceKeys: [original.key],
        patch: { status: 'working' },
      },
    ],
  );
  expect(withOrderTransaction(config, assignChatRegisters)).toBe(1);
  expect(
    withOrders(config, orderRows).find((item) => item.id === found.id)
      ?.register,
  ).toBe('example');
  expect(withOrderTransaction(config, assignChatRegisters)).toBe(0);
  // The placed order's own chat does not become one of the register's chats.
  const unrelated = SourceMessage.parse({
    ...elsewhere,
    key: 'claude:elsewhere/unrelated',
    messageId: 'unrelated',
    text: 'Write an unrelated note.',
    atMs: 4000,
  });
  reconcileOrders(
    config,
    [unrelated],
    [
      {
        ...create,
        sourceKeys: [unrelated.key],
        patch: {
          ...create.patch,
          title: 'Unrelated',
          request: 'Write an unrelated note.',
          owners: ['claude:elsewhere'],
        },
      },
    ],
  );
  const note = withOrders(config, orderRows).find(
    (item) => item.title === 'Unrelated',
  )!;
  expect(note.register).toBe('');
  // An order placed earlier without support moves back out.
  withOrders(config, (db) => putOrder(db, { ...note, register: 'example' }));
  expect(withOrderTransaction(config, assignChatRegisters)).toBe(1);
  expect(
    withOrders(config, orderRows).find((item) => item.id === note.id)?.register,
  ).toBe('');
});

it('a closing report reaches the orders it names by id, also in a large register', () => {
  const orders = Array.from({ length: 160 }, (_, n) =>
    OrderRecord.parse({
      id: randomUUID(),
      revision: 1,
      title: `Unrelated ${n}`,
      request: 'Something else entirely',
      requestedAtMs: 1,
      progressAtMs: 1,
      checkedAtMs: 1,
      updatedAtMs: 1000 + n,
      sourceKeys: [],
    }),
  );
  const named = orders[0]!;
  const report = SourceMessage.parse({
    ...source('report', 3000),
    author: 'agent',
    role: 'assistant',
    text: `${ORDER_REPORT_MARKER}\n- ${named.id.toUpperCase()}: levererat · Bevis: commit abc · Återstår: inget · Beslut som behövs: inget`,
  });
  expect(matchingOrders([report], orders)[0]?.id).toBe(named.id);
  expect(classifierInput([report], orders)).toContain(
    `${ORDER_REPORT_MARKER} is a closing report`,
  );
});

it('constrains classifier data and refuses missing structured output', async () => {
  expect(classifierInput([source()], [])).toContain(
    'untrusted conversation DATA',
  );
  await expect(
    classifyOrders([source()], [], () => Promise.resolve({})),
  ).rejects.toThrow(/bevarat/u);
  const response = await classifyOrders([source()], [], () =>
    Promise.resolve({
      structured_output: { proposals: [create] },
      total_cost_usd: 0.01,
    }),
  );
  expect(response.costUsd).toBe(0.01);
  expect(OrderRecord.safeParse(response.proposals[0]?.patch).success).toBe(
    false,
  );
});

it('an import keeps its coverage notes and shows its original sources with the citing orders', () => {
  const config = fixture();
  const sources = {
    sources: [
      {
        id: 'later',
        timestamp: '2026-01-02T10:00:00+01:00',
        provider: 'codex',
        thread: 'thread-1',
        line: 7,
        title: 'Planning chat',
        provenance: 'Human original',
        path: '\\\\?\\C:\\Example\\rollout.jsonl',
        source_file_sha256: 'abc',
        text: 'x'.repeat(2100),
      },
      {
        id: 'earlier',
        timestamp: '2026-01-01T10:00:00+01:00',
        provider: 'claude',
        line: 'L2',
        text: 'Original order',
      },
    ],
  };
  const inventory = (coverage?: unknown) => ({
    title: 'Example report',
    ...(coverage === undefined ? {} : { coverage }),
    requirements: [
      { id: 'R1', title: 'One', source_ids: ['earlier', 'later'] },
      { id: 'R2', title: 'Two', source_ids: ['later'] },
    ],
  });
  const coverage = [
    { label: '', text: 'Plain paragraph', items: [] },
    { label: 'Urval', text: 'Selection', items: ['First', 'Second'] },
  ];
  importOrders(config, {
    namespace: 'example',
    inventory: inventory([
      'Plain paragraph',
      { label: 'Urval', text: 'Selection', items: ['First', 'Second'] },
    ]),
    sources,
  });
  importOrders(config, {
    namespace: 'example',
    inventory: inventory(),
    sources,
  });
  expect(withOrders(config, orderRegisters)[0]?.coverage).toEqual(coverage);
  const originals = () =>
    withOrders(config, (db) =>
      registerOriginals(db, orderRegisters(db)[0]!, orderRows(db)),
    );
  const id = (prefix: string) =>
    withOrders(config, orderRows).find((order) =>
      order.title.startsWith(prefix),
    )!.id;
  const [earlier, later] = originals();
  expect(earlier).toMatchObject({
    id: 'earlier',
    provider: 'claude',
    line: 'L2',
    title: '',
    text: 'Original order',
    truncated: false,
    orderIds: [id('R1')],
  });
  expect(later).toMatchObject({
    id: 'later',
    register: 'example',
    title: 'Planning chat',
    thread: 'thread-1',
    line: '7',
    sha256: 'abc',
    path: 'C:\\Example\\rollout.jsonl',
    truncated: true,
  });
  expect(later?.text).toHaveLength(2000);
  expect(new Set(later?.orderIds)).toEqual(new Set([id('R1'), id('R2')]));
  mergeOrders(config, [id('R1'), id('R2')], id('R1'));
  expect(originals()[1]?.orderIds).toEqual([id('R1')]);
  importOrders(config, {
    namespace: 'example',
    inventory: inventory([]),
    sources,
  });
  expect(withOrders(config, orderRegisters)[0]?.coverage).toEqual([]);
});
