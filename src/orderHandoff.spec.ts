import { describe, expect, it } from 'vitest';
import { orderHandoffText } from '../shared/orderHandoff';
import { OMITTED_MARKER, redactSecrets } from '../shared/secretText';
import type { Order, OrdersView } from '../shared/orders';

const OWNER_KEY = 'claude:10000000-0000-4000-8000-000000000001';
const ORDER_ID = '20000000-0000-4000-8000-000000000001';

function order(patch: Partial<Order> = {}): Order {
  return {
    id: ORDER_ID,
    revision: 3,
    title: 'Example order',
    request: 'Build the example.\nSecond line of the request.',
    project: 'C:/Example/project',
    group: '',
    assessment: 'Half done',
    owners: [OWNER_KEY],
    status: 'working',
    remaining: 'Run verification',
    criteria: 'Export opens',
    requirements: [],
    evidence: [],
    sourceKeys: [],
    manualFields: [],
    confidence: 1,
    reviewRequired: false,
    register: '',
    requestedAtMs: Date.UTC(2026, 10, 1, 8, 30),
    updatedAtMs: Date.UTC(2026, 10, 2, 9, 0),
    progressAtMs: Date.UTC(2026, 10, 2, 9, 0),
    checkedAtMs: Date.UTC(2026, 10, 2, 9, 0),
    stateAtMs: 0,
    ...patch,
  };
}

const context: Pick<OrdersView, 'owners' | 'receipts'> = {
  owners: [
    {
      key: OWNER_KEY,
      title: 'Example owner',
      project: 'Example project',
      source: 'claude',
      nativeId: '10000000-0000-4000-8000-000000000001',
      archived: false,
      model: null,
      effort: null,
      settingsAtMs: 0,
      canOverride: true,
      overrideReason: '',
      href: null,
    },
  ],
  receipts: [],
};

describe('orderHandoffText', () => {
  it('opens with the handoff line and owner chat id, then the order in reading order', () => {
    const { text, omitted } = orderHandoffText(order(), context);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(
      /^Den här beställningen lämnas över från en tidigare ägare: Example owner \(Claude-chatt, id 10000000-0000-4000-8000-000000000001\)/,
    );
    expect(lines.filter((line) => line.startsWith('## '))).toEqual([
      '## Beställningen',
      '## Leveranskriterier',
      '## Bedömning',
      '## Nästa steg',
    ]);
    expect(text).toContain('# Example order');
    expect(text).toContain(`Beställnings-id: ${ORDER_ID}`);
    expect(text).toContain('Status: Ofullständigt – pågår');
    expect(text).toContain('Beställd: 2026-11-01 08:30 UTC');
    expect(text).toContain('Build the example.\nSecond line of the request.');
    expect(omitted).toEqual([]);
  });

  it('carries parts, evidence and reminder receipts and never cuts a long order', () => {
    const long = 'x'.repeat(19000);
    const { text } = orderHandoffText(
      order({
        request: long,
        requirements: ['First part', 'Second part'],
        evidence: [
          { label: 'Merge request', ref: '!12', verification: 'verified' },
        ],
      }),
      {
        ...context,
        receipts: [
          {
            id: '30000000-0000-4000-8000-000000000001',
            ownerKey: OWNER_KEY,
            orderIds: [ORDER_ID],
            createdAtMs: Date.UTC(2026, 10, 3, 10, 0),
            updatedAtMs: 0,
            status: 'received',
            observedModel: null,
            observedEffort: null,
            settingsVerified: false,
            purpose: 'owner',
            prompt: 'REMINDER PROMPT MUST NOT APPEAR',
            handoffPath: 'C:/private/handoff.json',
          },
        ],
      },
    );
    expect(text).toContain(long);
    expect(text).toContain('1. First part\n2. Second part');
    expect(text).toContain('- verified: Merge request · !12');
    expect(text).toContain('2026-11-03 10:00 UTC: received till Example owner');
    expect(text).not.toContain('REMINDER PROMPT');
    expect(text).not.toContain('handoff.json');
  });

  it('states plainly when the order has no owner', () => {
    const { text } = orderHandoffText(order({ owners: [] }), context);
    expect(text.split('\n')[0]).toMatch(/utan registrerad tidigare ägare/);
    expect(text).toContain('Tidigare ägare: saknas');
  });

  it('names a Claude Code session as a Claude chat, in the inventory and from its key', () => {
    const id = '10000000-0000-4000-8000-000000000001';
    const key = `claude-cli:${id}`;
    const started = {
      ...context.owners[0]!,
      key,
      source: 'claude-cli' as const,
    };
    for (const owners of [[started], []])
      expect(
        orderHandoffText(order({ owners: [key] }), { ...context, owners }).text,
      ).toContain(`Claude-chatt, id ${id}`);
  });

  it('names a chat that has left the inventory from its key', () => {
    const { text } = orderHandoffText(order(), { ...context, owners: [] });
    expect(text).toContain(
      'Claude-chatt, id 10000000-0000-4000-8000-000000000001',
    );
  });

  it('omits secret-like values, reports where, and keeps the rest', () => {
    const { text, omitted } = orderHandoffText(
      order({
        request: 'Deploy with password: hunter2hunter2 to the server',
        remaining: 'Rotate ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      }),
      context,
    );
    expect(text).not.toContain('hunter2hunter2');
    expect(text).not.toContain('ghp_abcdefghijkl');
    expect(text).toContain(`password: ${OMITTED_MARKER} to the server`);
    expect(text).toContain('## Utelämnat ur kopian');
    expect(omitted).toHaveLength(2);
    expect(omitted[0]).toMatch(/^Beställningstext: 1 värde/);
    expect(omitted[1]).toMatch(/^Nästa steg: 1 värde/);
  });

  it('redacts secret-like values in owner names', () => {
    const owner = { ...context.owners[0]!, title: 'token=syntheticvalue' };
    const { text, omitted } = orderHandoffText(order(), {
      ...context,
      owners: [owner],
    });
    expect(text).not.toContain('syntheticvalue');
    expect(text).toContain(`token=${OMITTED_MARKER}`);
    expect(omitted.some((entry) => entry.startsWith('Ägare:'))).toBe(true);
  });
});

describe('redactSecrets', () => {
  it.each([
    ['api_key=abcd1234efgh', 'api_key='],
    ['password=xyz', 'password='],
    ['"clientSecret": "s3cr3t-value"', '"clientSecret": "'],
    ['Authorization: Bearer abcdefghijklmnop', 'Authorization:'],
    ['https://user:pa55word@example.test/path', 'https://user:'],
    ['AKIAABCDEFGHIJKLMNOP', ''],
    ['-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----', ''],
  ])('omits the value in %j', (input, keep) => {
    const result = redactSecrets(input);
    expect(result.omitted.length).toBeGreaterThan(0);
    expect(result.text).toContain(OMITTED_MARKER);
    expect(result.text.startsWith(keep)).toBe(true);
    expect(result.text).not.toMatch(
      /abcd1234efgh|s3cr3t-value|pa55word|AKIAABCDEF|MIIEvQ|abcdefghijklmnop/,
    );
  });

  it('leaves ordinary prose untouched', () => {
    const prose = 'Add a token field to the form and show the order status.';
    expect(redactSecrets(prose)).toEqual({ text: prose, omitted: [] });
  });
});
