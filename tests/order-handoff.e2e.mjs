import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

const OWNER_KEY = 'claude:10000000-0000-4000-8000-000000000001';
const SECRET = 'hunter2-Invented-Value';

function order(n, patch) {
  return {
    id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    revision: 1,
    title: `Example order ${n}`,
    request: `Build example ${n}`,
    project: 'C:/Example/example-project',
    group: '',
    assessment: '',
    owners: [OWNER_KEY],
    status: 'working',
    register: '',
    remaining: 'Run verification',
    criteria: 'Export opens',
    requirements: [],
    evidence: [],
    sourceKeys: [],
    manualFields: [],
    confidence: 1,
    reviewRequired: false,
    requestedAtMs: Date.UTC(2026, 10, 1, 8, 30),
    updatedAtMs: 1000,
    progressAtMs: 1000,
    checkedAtMs: 1000,
    stateAtMs: 1000,
    ...patch,
  };
}

/** Three invented orders: short, long with several parts and a secret, and one without an owner. */
function register() {
  return {
    orders: [
      order(1),
      order(2, {
        status: 'delivered',
        request: `${'Long request line.\n'.repeat(400)}Deploy with password: ${SECRET} afterwards.`,
        requirements: ['First part', 'Second part', 'Third part'],
        evidence: [
          { label: 'Merge request', ref: '!12', verification: 'verified' },
        ],
        assessment: 'Delivered and observed',
      }),
      order(3, { owners: [], status: 'postponed' }),
      order(4, { status: 'cancelled' }),
    ],
    registers: [],
    originals: [],
    owners: [
      {
        key: OWNER_KEY,
        title: 'Example owner',
        project: 'C:/Example/example-project',
        source: 'claude',
        nativeId: OWNER_KEY.slice(7),
        archived: false,
        model: null,
        effort: null,
        settingsAtMs: 1000,
        canOverride: true,
        overrideReason: '',
        href: null,
      },
    ],
    sources: [],
    receipts: [],
    settings: {
      enabled: false,
      intervalMinutes: 5,
      chatsPerRun: 4,
      classifierModel: 'example',
    },
    scan: {
      running: false,
      phase: 'Omgång klar',
      totalChats: 3,
      checkedChats: 3,
      completeChats: 3,
      messages: 0,
      finishedAtMs: 1000,
    },
    registerDir: 'C:/Example/register',
  };
}

async function open(fixture, { clipboard = 'real' } = {}) {
  const context = await fixture.browser.newContext({
    permissions:
      clipboard === 'real' ? ['clipboard-read', 'clipboard-write'] : [],
  });
  const page = await context.newPage();
  if (clipboard === 'denied')
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async () => {
            throw new Error('Invented clipboard denial');
          },
        },
      });
    });
  const state = register();
  const commands = [];
  await page.route('**/api/action', async (route) => {
    const request = route.request().postDataJSON();
    if (request.action !== 'orders') return route.continue();
    commands.push(request.command);
    await route.fulfill({ json: state });
  });
  await page.goto(fixture.url);
  await page.locator('[data-chat-key]').first().waitFor();
  await page
    .getByRole('button', { name: 'Beställningar', exact: true })
    .click();
  await page.locator('.order-card').first().waitFor();
  // The default filter hides cancelled orders; show every state so the ownerless one is present too.
  await page.locator('#orders-register').selectOption('*');
  return { page, state, commands };
}

async function copyFrom(page, orderId) {
  const card = page.locator(`[data-order-id="${orderId}"]`);
  const button = card.locator('[data-action="copy-order"]');
  await button.click();
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-order-id="${id}"] [data-action="copy-order"]`)
        .textContent.startsWith('Kopierad'),
    orderId,
  );
  // Windows turns line feeds into CR+LF on the clipboard; compare the text itself.
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  return clip.replaceAll('\r\n', '\n');
}

test('a short order copies as a self-contained first message without changing the register', async () => {
  const fixture = await openFixture();
  try {
    const { page, state, commands } = await open(fixture);
    const before = JSON.stringify(state);
    const copied = await copyFrom(page, state.orders[0].id);
    assert.match(
      copied.split('\n')[0],
      /^Den här beställningen lämnas över från en tidigare ägare: Example owner \(Claude-chatt, id 10000000-0000-4000-8000-000000000001\)/,
    );
    for (const expected of [
      '# Example order 1',
      `Beställnings-id: ${state.orders[0].id}`,
      'Status: Ofullständigt – pågår',
      'Beställd: 2026-11-01 08:30 UTC',
      'Build example 1',
      'Export opens',
      'Run verification',
    ])
      assert.ok(copied.includes(expected), `missing: ${expected}`);
    assert.equal(JSON.stringify(state), before);
    assert.ok(
      commands.every((command) => command.kind === 'list'),
      'copying only reads the register',
    );
    assert.ok(
      fixture.commands.every(
        (request) => !['open', 'send', 'create-chat'].includes(request.action),
      ),
    );
  } finally {
    await fixture.close();
  }
});

test('a long order keeps every part uncut and leaves the secret out', async () => {
  const fixture = await openFixture();
  try {
    const { page, state } = await open(fixture);
    const copied = await copyFrom(page, state.orders[1].id);
    assert.equal(copied.split('Long request line.').length - 1, 400);
    assert.ok(copied.includes('1. First part\n2. Second part\n3. Third part'));
    assert.ok(copied.includes('- verified: Merge request · !12'));
    assert.ok(copied.includes('Status: Levererat inom beställt omfång'));
    assert.ok(!copied.includes(SECRET));
    assert.ok(copied.includes('password: [utelämnad: hemlighet] afterwards.'));
    assert.ok(copied.includes('## Utelämnat ur kopian'));
    assert.ok(copied.includes('- Beställningstext: 1 värde'));
  } finally {
    await fixture.close();
  }
});

test('an order without an owner says so, whatever its status', async () => {
  const fixture = await openFixture();
  try {
    const { page, state } = await open(fixture);
    const copied = await copyFrom(page, state.orders[2].id);
    assert.match(copied.split('\n')[0], /utan registrerad tidigare ägare/);
    assert.ok(copied.includes('Tidigare ägare: saknas'));
    assert.ok(copied.includes('Status: Planerad senare'));
    // Cancelled orders sit behind their own filter and carry the button too.
    await page.locator('#orders-filter').selectOption('cancelled');
    const cancelled = await copyFrom(page, state.orders[3].id);
    assert.ok(cancelled.includes('Status: Avbruten'));
  } finally {
    await fixture.close();
  }
});

test('the copy is read from the register at the click, not from the card on screen', async () => {
  const fixture = await openFixture();
  try {
    const { page, state } = await open(fixture);
    state.orders[0].request =
      'Changed in the register after the card was drawn';
    const copied = await copyFrom(page, state.orders[0].id);
    assert.ok(copied.includes('Changed in the register after the card'));
    assert.ok(!copied.includes('Build example 1'));
  } finally {
    await fixture.close();
  }
});

test('a clipboard failure is visible and the copy can be retried', async () => {
  const fixture = await openFixture();
  try {
    const { page, state } = await open(fixture, { clipboard: 'denied' });
    const button = page
      .locator(`[data-order-id="${state.orders[0].id}"]`)
      .locator('[data-action="copy-order"]');
    await button.click();
    await page.waitForFunction(
      (id) =>
        document.querySelector(
          `[data-order-id="${id}"] [data-action="copy-order"]`,
        ).textContent === 'Kunde inte kopiera',
      state.orders[0].id,
    );
    assert.equal(await button.isEnabled(), true);
  } finally {
    await fixture.close();
  }
});
