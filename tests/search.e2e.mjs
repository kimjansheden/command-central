import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture, familyButton } from './browserFixture.mjs';

test('name search stays narrow and name hits stay first when message search is enabled', async () => {
  const fixture = await openFixture();
  const targetKey = 'codex:50000000-0000-4000-8000-000000000009';
  fixture.data.chats.push({
    ...fixture.data.chats[0],
    key: targetKey,
    nativeId: targetKey.slice(6),
    title: 'Inspect why renderer pauses',
    touchedAtMs: 1,
  });
  fixture.data.conversations[fixture.data.chats[0].key] = [
    {
      id: 'unrelated-a',
      kind: 'assistant',
      text: 'Inspect the storage report',
      atMs: 1000,
    },
    {
      id: 'unrelated-b',
      kind: 'user',
      text: 'A separate question asks why',
      atMs: 2000,
    },
  ];
  try {
    const page = await fixture.browser.newPage();
    await page.clock.install();
    await page.goto(fixture.url);
    const search = page.getByRole('searchbox', { name: 'Sök', exact: true });
    const scope = page.getByRole('checkbox', {
      name: 'Sök även i meddelanden',
      exact: true,
    });
    await page.locator('[data-chat-key]').first().waitFor();
    assert.equal(await scope.isChecked(), false);
    await search.fill('inspect wh');
    await page.clock.runFor(1000);
    const rows = page.locator('[data-chat-key]');
    await page.locator(`[data-chat-key="${targetKey}"]`).waitFor();
    const refreshed = page.waitForResponse((response) =>
      response.url().endsWith('/api/snapshot'),
    );
    await page.locator('#refresh').click();
    await refreshed;
    assert.equal(await rows.count(), 1);
    assert.equal(
      fixture.commands.some((request) => request.action === 'search'),
      false,
    );
    await scope.check();
    await page.locator('.search-snippet').first().waitFor();
    assert.equal(await rows.count(), 2);
    assert.equal(await rows.first().getAttribute('data-chat-key'), targetKey);
    await scope.uncheck();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.first().getAttribute('data-chat-key'), targetKey);
    assert.equal(await page.locator('.search-snippet').count(), 0);
  } finally {
    await fixture.close();
  }
});

test('Ctrl+F focuses and selects live search from the composer and reader without losing drafts', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.locator('[data-chat-key]').first().waitFor();
    const search = page.getByRole('searchbox', { name: 'Sök', exact: true });
    await search.fill('Synthetic');
    await page.locator('#message').fill('Synthetic unsent message');
    await page.keyboard.press('Control+f');
    assert.deepEqual(
      await search.evaluate((input) => ({
        focused: document.activeElement === input,
        start: input.selectionStart,
        end: input.selectionEnd,
      })),
      { focused: true, start: 0, end: 'Synthetic'.length },
    );
    await page.keyboard.type('first');
    const read = page.getByRole('button', {
      name: 'Läs Synthetic first task',
      exact: true,
    });
    await read.waitFor();
    assert.equal(await search.inputValue(), 'first');
    assert.equal(
      await page.locator('#message').inputValue(),
      'Synthetic unsent message',
    );
    await read.click();
    const reader = page.locator('#reader');
    await reader.locator('#reader-reply').fill('Synthetic unsent reply');
    await page.keyboard.press('Control+f');
    await reader.waitFor({ state: 'hidden' });
    assert.equal(
      await search.evaluate((input) => document.activeElement === input),
      true,
    );
    await read.click();
    assert.equal(
      await reader.locator('#reader-reply').inputValue(),
      'Synthetic unsent reply',
    );
    assert.equal(
      fixture.commands.some((request) => request.action === 'send'),
      false,
    );
  } finally {
    await fixture.close();
  }
});

test('index progress polling keeps unchanged hit rows attached for clicking and dragging', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.locator('[data-chat-key]').first().waitFor();
    let calls = 0;
    let complete;
    const polled = new Promise((resolve) => {
      complete = resolve;
    });
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().action !== 'search')
        return route.continue();
      calls += 1;
      await route.fulfill({
        json: {
          matches: [
            {
              key: fixture.data.chats[0].key,
              snippet: 'Synthetic indexed body',
            },
          ],
          total: 2,
          indexed: calls,
          pending: calls < 3,
          failed: 0,
        },
      });
      if (calls === 3) complete();
    });
    await page
      .getByRole('searchbox', { name: 'Sök', exact: true })
      .fill('indexed');
    await page
      .getByRole('checkbox', { name: 'Sök även i meddelanden', exact: true })
      .check();
    const row = page
      .locator('[data-chat-key]')
      .filter({ hasText: 'Synthetic indexed body' });
    await row.waitFor();
    const original = await row.elementHandle();
    await polled;
    assert.equal(
      await original.evaluate((element) => element.isConnected),
      true,
    );
  } finally {
    await fixture.close();
  }
});

test('live transcript hits across providers can be dragged, opened, read and answered without Enter sending', async () => {
  const fixture = await openFixture();
  const key = 'gemini:50000000-0000-4000-8000-000000000003';
  fixture.data.chats.push({
    ...fixture.data.chats[0],
    key,
    nativeId: key.slice(7),
    source: 'gemini',
    title: 'Synthetic Gemini',
    href: null,
  });
  fixture.data.conversations[key] = [
    {
      id: 'gemini-message',
      kind: 'assistant',
      text: 'Distinctive searchable transcript',
      atMs: 1000,
    },
  ];
  fixture.data.sources.push({ source: 'gemini', ok: true, readAtMs: 1000 });
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1600, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await page
      .getByLabel('Gruppnamn', { exact: true })
      .fill('Synthetic destination');
    await page.getByLabel('Gruppnamn', { exact: true }).press('Enter');
    await familyButton(page, 'Synthetic destination').waitFor();
    const search = page.getByRole('searchbox', { name: 'Sök', exact: true });
    await page
      .getByRole('checkbox', { name: 'Sök även i meddelanden', exact: true })
      .check();
    await search.fill('Distinctive');
    const row = page.locator(`[data-chat-key="${key}"]`);
    await row.waitFor();
    assert.match(
      await row.locator('.search-snippet').textContent(),
      /Distinctive/,
    );
    assert.equal(
      fixture.commands.filter((command) => command.action === 'send').length,
      0,
    );
    await row.dragTo(familyButton(page, 'Synthetic destination'));
    await row
      .getByText('Familj: Synthetic destination', { exact: true })
      .waitFor();
    assert.deepEqual(fixture.data.groups[0].chatKeys, [key]);
    await row
      .getByRole('button', { name: 'Öppna Synthetic Gemini', exact: true })
      .click();
    const reader = page.getByRole('dialog', {
      name: 'Synthetic Gemini',
      exact: true,
    });
    await reader
      .getByText('Distinctive searchable transcript', { exact: true })
      .waitFor();
    await reader
      .getByLabel('Svar till chatten', { exact: true })
      .fill('Synthetic reviewed reply');
    await reader
      .getByLabel('Svar till chatten', { exact: true })
      .press('Enter');
    assert.equal(
      fixture.commands.filter((command) => command.action === 'send').length,
      0,
    );
    await reader
      .getByRole('button', { name: 'Skicka svar', exact: true })
      .click();
    await reader
      .getByText('Leveranskvitto: Inväntar kvitto', { exact: true })
      .waitFor();
    assert.deepEqual(
      fixture.commands.find((command) => command.action === 'send').chatKeys,
      [key],
    );
    await reader.getByRole('button', { name: 'Stäng', exact: true }).click();
    await search.fill('Synthetic message 0');
    await page.locator('[data-chat-key^="codex:"]').waitFor();
    assert.equal(await row.count(), 0);
    await search.fill('');
    await row.waitFor();
    assert.equal(await row.locator('.search-snippet').count(), 0);
  } finally {
    await fixture.close();
  }
});

test('late and failed search responses cannot overwrite the latest typed query or hide metadata hits', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.locator('[data-chat-key^="codex:"]').waitFor();
    let release;
    let started;
    const pending = new Promise((resolve) => {
      started = resolve;
    });
    await page.route('**/api/action', async (route) => {
      const request = route.request().postDataJSON();
      if (request.action !== 'search') return route.continue();
      if (request.query === 'slow') {
        started();
        await new Promise((resolve) => {
          release = resolve;
        });
        await route.fulfill({
          json: {
            matches: [
              { key: fixture.data.chats[0].key, snippet: 'Stale response' },
            ],
            pending: false,
            failed: 0,
            total: 2,
            indexed: 2,
          },
        });
      } else await route.fulfill({ status: 503, body: '{}' });
    });
    const search = page.getByRole('searchbox', { name: 'Sök', exact: true });
    await page
      .getByRole('checkbox', { name: 'Sök även i meddelanden', exact: true })
      .check();
    await search.fill('slow');
    await pending;
    await search.fill('second');
    release();
    await page
      .locator('#search-status')
      .getByText(/otillgänglig/)
      .waitFor();
    assert.equal(await page.locator('[data-chat-key^="codex:"]').count(), 0);
    assert.equal(await page.locator('[data-chat-key^="claude:"]').count(), 1);
  } finally {
    await fixture.close();
  }
});

test('the choice to search message content too is remembered in the dashboard settings', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    const scope = page.getByRole('checkbox', {
      name: 'Sök även i meddelanden',
      exact: true,
    });
    const saved = async () => {
      await page.waitForFunction(
        () =>
          !document.querySelector('#refresh').disabled &&
          document.querySelector('#connection').dataset.connected === 'true',
      );
    };
    await page.locator('[data-chat-key]').first().waitFor();
    assert.equal(await scope.isChecked(), false);
    await scope.check();
    await saved();
    assert.equal(fixture.data.dashboardLayout.searchMessages, true);
    await page.reload();
    await page.locator('[data-chat-key]').first().waitFor();
    assert.equal(await scope.isChecked(), true);
    await scope.uncheck();
    await saved();
    await page.reload();
    await page.locator('[data-chat-key]').first().waitFor();
    assert.equal(await scope.isChecked(), false);
    assert.equal(fixture.data.dashboardLayout.searchMessages, false);
  } finally {
    await fixture.close();
  }
});
