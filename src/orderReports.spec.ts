import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { deliveryGroup, OrderRecord, type Order } from '../shared/orders';
import type { Chat } from '../types';
import { registerOrder, reportOrders } from './orderReports';
import { assignChatRegisters } from './orderReconcile';
import { importKey } from './orderImport';
import {
  orderRows,
  putOrder,
  withOrders,
  withOrderTransaction,
} from './orderStore';

// All ids, titles and texts are invented for these tests.
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    expect(path.dirname(path.resolve(directory))).toBe(
      path.resolve(os.tmpdir()),
    );
    expect(path.basename(directory).startsWith('order-reports-')).toBe(true);
    rmSync(path.resolve(directory), { recursive: true, force: true });
  }
});
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'order-reports-'));
  directories.push(dir);
  return { orderRegisterDir: dir };
}
const worker: Chat = {
  key: 'codex:10000000-0000-4000-8000-000000000001',
  nativeId: '10000000-0000-4000-8000-000000000001',
  source: 'codex',
  title: 'Example worker',
  project: 'C:/Example/project',
  status: 'idle',
  touchedAtMs: 1000,
  href: null,
};
const claude: Chat = {
  ...worker,
  key: 'claude:local_20000000-0000-4000-8000-000000000002',
  nativeId: 'local_20000000-0000-4000-8000-000000000002',
  cliSessionId: '30000000-0000-4000-8000-000000000003',
  source: 'claude',
  title: 'Example Claude worker',
};
function order(patch: Partial<Order> = {}): Order {
  return OrderRecord.parse({
    id: randomUUID(),
    revision: 1,
    title: 'Example export',
    request: 'Build the example export.',
    owners: [worker.key],
    status: 'working',
    requestedAtMs: 1000,
    progressAtMs: 1000,
    checkedAtMs: 1000,
    updatedAtMs: 1000,
    stateAtMs: 1000,
    sourceKeys: [],
    ...patch,
  });
}
function stored(config: { orderRegisterDir: string }, id: string): Order {
  return withOrders(config, orderRows).find((item) => item.id === id)!;
}

it.each(['working', 'claimed', 'partial'] as const)(
  'marks a %s order delivered without changing the evidence verification level',
  (status) => {
    const config = fixture();
    const work = order({
      status,
      manualFields: status === 'claimed' ? ['status'] : [],
    });
    withOrders(config, (db) => putOrder(db, work));
    const [result] = reportOrders(
      config,
      {
        kind: 'report',
        reporter: worker.nativeId,
        orders: [
          {
            id: work.id,
            state: 'delivered',
            evidence: ['commit 0000000', 'tests: 12 of 12 pass'],
            remaining: 'Review the export.',
            decision: 'Approve the column order.',
            summary: 'The export is built and tested.',
          },
        ],
      },
      [worker],
    );
    expect(result).toMatchObject({
      id: work.id,
      status: { before: status, after: 'delivered' },
      kept: [],
    });
    const next = stored(config, work.id);
    expect(next).toMatchObject({
      status: 'delivered',
      remaining:
        'Review the export.\nBeslut som behövs: Approve the column order.',
      assessment: 'The export is built and tested.',
      revision: 2,
    });
    expect(next.evidence.map((item) => [item.ref, item.verification])).toEqual([
      ['commit 0000000', 'reported'],
      ['tests: 12 of 12 pass', 'reported'],
    ]);
    expect(next.evidence[0]?.label).toMatch(/^Rapport från Example worker, /u);
    expect(next.humanAtMs).toBeUndefined();
    expect(deliveryGroup(next)).toBe('delivered');
  },
);

it('a report keeps what a human decided or corrected', () => {
  const config = fixture();
  const delivered = order({ status: 'delivered' });
  const corrected = order({
    remaining: 'Human text',
    manualFields: ['remaining', 'status'],
    status: 'waiting',
  });
  withOrders(config, (db) => {
    putOrder(db, delivered);
    putOrder(db, corrected);
  });
  const results = reportOrders(
    config,
    {
      kind: 'report',
      reporter: claude.cliSessionId!,
      orders: [
        {
          id: delivered.id,
          state: 'in-progress',
          evidence: [],
          remaining: '',
          decision: '',
          summary: '',
        },
        {
          id: corrected.id,
          state: 'delivered',
          evidence: [],
          remaining: 'Agent text',
          decision: '',
          summary: '',
        },
      ],
    },
    [worker, claude],
  );
  expect(stored(config, delivered.id).status).toBe('delivered');
  expect(stored(config, corrected.id)).toMatchObject({
    status: 'waiting',
    remaining: 'Human text',
  });
  expect(results[1]?.kept).toEqual(['status', 'remaining']);
});

it('a report naming an unknown order changes nothing, and a merged order reports to its target', () => {
  const config = fixture();
  const target = order();
  const merged = order({ mergedInto: target.id });
  withOrders(config, (db) => {
    putOrder(db, target);
    putOrder(db, merged);
  });
  const entry = {
    state: 'waiting' as const,
    evidence: [],
    remaining: '',
    decision: '',
    summary: '',
  };
  expect(() =>
    reportOrders(
      config,
      {
        kind: 'report',
        reporter: worker.key,
        orders: [
          { ...entry, id: target.id },
          { ...entry, id: randomUUID() },
        ],
      },
      [worker],
    ),
  ).toThrow(/Okända uppdrags-id/u);
  expect(stored(config, target.id).status).toBe('working');
  reportOrders(
    config,
    {
      kind: 'report',
      reporter: worker.key,
      orders: [{ ...entry, id: merged.id }],
    },
    [worker],
  );
  expect(stored(config, target.id).status).toBe('waiting');
  expect(() =>
    reportOrders(
      config,
      {
        kind: 'report',
        reporter: 'codex:unknown',
        orders: [{ ...entry, id: target.id }],
      },
      [worker],
    ),
  ).toThrow(/känd Claude- eller Codex-chatt/u);
});

it('a chat registers an order once, in the register its imported orders belong to', () => {
  const config = fixture();
  const imported = order({
    register: 'example',
    sourceKeys: [importKey('example', 'R1')],
  });
  withOrders(config, (db) => putOrder(db, imported));
  const command = {
    kind: 'register' as const,
    reporter: worker.nativeId,
    order: {
      title: 'Example follow-up',
      request: 'Add an  example follow-up.',
      criteria: '',
      remaining: '',
      project: '',
      group: '',
    },
  };
  const first = registerOrder(config, command, [worker]);
  expect(first).toMatchObject({ register: 'example', existing: false });
  expect(stored(config, first.id)).toMatchObject({
    owners: [worker.key],
    project: worker.project,
    status: 'new',
    reviewRequired: true,
  });
  // The same request again, with other spacing, returns the registered order.
  expect(
    registerOrder(
      config,
      {
        ...command,
        order: { ...command.order, request: 'Add an example follow-up.' },
      },
      [worker],
    ),
  ).toMatchObject({ id: first.id, existing: true });
  // A registered order has no human messages to place it by, so each scan round leaves it.
  expect(withOrderTransaction(config, assignChatRegisters)).toBe(0);
  expect(stored(config, first.id).register).toBe('example');
});
