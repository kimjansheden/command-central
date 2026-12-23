import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

function register() {
  const ownerKey = 'codex:10000000-0000-4000-8000-000000000001';
  const statuses = { 1: 'working', 2: 'partial', 3: 'delivered', 4: 'claimed' };
  const orders = [1, 2, 3, 4].map((n) => ({
    id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    revision: 1,
    title: `Example order ${n}`,
    request: `Build example ${n}`,
    project: 'C:/Example/example-project',
    group: n === 1 ? 'First area' : '',
    assessment: n === 3 ? 'Delivered and observed' : '',
    owners: [ownerKey],
    status: statuses[n],
    register: n === 4 ? '' : 'example-register',
    remaining: 'Run verification',
    criteria: 'Export opens',
    requirements: [],
    evidence: [],
    sourceKeys: [],
    manualFields: [],
    confidence: 1,
    reviewRequired: false,
    requestedAtMs: 1000,
    updatedAtMs: 1000,
    progressAtMs: 1000,
    checkedAtMs: 1000,
    stateAtMs: 1000,
  }));
  return {
    orders,
    registers: [
      {
        name: 'example-register',
        title: 'Example report',
        period: '2026-01-01',
        checkedAt: '',
        importedAtMs: 1000,
        coverage: [
          {
            label: 'Urval',
            text: 'Messages in the example period.',
            items: ['First example source', 'Second example source'],
          },
          { label: '', text: 'A plain example paragraph.', items: [] },
        ],
        inventoryKey: 'inventory:example',
      },
    ],
    originals: [
      {
        register: 'example-register',
        id: 'example-source-2',
        atMs: Date.parse('2026-01-02T10:00:00Z'),
        title: 'Example planning chat',
        provider: 'codex',
        line: '7',
        provenance: 'Example human original',
        thread: ownerKey.slice(6),
        path: 'C:/Example/rollout.jsonl',
        sha256: 'example-hash',
        text: 'Please build example 1',
        truncated: false,
        orderIds: [orders[0].id],
      },
      {
        register: 'example-register',
        id: 'example-source-1',
        atMs: Date.parse('2026-01-01T10:00:00Z'),
        title: 'Example other chat',
        provider: 'claude',
        line: '',
        provenance: '',
        thread: '',
        path: '',
        sha256: '',
        text: 'An earlier example message',
        truncated: true,
        orderIds: [],
      },
    ],
    owners: [
      {
        key: ownerKey,
        title: 'Example owner',
        project: 'C:/Example/example-project',
        source: 'codex',
        nativeId: ownerKey.slice(6),
        archived: false,
        model: 'synthetic-codex',
        effort: 'high',
        daybreak: true,
        settingsAtMs: 1000,
        canOverride: true,
        overrideReason: 'Next applicable turn',
        href: 'codex://threads/example',
      },
      {
        key: 'claude:30000000-0000-4000-8000-000000000003',
        title: 'Example coordinator',
        project: 'C:/Example/coordination',
        source: 'claude',
        nativeId: '30000000-0000-4000-8000-000000000003',
        archived: false,
        model: null,
        effort: null,
        settingsAtMs: 1000,
        canOverride: false,
        overrideReason: 'Example model note',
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
      totalChats: 4,
      checkedChats: 2,
      completeChats: 1,
      messages: 10,
      finishedAtMs: 1000,
    },
    registerDir: 'C:/Example/register',
  };
}

async function ordersPage(
  fixture,
  change = () => {},
  { receiptStatus = 'queued' } = {},
) {
  const page = await fixture.browser.newPage();
  await page.addInitScript(() => {
    window.copiedValues = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.copiedValues.push(value);
        },
      },
    });
    window.orderNativeOpens = [];
    window.commandCentral = {
      openChat: async (href) => {
        window.orderNativeOpens.push(href);
      },
    };
  });
  const state = register();
  change(state);
  const commands = [];
  await page.route('**/api/action', async (route) => {
    const request = route.request().postDataJSON();
    if (request.action !== 'orders') return route.continue();
    const command = request.command;
    commands.push(command);
    let result = state;
    if (command.kind === 'save') {
      const previous = state.orders.find((order) => order.id === command.id);
      Object.assign(previous, command.patch);
      previous.revision++;
      result = previous;
    }
    if (['remind', 'coordinate'].includes(command.kind)) {
      result = {
        id: command.requestId,
        ownerKey: command.ownerKey ?? command.coordinatorKey,
        orderIds: command.orderIds,
        purpose: command.kind === 'coordinate' ? 'coordinator' : 'owner',
        createdAtMs: 1000,
        updatedAtMs: 1000,
        status: receiptStatus,
        model: command.model,
        effort: command.effort,
        observedModel: null,
        observedEffort: null,
        settingsVerified: false,
      };
      state.receipts.unshift(result);
    }
    if (command.kind === 'location')
      result = { directory: command.directory, copied: true };
    if (command.kind === 'scan') {
      state.scan.running = true;
      state.scan.phase = 'Läser historik';
      result = state.scan;
    }
    await route.fulfill({ json: result });
  });
  await page.goto(fixture.url);
  await page.locator('[data-chat-key]').first().waitFor();
  await page.locator('#message').fill('Unsent chat draft');
  await page
    .getByRole('button', { name: 'Beställningar', exact: true })
    .click();
  await page.locator('.order-card').first().waitFor();
  return { page, state, commands };
}

/** Owner and editing controls sit in each card's collapsed Åtgärder section. */
async function openActions(card) {
  await card.locator('summary', { hasText: 'Åtgärder' }).click();
}

test('orders workspace filters delivery state and preserves chat drafts across tabs', async () => {
  const fixture = await openFixture();
  try {
    const { page } = await ordersPage(fixture);
    assert.equal(await page.locator('.order-card').count(), 3);
    const first = page.locator('.order-card').first();
    await openActions(first);
    await first
      .getByRole('button', { name: 'Öppna Example owner', exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.orderNativeOpens), [
      'codex://threads/example',
    ]);
    assert.equal(await page.locator('.workspace').isVisible(), false);
    assert.deepEqual(
      await page.locator('#orders-filter option').allTextContents(),
      [
        'Alla',
        'Levererat inom beställt omfång',
        'Verifierat delomfång',
        'Ofullständigt',
        'Planerad senare',
      ],
    );
    await page.locator('#orders-filter').selectOption('incomplete');
    assert.equal(await page.locator('.order-card').count(), 1);
    assert.equal(
      await page.locator('#orders-count').textContent(),
      '1 av 3 krav visas',
    );
    await page.locator('#orders-filter').selectOption('');
    assert.equal(await page.locator('.order-card').count(), 3);
    await page.locator('#orders-search').fill('example 2');
    assert.equal(await page.locator('.order-card').count(), 1);
    await page.getByRole('button', { name: 'Chattar', exact: true }).click();
    assert.equal(
      await page.locator('#message').inputValue(),
      'Unsent chat draft',
    );
  } finally {
    await fixture.close();
  }
});

test('an open order is marked delivered with one click in its actions', async () => {
  const fixture = await openFixture();
  try {
    const { page, state, commands } = await ordersPage(fixture);
    const card = page.locator('.order-card').filter({
      has: page.getByRole('heading', { name: 'Example order 1', exact: true }),
    });
    await openActions(card);
    await card
      .getByRole('button', { name: 'Markera som levererad', exact: true })
      .click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.order-card')].some(
        (item) =>
          item.querySelector('h3')?.textContent === 'Example order 1' &&
          item.querySelector('.badge')?.textContent ===
            'Levererat inom beställt omfång',
      ),
    );
    const save = commands.find((command) => command.kind === 'save');
    assert.equal(save.id, state.orders[0].id);
    assert.deepEqual(save.patch, { status: 'delivered' });
  } finally {
    await fixture.close();
  }
});

test('manual edits patch only changed fields and scan state becomes visible immediately', async () => {
  const fixture = await openFixture();
  try {
    const { page, commands } = await ordersPage(fixture);
    const first = page.locator('.order-card').first();
    await openActions(first);
    await first
      .getByRole('button', { name: 'Redigera / tilldela ägare' })
      .click();
    await page.locator('#order-edit-title').fill('Updated export title');
    await page.getByRole('button', { name: 'Spara beställning' }).click();
    await page.getByRole('heading', { name: 'Updated export title' }).waitFor();
    assert.deepEqual(
      commands.find((command) => command.kind === 'save').patch,
      { title: 'Updated export title' },
    );
    await page.locator('#orders-scan').click();
    await page.waitForFunction(() =>
      document
        .querySelector('#orders-status')
        .textContent.includes('Läser historik'),
    );
    assert.equal(await page.locator('#orders-scan').isDisabled(), true);
  } finally {
    await fixture.close();
  }
});

test('reminder click sends exact assignment scope and native model choices once', async () => {
  const fixture = await openFixture();
  try {
    const { page, state, commands } = await ordersPage(fixture);
    const card = page.locator('.order-card').filter({
      has: page.getByRole('heading', {
        name: 'Example order 1',
        exact: true,
      }),
    });
    await openActions(card);
    const model = card.getByRole('combobox', {
      name: 'Modell för Example owner',
      exact: true,
    });
    await model.focus();
    await model
      .locator('option[value="synthetic-codex"]')
      .waitFor({ state: 'attached' });
    await model.selectOption('synthetic-codex');
    await card
      .getByRole('combobox', {
        name: 'Thinking effort för Example owner',
        exact: true,
      })
      .selectOption('high');
    // A model without Daybreak says that it ends; one that has it offers the choice.
    const daybreak = card.getByRole('combobox', {
      name: 'Daybreak för Example owner',
      exact: true,
    });
    await model.selectOption('synthetic-codex-alternate');
    await card
      .getByText(
        'Daybreak stängs av, eftersom Synthetic alternate model inte har det.',
        { exact: true },
      )
      .waitFor();
    assert.equal(await daybreak.isVisible(), false);
    await model.selectOption('synthetic-codex');
    await daybreak.selectOption('Daybreak av');
    await card
      .getByRole('combobox', {
        name: 'Thinking effort för Example owner',
        exact: true,
      })
      .selectOption('high');
    await card
      .getByRole('button', {
        name: 'Skicka påminnelse om uppdraget',
        exact: true,
      })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector('#orders-list')
        .textContent.includes('Köad för nästa tillämpliga tur'),
    );
    const reminders = commands.filter((command) => command.kind === 'remind');
    assert.equal(reminders.length, 1);
    assert.deepEqual(reminders[0].orderIds, [state.orders[0].id]);
    assert.equal(reminders[0].model, 'synthetic-codex');
    assert.equal(reminders[0].effort, 'high');
    assert.equal(reminders[0].daybreak, false);
    assert.equal(state.orders[0].status, 'working');
  } finally {
    await fixture.close();
  }
});

test('a reminder line follows its receipt while the requirement stays open', async () => {
  const fixture = await openFixture();
  try {
    const { page, state } = await ordersPage(fixture, undefined, {
      receiptStatus: 'preparing',
    });
    const card = page.locator('.order-card').filter({
      has: page.getByRole('heading', { name: 'Example order 1', exact: true }),
    });
    await openActions(card);
    await card
      .getByRole('button', {
        name: 'Skicka påminnelse om uppdraget',
        exact: true,
      })
      .click();
    // The click's own read redraws the report once, with the receipt still being prepared.
    const line = card.locator('p', { hasText: 'Senaste påminnelse:' });
    await line.waitFor({ state: 'attached' });
    await openActions(card);
    assert.match(await line.textContent(), /Förbereder underlag/);
    state.receipts[0].status = 'queued';
    state.receipts[0].updatedAtMs = 2000;
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.order-card p')].some(
          (line) =>
            line.textContent.startsWith('Senaste påminnelse:') &&
            line.textContent.includes('Köad för nästa tillämpliga tur'),
        ),
      undefined,
      { timeout: 10000 },
    );
    assert.equal(
      await card
        .locator('details', {
          has: page.locator('summary', { hasText: 'Åtgärder' }),
        })
        .evaluate((details) => details.open),
      true,
      'the requirement the operator reads stays open',
    );
  } finally {
    await fixture.close();
  }
});

test('report shows the register summary, groups by area and filters from a status card', async () => {
  const fixture = await openFixture();
  try {
    const { page } = await ordersPage(fixture);
    assert.equal(
      await page.locator('#orders-title').textContent(),
      'Example report',
    );
    const summary = await page.locator('#orders-summary').textContent();
    assert.match(
      summary,
      /3 krav i 2 områden. 1 är levererade inom beställt omfång, 1 har verifierat delomfång, 1 är ofullständiga och 0 är planerade till senare/,
    );
    assert.deepEqual(
      await page
        .locator('#orders-groups .status-card strong')
        .allTextContents(),
      [
        '1 levererade inom beställt omfång',
        '1 verifierade delomfång',
        '1 ofullständiga',
        'Planerade till senare: 0',
      ],
    );
    assert.deepEqual(
      await page.locator('#orders-list .group-title').allTextContents(),
      ['First area', 'example-project'],
    );
    assert.deepEqual(
      await page.locator('.order-card .badge').allTextContents(),
      [
        'Ofullständigt',
        'Verifierat delomfång',
        'Levererat inom beställt omfång',
      ],
    );
    await page.locator('.status-card[data-delivery-group="delivered"]').click();
    assert.equal(
      await page.locator('#orders-filter').inputValue(),
      'delivered',
    );
    assert.equal(await page.locator('.order-card').count(), 1);
    assert.match(
      await page.locator('.order-card').textContent(),
      /Delivered and observed/,
    );
    assert.equal(await page.locator('#orders-next-list .card').count(), 1);
    assert.equal(await page.locator('#orders-next-list .card li').count(), 2);
    assert.equal(
      await page.locator('#orders-owner-cards .owner-index a').count(),
      3,
    );
  } finally {
    await fixture.close();
  }
});

test('the register choice scopes the report to one register', async () => {
  const fixture = await openFixture();
  try {
    const { page } = await ordersPage(fixture);
    assert.deepEqual(
      await page.locator('#orders-register option').allTextContents(),
      ['Example report (3)', 'Från chattar och egna (1)', 'Alla register (4)'],
    );
    await page.locator('#orders-register').selectOption('');
    assert.equal(
      await page.locator('#orders-title').textContent(),
      'Beställningar från chattar',
    );
    assert.equal(await page.locator('.order-card').count(), 1);
    assert.equal(
      await page.locator('.order-card .badge').textContent(),
      'Ofullständigt',
    );
    await page.locator('#orders-register').selectOption('*');
    assert.equal(await page.locator('.order-card').count(), 4);
    assert.equal(
      await page.locator('#orders-count').textContent(),
      '4 av 4 krav visas',
    );
  } finally {
    await fixture.close();
  }
});

test('settings save the chosen register folder through the dashboard', async () => {
  const fixture = await openFixture();
  try {
    const { page, commands } = await ordersPage(fixture);
    await page
      .getByRole('button', { name: 'Inställningar', exact: true })
      .click();
    await page.locator('#settings-register').fill('C:/Example/moved');
    await page.getByRole('button', { name: 'Spara', exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector('#settings-status').textContent.includes('Sparat'),
    );
    assert.deepEqual(
      commands.filter((command) => command.kind === 'location'),
      [{ kind: 'location', directory: 'C:/Example/moved' }],
    );
    assert.equal(
      await page.locator('#register-directory').textContent(),
      'C:/Example/moved',
    );
  } finally {
    await fixture.close();
  }
});

test('coverage notes and original sources follow the register, and a requirement links to its original', async () => {
  const fixture = await openFixture();
  try {
    const { page } = await ordersPage(fixture);
    const coverage = page.locator('#orders-coverage');
    await coverage.waitFor();
    assert.equal(
      await coverage.locator('p').first().textContent(),
      'Urval: Messages in the example period.',
    );
    assert.deepEqual(await coverage.locator('li').allTextContents(), [
      'First example source',
      'Second example source',
    ]);
    const nav = page.locator('.report-nav');
    assert.equal(
      await nav.getByRole('link', { name: 'Original och evidens' }).isVisible(),
      true,
    );
    const originals = page.locator('#orders-evidence .original');
    assert.deepEqual(await originals.locator('summary').allTextContents(), [
      `${new Date(Date.parse('2026-01-02T10:00:00Z')).toLocaleString('sv-SE')} · Example planning chat · codex L7`,
      `${new Date(Date.parse('2026-01-01T10:00:00Z')).toLocaleString('sv-SE')} · Example other chat · claude`,
    ]);
    const card = page.locator('.order-card').filter({
      has: page.getByRole('heading', { name: 'Example order 1', exact: true }),
    });
    await card.locator('.mapping-cell a').click();
    const original = originals.first();
    assert.equal(await original.evaluate((element) => element.open), true);
    assert.match(await original.textContent(), /Please build example 1/);
    assert.match(
      await original.textContent(),
      /SHA-256 för den lästa filversionen: example-hash/,
    );
    await original.getByRole('button', { name: 'Öppna källchatten' }).click();
    assert.deepEqual(await page.evaluate(() => window.orderNativeOpens), [
      'codex://threads/example',
    ]);
    await original.getByRole('link', { name: 'Example order 1' }).click();
    assert.equal(
      await page.evaluate(() => location.hash),
      `#order-${'20000000-0000-4000-8000-000000000001'}`,
    );
    assert.match(await originals.nth(1).textContent(), /\[Visar ett utdrag\]/);
    await page.locator('#orders-register').selectOption('');
    assert.equal(await coverage.isHidden(), true);
    assert.equal(await page.locator('#orders-evidence').isHidden(), true);
    assert.equal(
      await nav
        .getByRole('link', { name: 'Täckning och begränsningar' })
        .isHidden(),
      true,
    );
  } finally {
    await fixture.close();
  }
});

test('the incomplete filter sends all shown incomplete orders to one searched coordinator chat', async () => {
  const fixture = await openFixture();
  try {
    const { page, state, commands } = await ordersPage(fixture);
    const panel = page.locator('#orders-coordinate-panel');
    assert.equal(await panel.isHidden(), true);
    await page.locator('#orders-filter').selectOption('incomplete');
    await panel
      .getByRole('button', {
        name: 'Skicka allt ofullständigt till en samordnare',
      })
      .click();
    const dialog = page.locator('#coordinator-dialog');
    await dialog.waitFor();
    const send = dialog.locator('#coordinator-send');
    assert.equal(await send.isDisabled(), true);
    await dialog.getByLabel('Sök chatt').fill('coordinat');
    assert.deepEqual(
      await dialog.locator('.coordinator-chats label span').allTextContents(),
      ['Example coordinator'],
    );
    await dialog.getByLabel('Sök chatt').press('Enter');
    assert.equal(
      commands.some((command) => command.kind === 'coordinate'),
      false,
    );
    await dialog.getByRole('radio').check();
    assert.equal(await send.textContent(), 'Skicka till Example coordinator');
    await send.click();
    await page.waitForFunction(() =>
      document
        .querySelector('#orders-coordinate-status')
        .textContent.includes('Samordning'),
    );
    const sent = commands.filter((command) => command.kind === 'coordinate');
    assert.equal(sent.length, 1);
    assert.equal(
      sent[0].coordinatorKey,
      'claude:30000000-0000-4000-8000-000000000003',
    );
    assert.deepEqual(sent[0].orderIds, [state.orders[0].id]);
    assert.match(
      sent[0].link,
      /\/#orders\?register=example-register&state=incomplete$/,
    );
    assert.match(
      await page.locator('#orders-coordinate-status').textContent(),
      /^Example coordinator: Samordning · /,
    );
    await page.locator('#orders-filter').selectOption('');
    assert.equal(await panel.isHidden(), true);
  } finally {
    await fixture.close();
  }
});

test('owner reminders follow the register, show unfinished work only and put the busiest owner first', async () => {
  const fixture = await openFixture();
  try {
    const second = 'codex:10000000-0000-4000-8000-000000000002';
    const archived = 'codex:10000000-0000-4000-8000-000000000009';
    const { page } = await ordersPage(fixture, (state) => {
      const template = state.orders[0];
      state.owners.push(
        {
          ...state.owners[0],
          key: second,
          title: 'Second owner',
          nativeId: second.slice(6),
          href: 'codex://threads/second',
        },
        {
          ...state.owners[0],
          key: archived,
          title: 'Archived owner',
          nativeId: archived.slice(6),
          archived: true,
        },
      );
      [5, 6, 7, 8, 9].forEach((n) =>
        state.orders.push({
          ...template,
          id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
          title: `Example order ${n}`,
          owners: [n === 9 ? archived : second],
          status: n === 8 ? 'delivered' : 'working',
        }),
      );
    });
    await page
      .locator('#orders-manage summary', { hasText: 'Påminn per ägare' })
      .click();
    const panels = page.locator('#orders-owners .order-reminder');
    assert.equal(await panels.count(), 2);
    assert.match(await panels.nth(0).textContent(), /^Second owner/);
    assert.match(
      await panels.nth(0).textContent(),
      /Påminn ägaren om 3 uppdrag/,
    );
    assert.match(await panels.nth(1).textContent(), /^Example owner/);
    assert.match(
      await panels.nth(1).textContent(),
      /Påminn ägaren om 2 uppdrag/,
    );
    assert.match(
      await page.locator('#orders-owners').textContent(),
      /1 ofärdiga uppdrag saknar en aktiv ägare/,
    );
    await page.locator('#orders-register').selectOption('');
    assert.equal(await panels.count(), 1);
    assert.match(
      await panels.first().textContent(),
      /Skicka påminnelse om uppdraget/,
    );
  } finally {
    await fixture.close();
  }
});

test('the register path copies in full and the arrow returns to the top', async () => {
  const fixture = await openFixture();
  try {
    const { page } = await ordersPage(fixture);
    const directory = (
      await page.locator('#register-directory').textContent()
    ).trim();
    await page.locator('#copy-register-path').click();
    await page.waitForFunction(() => window.copiedValues.length === 1);
    const [copied] = await page.evaluate(() => window.copiedValues);
    assert.equal(copied.startsWith(directory), true);
    assert.match(copied, /[\\/]orders\.sqlite$/);
    const arrow = page.locator('.report-nav #back-to-top');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    assert.equal(await arrow.isVisible(), true);
    await arrow.click();
    await page.waitForFunction(() => window.scrollY === 0);
  } finally {
    await fixture.close();
  }
});

test('an owner without an app link opens in the reading view over the orders', async () => {
  const fixture = await openFixture();
  const key = 'claude-cli:40000000-0000-4000-8000-000000000004';
  fixture.data.chats.push({
    ...fixture.data.chats[1],
    key,
    source: 'claude-cli',
    nativeId: key.slice(11),
    title: 'Example started owner',
  });
  fixture.data.conversations[key] = [
    { id: 'a', kind: 'assistant', text: 'Example owner answer', atMs: 1000 },
  ];
  try {
    const { page } = await ordersPage(fixture, (state) => {
      Object.assign(state.owners[0], {
        key,
        source: 'claude-cli',
        nativeId: key.slice(11),
        title: 'Example started owner',
        href: null,
      });
      for (const order of state.orders) order.owners = [key];
    });
    const first = page.locator('.order-card').first();
    const reader = page.getByRole('dialog', { name: 'Example started owner' });
    await openActions(first);
    await first
      .getByRole('button', { name: 'Öppna Example started owner', exact: true })
      .click();
    await reader.getByText('Example owner answer', { exact: true }).waitFor();
    await reader.getByRole('button', { name: 'Stäng', exact: true }).click();
    await first
      .locator('.owner')
      .getByRole('button', { name: 'Example started owner', exact: true })
      .click();
    await reader.waitFor();
    assert.deepEqual(await page.evaluate(() => window.orderNativeOpens), []);
  } finally {
    await fixture.close();
  }
});
