import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

test('copy buttons use the Claude bridge id and Codex deep link without opening or sending', async () => {
  const fixture = await openFixture();
  const codex = fixture.data.chats[0];
  codex.href = `codex://threads/${codex.nativeId}`;
  const claude = fixture.data.chats[1];
  claude.cliSessionId = '60000000-0000-4000-8000-000000000002';
  try {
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
    });
    await page.goto(fixture.url);
    for (const chat of [codex, claude]) {
      const copy = page.locator(`[data-chat-key="${chat.key}"] .copy-chat`);
      await copy.click();
      await page.waitForFunction(
        (key) =>
          document.querySelector(`[data-chat-key="${key}"] .copy-chat`)
            .textContent === 'Kopierat',
        chat.key,
      );
    }
    assert.deepEqual(await page.evaluate(() => window.copiedValues), [
      codex.href,
      claude.cliSessionId,
    ]);
    assert.notEqual(claude.cliSessionId, claude.nativeId);
    assert.equal(await page.locator('#metric-selected').textContent(), '0');
    claude.cliSessionId = null;
    await page.locator('#refresh').click();
    const missing = page.locator(`[data-chat-key="${claude.key}"] .copy-chat`);
    await page.waitForFunction(
      (key) =>
        document.querySelector(`[data-chat-key="${key}"] .copy-chat`).disabled,
      claude.key,
    );
    assert.match(
      await missing.getAttribute('title'),
      /Bryggans sessions-id saknas/,
    );
    assert.ok(
      fixture.commands.every(
        (request) => !['open', 'send'].includes(request.action),
      ),
    );
  } finally {
    await fixture.close();
  }
});

test('clipboard failure is visible on the row and the copy action can be retried', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async () => {
            throw new Error('Invented clipboard denial');
          },
        },
      });
    });
    await page.goto(fixture.url);
    const copy = page.locator(
      `[data-chat-key="${fixture.data.chats[0].key}"] .copy-chat`,
    );
    await copy.click();
    await page.waitForFunction(
      (key) =>
        document.querySelector(`[data-chat-key="${key}"] .copy-chat`)
          .textContent === 'Kunde inte kopiera',
      fixture.data.chats[0].key,
    );
    assert.equal(await copy.isEnabled(), true);
    assert.ok(
      fixture.commands.every(
        (request) => !['open', 'send'].includes(request.action),
      ),
    );
  } finally {
    await fixture.close();
  }
});
