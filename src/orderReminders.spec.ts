import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  OrderRecord,
  ReminderReceipt,
  type OrderOwner,
} from '../shared/orders';
import {
  ORDER_REPORT_SKILL,
  coordinationScope,
  handoffLocations,
  reminderPrompt,
  reminderScope,
  queueOrderReminder,
  readOrderReminder,
  sendOrderReminder,
} from './orderReminders';
import { withOrders, putOrder, orderRows } from './orderStore';
import { orderInventory } from './orderOwners';
import { readJsonProcess } from './jsonProcess';
import { readProviderCatalog } from './providerCatalog';
import { auditCentralMessage } from './transport';
import type { CentralConfig } from './config';

vi.mock('./orderOwners', () => ({ orderInventory: vi.fn() }));
vi.mock('./jsonProcess', () => ({ readJsonProcess: vi.fn() }));
vi.mock('./providerCatalog', () => ({ readProviderCatalog: vi.fn() }));
vi.mock('./transport', () => ({
  auditCentralMessage: vi.fn(),
  deliverCentralMessage: vi.fn(),
}));
const owner: OrderOwner = {
  key: 'codex:10000000-0000-4000-8000-000000000001',
  nativeId: '10000000-0000-4000-8000-000000000001',
  title: 'Example owner',
  project: 'C:/Example/project',
  source: 'codex',
  archived: false,
  model: 'example-model',
  effort: 'high',
  settingsAtMs: 1000,
  canOverride: true,
  overrideReason: 'Native next turn',
  href: null,
};
const directories: string[] = [];
it('fits one hundred long orders while retaining full details in the separate handoff', () => {
  const orders = Array.from({ length: 100 }, () => ({
    ...order(),
    title: 'x'.repeat(240),
    request: 'r'.repeat(20000),
    remaining: 'm'.repeat(10000),
  }));
  expect(
    reminderPrompt(owner, orders, 'C:\\Data\\orders.json').length,
  ).toBeLessThan(24000);
});
function fixture(): CentralConfig {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'order-reminder-'));
  directories.push(dataDir);
  vi.mocked(orderInventory).mockResolvedValue({
    owners: [owner],
    chats: [],
    errors: [],
  });
  vi.mocked(auditCentralMessage).mockResolvedValue();
  vi.mocked(readProviderCatalog).mockResolvedValue({
    models: [
      { id: 'example-model', label: 'Example', efforts: ['high', 'ultra'] },
    ],
    source: 'fixture',
    fetchedAtMs: 1000,
  });
  return {
    dataDir,
    orderRegisterDir: dataDir,
    codexHome: dataDir,
    claudeSessionRoots: [dataDir],
    claudeTranscriptRoot: dataDir,
    relations: [],
    bridgeRoot: dataDir,
    codexCallerThreadId: randomUUID(),
  };
}
function order() {
  return OrderRecord.parse({
    id: randomUUID(),
    revision: 1,
    title: 'Export',
    request: 'Build the export',
    owners: [owner.key],
    requestedAtMs: 1000,
    progressAtMs: 1000,
    checkedAtMs: 1000,
    updatedAtMs: 1000,
    sourceKeys: [],
  });
}
afterEach(() => {
  vi.clearAllMocks();
  for (const directory of directories.splice(0)) {
    expect(path.dirname(path.resolve(directory))).toBe(
      path.resolve(os.tmpdir()),
    );
    expect(path.basename(directory).startsWith('order-reminder-')).toBe(true);
    rmSync(path.resolve(directory), { recursive: true, force: true });
  }
});

it.each([
  // [the owner's saved choice, requested, sent]
  [true, {}, undefined],
  [true, { model: 'example-model' }, undefined],
  [true, { model: 'plain-model' }, false],
  [false, { model: 'plain-model' }, undefined],
  [null, { daybreak: true }, true],
  [true, { model: 'plain-model', daybreak: false }, false],
] as const)(
  'a reminder to an owner with Daybreak saved as %s that asks for %j is sent with %s',
  async (daybreak, choice, sent) => {
    const config = fixture();
    vi.mocked(readProviderCatalog).mockResolvedValue({
      models: [
        {
          id: 'example-model',
          label: 'Example',
          efforts: [],
          daybreak: true,
        },
        { id: 'plain-model', label: 'Plain', efforts: [] },
      ],
      source: 'fixture',
      fetchedAtMs: 1000,
    });
    vi.mocked(readJsonProcess).mockResolvedValue({ ok: true });
    await sendOrderReminder(
      config,
      { ...owner, daybreak },
      ReminderReceipt.parse({
        id: randomUUID(),
        ownerKey: owner.key,
        orderIds: [],
        createdAtMs: 1000,
        updatedAtMs: 1000,
        status: 'sending',
        prompt: 'Example reminder',
        ...choice,
      }),
    );
    const input = vi.mocked(readJsonProcess).mock.calls[0]![1];
    expect((JSON.parse(input) as { daybreak?: boolean }).daybreak).toBe(sent);
  },
);

it('refuses a Daybreak choice that the owner or its model does not allow, before sending', async () => {
  for (const daybreak of [undefined, true]) {
    const config = fixture();
    const input = order();
    vi.mocked(orderInventory).mockResolvedValue({
      owners: [{ ...owner, daybreak }],
      chats: [],
      errors: [],
    });
    withOrders(config, (db) => putOrder(db, input));
    const send = vi.fn();
    const { id } = queueOrderReminder(
      config,
      { requestId: randomUUID(), ownerKey: owner.key, daybreak: true },
      send,
    );
    await vi.waitFor(() =>
      expect(readOrderReminder(config, id)).toMatchObject({
        status: 'failed',
        error: 'Daybreak kan inte väljas för chatten och modellen.',
      }),
    );
    expect(send).not.toHaveBeenCalled();
  }
});

it('exact scope excludes postponed, cancelled, delivered and merged orders', () => {
  const orders = [
    order(),
    { ...order(), status: 'delivered' as const },
    { ...order(), status: 'postponed' as const },
    { ...order(), status: 'cancelled' as const },
    { ...order(), mergedInto: randomUUID() },
  ];
  expect(reminderScope(orders, owner.key)).toEqual([orders[0]]);
  expect(() => reminderScope(orders, owner.key, [orders[1]!.id])).toThrow(
    /urval/iu,
  );
});

it('delegation starts at three included orders and uses both host-readable locations', () => {
  const orders = [order(), order(), order()];
  expect(
    reminderPrompt(owner, orders.slice(0, 2), 'C:\\Data\\orders.json'),
  ).not.toContain('Du får delegera');
  expect(reminderPrompt(owner, orders, 'C:\\Data\\orders.json')).toContain(
    'Du får delegera',
  );
  // Every reminder ends by sending the owner to the reporting skill instead of a chat message.
  const prompt = reminderPrompt(owner, orders, 'C:\\Data\\orders.json');
  expect(prompt).toContain(
    `Rapportera med skillen ${ORDER_REPORT_SKILL} när arbetet är klart eller när du inte kommer längre, i stället för att skriva en slutrapport som meddelande. Ange en post per uppdrags-id ovan`,
  );
  expect(prompt).toContain(
    'läge (delivered, in-progress, waiting eller not-started)',
  );
  expect(prompt).toContain('Använd delivered när allt beställt är levererat.');
  expect(handoffLocations('C:\\Data\\orders.json').wsl).toBe(
    '/mnt/c/Data/orders.json',
  );
});

it('reserves intent synchronously, sends once, freezes revisions and preserves native override parameters', async () => {
  const config = fixture();
  const original = order();
  withOrders(config, (db) => putOrder(db, original));
  vi.mocked(readJsonProcess).mockResolvedValue({ ok: true });
  const input = {
    requestId: randomUUID(),
    ownerKey: owner.key,
    orderIds: [original.id],
    model: 'example-model',
    effort: 'ultra',
  };
  const receipt = queueOrderReminder(config, input);
  queueOrderReminder(config, input);
  expect(receipt.status).toBe('preparing');
  await vi.waitFor(() =>
    expect(readOrderReminder(config, input.requestId)?.status).toBe('queued'),
  );
  expect(readJsonProcess).toHaveBeenCalledOnce();
  const args = vi.mocked(readJsonProcess).mock.calls[0]!;
  expect(JSON.parse(args[1]) as unknown).toMatchObject({
    nativeId: owner.nativeId,
    model: 'example-model',
    effort: 'ultra',
  });
  expect(auditCentralMessage).toHaveBeenCalledWith(
    config,
    expect.stringContaining(original.id),
  );
  expect(
    JSON.parse(readFileSync(receipt.handoffPath!, 'utf8')) as unknown,
  ).toMatchObject({
    schema: 'command-central.orders.handoff/v1',
    orders: [{ id: original.id, revision: 1 }],
  });
  expect(readOrderReminder(config, input.requestId)?.settingsVerified).toBe(
    false,
  );
  expect(withOrders(config, orderRows)[0]?.status).toBe('new');
  expect(() =>
    queueOrderReminder(config, { ...input, effort: 'high' }),
  ).toThrow(/annat/u);
});

it('blocks archived owners without unarchiving or sending', async () => {
  const config = fixture();
  const original = order();
  withOrders(config, (db) => putOrder(db, original));
  vi.mocked(orderInventory).mockResolvedValue({
    owners: [{ ...owner, archived: true }],
    chats: [],
    errors: [],
  });
  const input = { requestId: randomUUID(), ownerKey: owner.key };
  queueOrderReminder(config, input);
  await vi.waitFor(() =>
    expect(readOrderReminder(config, input.requestId)?.status).toBe('failed'),
  );
  expect(readJsonProcess).not.toHaveBeenCalled();
  expect(auditCentralMessage).not.toHaveBeenCalled();
});

it('uncertain transport never automatically redelivers', async () => {
  const config = fixture();
  withOrders(config, (db) => putOrder(db, order()));
  const send = vi.fn().mockRejectedValue(new Error('Synthetic timeout'));
  const input = { requestId: randomUUID(), ownerKey: owner.key };
  queueOrderReminder(config, input, send);
  await vi.waitFor(() =>
    expect(readOrderReminder(config, input.requestId)?.status).toBe(
      'indeterminate',
    ),
  );
  queueOrderReminder(config, input, send);
  expect(send).toHaveBeenCalledOnce();
});

it('invalid catalog choices and hygiene failures send nothing', async () => {
  const config = fixture();
  withOrders(config, (db) => putOrder(db, order()));
  const invalid = {
    requestId: randomUUID(),
    ownerKey: owner.key,
    model: 'not-in-catalog',
  };
  queueOrderReminder(config, invalid);
  await vi.waitFor(() =>
    expect(readOrderReminder(config, invalid.requestId)?.status).toBe('failed'),
  );
  vi.mocked(auditCentralMessage).mockRejectedValueOnce(
    new Error('Synthetic audit refusal'),
  );
  const rejected = { requestId: randomUUID(), ownerKey: owner.key };
  queueOrderReminder(config, rejected);
  await vi.waitFor(() =>
    expect(readOrderReminder(config, rejected.requestId)?.status).toBe(
      'failed',
    ),
  );
  expect(readJsonProcess).not.toHaveBeenCalled();
});

it('coordination asks a chosen chat to follow up only incomplete orders with their owners', async () => {
  const config = fixture();
  const coordinator: OrderOwner = {
    ...owner,
    key: 'codex:20000000-0000-4000-8000-000000000002',
    nativeId: '20000000-0000-4000-8000-000000000002',
    title: 'Example coordinator',
  };
  vi.mocked(orderInventory).mockResolvedValue({
    owners: [owner, coordinator],
    chats: [],
    errors: [],
  });
  const incomplete = [order(), { ...order(), title: 'R2 · Second' }];
  const partial = { ...order(), status: 'partial' as const };
  withOrders(config, (db) => {
    for (const item of [...incomplete, partial]) putOrder(db, item);
  });
  vi.mocked(readJsonProcess).mockResolvedValue({ ok: true });
  expect(() =>
    coordinationScope([...incomplete, partial], [partial.id]),
  ).toThrow(/urval/iu);
  expect(() =>
    queueOrderReminder(config, {
      requestId: randomUUID(),
      ownerKey: coordinator.key,
      orderIds: [incomplete[0]!.id],
      purpose: 'coordinator',
      link: 'https://example.com/#orders',
    }),
  ).toThrow(/lokala/u);
  const input = {
    requestId: randomUUID(),
    ownerKey: coordinator.key,
    orderIds: incomplete.map((item) => item.id),
    purpose: 'coordinator' as const,
    link: 'http://127.0.0.1:43123/#orders?register=example&state=incomplete',
  };
  const receipt = queueOrderReminder(config, input);
  expect(receipt).toMatchObject({ purpose: 'coordinator', link: input.link });
  await vi.waitFor(() =>
    expect(readOrderReminder(config, input.requestId)?.status).toBe('queued'),
  );
  const sent = JSON.parse(vi.mocked(readJsonProcess).mock.calls[0]![1]) as {
    nativeId: string;
    prompt: string;
  };
  expect(sent.nativeId).toBe(coordinator.nativeId);
  expect(sent.prompt).toContain(
    'Du ska samordna de 2 återstående ofullständiga beställningarna med respektive ägare.',
  );
  expect(sent.prompt).toContain(
    `Samlingssidan visar vad det handlar om: ${input.link}`,
  );
  expect(sent.prompt).toContain(
    `- Example owner (codex ${owner.nativeId}): Export; R2 · Second`,
  );
  expect(sent.prompt).toContain(
    `Be varje ägare rapportera med skillen ${ORDER_REPORT_SKILL} i sin egen chatt, så att registret uppdateras.`,
  );
  expect(sent.prompt).toContain(
    `Rapportera med skillen ${ORDER_REPORT_SKILL} när arbetet är klart eller när du inte kommer längre, i stället för att skriva en slutrapport som meddelande. Ange en post per uppdrags-id i underlaget`,
  );
  expect(
    JSON.parse(readFileSync(receipt.handoffPath!, 'utf8')) as unknown,
  ).toMatchObject({ purpose: 'coordinator', link: input.link });
  expect(() =>
    queueOrderReminder(config, { ...input, purpose: 'owner' }),
  ).toThrow(/annat/u);
});
