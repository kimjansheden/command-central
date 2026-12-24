import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

const CODEX = 'codex:50000000-0000-4000-8000-000000000001';
const CLAUDE = 'claude:local_synthetic-second';

/** Opens the dashboard and returns the controls of a chat's reading view by title. */
async function openPage(fixture) {
  const page = await fixture.browser.newPage({
    viewport: { width: 1500, height: 1000 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(fixture.url);
  const open = async (title) => {
    await page
      .getByRole('button', { name: `Läs ${title}`, exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: title, exact: true });
    await reader.waitFor();
    return {
      reader,
      model: reader.getByLabel('Modell för chatten', { exact: true }),
      effort: reader.getByLabel('Thinking effort för chatten', { exact: true }),
      daybreak: reader.getByLabel('Daybreak för chatten', { exact: true }),
      reply: reader.getByLabel('Svar till chatten', { exact: true }),
      send: reader.getByRole('button', { name: 'Skicka svar', exact: true }),
      says: (message) => reader.getByText(message, { exact: true }).waitFor(),
      close: () =>
        reader.getByRole('button', { name: 'Stäng', exact: true }).click(),
    };
  };
  return { page, errors, open };
}

/** Waits until the first option of a select reads `text`. */
const keeps = (select, text) =>
  select
    .locator('option:first-child')
    .filter({ hasText: text })
    .waitFor({ state: 'attached' });

const sends = (fixture) =>
  fixture.commands.filter((request) => request.action === 'send');

test('a reply switches the chat to a compatible model and level', async () => {
  const fixture = await openFixture();
  try {
    const { errors, open } = await openPage(fixture);
    const chat = await open('Synthetic first task');
    for (const label of ['Modell', 'Thinking effort'])
      assert.ok(
        await chat.reader.getByText(label, { exact: true }).isVisible(),
      );
    await keeps(chat.model, 'Behåll nuvarande (Synthetic model)');
    await keeps(chat.effort, 'Behåll nuvarande (low)');
    assert.deepEqual(await chat.model.locator('option').allTextContents(), [
      'Behåll nuvarande (Synthetic model)',
      'Synthetic model',
      'Synthetic automatic model',
      'Synthetic alternate model',
    ]);

    // A level the current model lacks blocks the reply until a model that has it is chosen.
    await chat.reply.fill('Synthetic reply with a switch');
    await chat.effort.selectOption('medium');
    await chat.says(
      'Synthetic model stöder inte medium. Välj en kompatibel modell eller en annan nivå.',
    );
    assert.equal(await chat.send.isDisabled(), true);
    // So does a model that lacks the level the chat keeps.
    await chat.effort.selectOption('');
    await chat.model.selectOption('synthetic-codex-alternate');
    await chat.says(
      'Synthetic alternate model stöder inte low. Välj en kompatibel modell eller en annan nivå.',
    );
    assert.equal(await chat.send.isDisabled(), true);
    await chat.effort.selectOption('medium');
    assert.equal(await chat.send.isEnabled(), true);

    fixture.data.chatSettings[CODEX] = {
      model: 'synthetic-codex-alternate',
      effort: 'medium',
    };
    await chat.send.click();
    await chat.says('Leveranskvitto: Inväntar kvitto');
    assert.equal(sends(fixture).length, 1);
    const [sent] = sends(fixture);
    assert.deepEqual(sent.chatKeys, [CODEX]);
    assert.equal(sent.model, 'synthetic-codex-alternate');
    assert.equal(sent.effort, 'medium');

    // The choice is used up, and the controls describe what the provider stores.
    await keeps(chat.model, 'Behåll nuvarande (Synthetic alternate model)');
    await keeps(chat.effort, 'Behåll nuvarande (medium)');
    assert.equal(await chat.model.inputValue(), '');
    assert.equal(await chat.effort.inputValue(), '');
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a reply turns Daybreak on or off, and a model without it says that it ends', async () => {
  const fixture = await openFixture();
  const stored = { model: 'synthetic-codex', effort: null };
  fixture.data.chatSettings[CODEX] = { ...stored, daybreak: true };
  try {
    const { errors, open } = await openPage(fixture);
    const chat = await open('Synthetic first task');
    await keeps(chat.daybreak, 'Behåll nuvarande (på)');
    assert.equal(
      await chat.reader.getByText('Daybreak', { exact: true }).isVisible(),
      true,
    );
    await chat.reply.fill('Synthetic reply');
    const ends =
      'Daybreak stängs av, eftersom Synthetic alternate model inte har det.';
    await chat.model.selectOption('synthetic-codex-alternate');
    await chat.says(ends);
    assert.equal(await chat.send.isEnabled(), true);
    await chat.daybreak.selectOption('På');
    await chat.says(
      'Synthetic alternate model har inte Daybreak. Välj en annan modell eller stäng av Daybreak.',
    );
    assert.equal(await chat.send.isDisabled(), true);

    await chat.model.selectOption('');
    await chat.daybreak.selectOption('Av');
    assert.equal(await chat.send.isEnabled(), true);
    fixture.data.chatSettings[CODEX] = { ...stored, daybreak: false };
    fixture.data.sendOutcome = {
      status: 'accepted',
      note: 'Synthetic note about Daybreak.',
    };
    await chat.send.click();
    await chat.says(
      'Leveranskvitto: Inväntar kvitto. Synthetic note about Daybreak.',
    );
    const [sent] = sends(fixture);
    assert.equal(sent.daybreak, false);
    assert.equal('model' in sent, false);
    await keeps(chat.daybreak, 'Behåll nuvarande (av)');
    assert.equal(await chat.daybreak.inputValue(), '');
    await chat.close();

    // A chat in which no choice is followed shows none.
    fixture.data.chatSettings[CODEX] = stored;
    const again = await open('Synthetic first task');
    await keeps(again.model, 'Behåll nuvarande (Synthetic model)');
    await again.daybreak.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a blocked switch says why and keeps the reply and the choice', async () => {
  const fixture = await openFixture();
  try {
    fixture.data.chatSettings[CLAUDE] = {
      model: 'synthetic-app-name',
      effort: null,
    };
    fixture.data.sendOutcome = {
      status: 'blocked',
      reason: 'Synthetic operator chat is closed.',
    };
    const { errors, open } = await openPage(fixture);
    const chat = await open('Synthetic second task');
    // A stored model outside the catalog is named as stored and does not refuse a level.
    await keeps(chat.model, 'Behåll nuvarande (synthetic-app-name)');
    await keeps(chat.effort, 'Behåll nuvarande');
    await chat.reply.fill('Synthetic reply');
    await chat.effort.selectOption('high');
    await chat.send.click();
    await chat.says(
      'Leveranskvitto: Inget skickades. Synthetic operator chat is closed.',
    );
    assert.equal(sends(fixture)[0].effort, 'high');
    assert.equal(await chat.reply.inputValue(), 'Synthetic reply');
    assert.equal(await chat.effort.inputValue(), 'high');
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a choice belongs to one chat, and other sources show none', async () => {
  const fixture = await openFixture();
  try {
    fixture.data.chats.push({
      key: 'gemini:50000000-0000-4000-8000-000000000003',
      source: 'gemini',
      nativeId: '50000000-0000-4000-8000-000000000003',
      title: 'Synthetic third task',
      project: 'Example project',
      status: 'idle',
      touchedAtMs: 3000,
      href: null,
    });
    const { errors, open } = await openPage(fixture);
    const codex = await open('Synthetic first task');
    await keeps(codex.model, 'Behåll nuvarande (Synthetic model)');
    // An incompatible choice left in one chat does not block another chat's reply.
    await codex.effort.selectOption('medium');
    await codex.close();

    const gemini = await open('Synthetic third task');
    await gemini.reply.fill('Synthetic reply');
    assert.equal(await gemini.model.isVisible(), false);
    assert.equal(await gemini.effort.isVisible(), false);
    assert.equal(await gemini.send.isEnabled(), true);
    await gemini.close();

    const claude = await open('Synthetic second task');
    await keeps(claude.effort, 'Behåll nuvarande (low)');
    assert.equal(await claude.effort.inputValue(), '');
    await claude.reply.fill('Synthetic reply without a choice');
    await claude.send.click();
    await claude.says('Leveranskvitto: Inväntar kvitto');
    const [sent] = sends(fixture);
    assert.deepEqual(sent.chatKeys, [CLAUDE]);
    assert.equal('model' in sent, false);
    assert.equal('effort' in sent, false);
    assert.deepEqual(
      [
        ...new Set(
          fixture.commands
            .filter((request) => request.action === 'chat-settings')
            .map((request) => request.chatKey),
        ),
      ],
      [CODEX, CLAUDE],
    );
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('the choice for an unsent reply waits with it while another chat is read', async () => {
  const fixture = await openFixture();
  fixture.data.chatSettings[CODEX] = {
    model: 'synthetic-codex',
    effort: 'low',
    daybreak: false,
  };
  try {
    const { errors, open } = await openPage(fixture);
    const first = await open('Synthetic first task');
    await keeps(first.daybreak, 'Behåll nuvarande (av)');
    await first.reply.fill('Synthetic reply that waits');
    await first.model.selectOption('synthetic-codex');
    await first.effort.selectOption('high');
    await first.daybreak.selectOption('På');
    await first.close();
    const second = await open('Synthetic second task');
    await keeps(second.effort, 'Behåll nuvarande (low)');
    assert.equal(await second.model.inputValue(), '');
    assert.equal(await second.effort.inputValue(), '');
    await second.close();

    const again = await open('Synthetic first task');
    await keeps(again.daybreak, 'Behåll nuvarande (av)');
    assert.equal(await again.model.inputValue(), 'synthetic-codex');
    assert.equal(await again.effort.inputValue(), 'high');
    assert.equal(
      await again.daybreak.locator('option:checked').textContent(),
      'På',
    );
    await again.send.click();
    await again.says('Leveranskvitto: Inväntar kvitto');
    const [sent] = sends(fixture);
    assert.equal(sent.message, 'Synthetic reply that waits');
    assert.equal(sent.model, 'synthetic-codex');
    assert.equal(sent.effort, 'high');
    assert.equal(sent.daybreak, true);
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a reply waits until its controls show the choice made for it, and goes without one that they cannot show', async () => {
  const fixture = await openFixture();
  try {
    const { page, errors, open } = await openPage(fixture);
    const first = await open('Synthetic first task');
    await keeps(first.effort, 'Behåll nuvarande (low)');
    await first.reply.fill('Synthetic reply that waits');
    await first.effort.selectOption('high');
    await first.close();
    await (await open('Synthetic second task')).close();

    // First the chat's stored values cannot be read, then they are late.
    let answer = (route) => route.abort();
    await page.route('**/api/action', (route) =>
      route.request().postDataJSON().action === 'chat-settings'
        ? answer(route)
        : route.fallback(),
    );
    const again = await open('Synthetic first task');
    await again.says(
      'Modellerna kunde inte hämtas. Chatten behåller sin modell och nivå.',
    );
    assert.equal(await again.send.isDisabled(), false);
    await again.close();

    const { promise: held, resolve: release } = Promise.withResolvers();
    answer = async (route) => {
      await held;
      await route.fallback();
    };
    await (await open('Synthetic second task')).close();
    await open('Synthetic first task');
    await again.says('Hämtar modeller…');
    assert.equal(await again.send.isDisabled(), true);
    release();
    await page.waitForFunction(
      () => document.querySelector('#reader-effort').value === 'high',
    );
    await again.send.click();
    await again.says('Leveranskvitto: Inväntar kvitto');
    assert.equal(sends(fixture)[0].effort, 'high');
    assert.equal(await again.effort.inputValue(), '');
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a reply is sent as usual when the catalog cannot be read', async () => {
  const fixture = await openFixture();
  try {
    Object.defineProperty(fixture.data, 'catalogError', {
      value: 'Synthetic catalog failure',
    });
    const { errors, open } = await openPage(fixture);
    const chat = await open('Synthetic first task');
    await chat.says(
      'Modellerna kunde inte hämtas. Chatten behåller sin modell och nivå.',
    );
    assert.equal(await chat.model.isDisabled(), true);
    assert.equal(await chat.effort.isDisabled(), true);
    await chat.reply.fill('Synthetic reply');
    await chat.send.click();
    await chat.says('Leveranskvitto: Inväntar kvitto');
    const [sent] = sends(fixture);
    assert.equal('model' in sent, false);
    assert.equal('effort' in sent, false);
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a stored full model id is named by its catalog entry and checked against its levels', async () => {
  const fixture = await openFixture();
  fixture.data.chatSettings[CLAUDE] = {
    model: 'synthetic-claude-alternate-1',
    effort: 'high',
  };
  try {
    const { errors, open } = await openPage(fixture);
    const chat = await open('Synthetic second task');
    await keeps(chat.model, 'Behåll nuvarande (Synthetic alternate model)');
    await chat.reply.fill('Synthetic reply');
    await chat.effort.selectOption('low');
    await chat.says(
      'Synthetic alternate model stöder inte low. Välj en kompatibel modell eller en annan nivå.',
    );
    assert.equal(await chat.send.isDisabled(), true);
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a choice made while the previous reply is on its way is kept for the next one', async () => {
  const fixture = await openFixture();
  try {
    const { page, open } = await openPage(fixture);
    const chat = await open('Synthetic first task');
    await keeps(chat.effort, 'Behåll nuvarande (low)');
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().action === 'send') await held;
      await route.continue();
    });
    await chat.reply.fill('Synthetic first reply');
    await chat.effort.selectOption('high');
    await chat.send.click();
    await chat.reply.fill('Synthetic next reply');
    await chat.effort.selectOption('low');
    release();
    await chat.says('Leveranskvitto: Inväntar kvitto');
    assert.equal(await chat.reply.inputValue(), 'Synthetic next reply');
    assert.equal(await chat.effort.inputValue(), 'low');
    assert.deepEqual(
      sends(fixture).map(({ message, effort }) => [message, effort]),
      [['Synthetic first reply', 'high']],
    );
  } finally {
    await fixture.close();
  }
});
