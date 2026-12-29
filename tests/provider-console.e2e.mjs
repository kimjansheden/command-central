import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';
test('agent tools change provider and keep new sessions distinct', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.locator('#provider-console').click({ timeout: 5000 });
    const panel = page.locator('#provider-tools');
    await panel.locator('[data-provider]').selectOption('grok-bot');
    await panel.getByText('Koppla rutin').waitFor({ timeout: 5000 });
    assert.equal(await panel.locator('[data-folder]').isVisible(), false);
    await panel.locator('[data-provider]').selectOption('muse');
    await panel.getByText('Öppna Muse på webben').waitFor({ timeout: 5000 });
    assert.equal(await panel.locator('[data-provider] option').count(), 5);
    await panel.locator('[data-session]').fill('session_123');
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().operation !== 'history')
        return route.continue();
      await route.fulfill({
        json: {
          entries: ['first ', 'second'].map((text) => ({
            role: 'assistant',
            session: 'session_123',
            source: 'muse/bridge/session_123.jsonl',
            text,
          })),
        },
      });
    });
    await panel.locator('[data-read]').click();
    assert.equal(
      await panel.locator('[data-log] pre').textContent({ timeout: 3000 }),
      'first second',
    );
    await panel.locator('[data-new]').click();
    assert.equal(await panel.locator('[data-session]').inputValue(), '');
    await panel.locator('[data-close]').click();
    assert.equal(await panel.isVisible(), false);
  } finally {
    await fixture.close();
  }
});

test('New chat submits each configured bridge client from a narrow viewport', async () => {
  const fixture = await openFixture();
  try {
    const providers = ['grok', 'kimi', 'muse', 'antigravity', 'grok-bot'];
    fixture.data.providerStarts = providers;
    const page = await fixture.browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(6500);
    await page.goto(fixture.url);
    for (const provider of providers) {
      await page.locator('#new-chat').click();
      assert.deepEqual(
        await page
          .locator('#new-provider option:enabled')
          .evaluateAll((options) =>
            options
              .map((o) => o.value)
              .filter(
                (id) =>
                  !['claude', 'codex', 'gemini', 'claude-cli'].includes(id),
              ),
          ),
        providers,
      );
      await page.locator('#new-provider').selectOption(provider);
      await page.locator('#new-folder').fill('C:/projects/example');
      await page.locator('#new-prompt').fill('example');
      const sent = page.waitForRequest(
        (r) =>
          r.url().endsWith('/api/action') &&
          r.postDataJSON().action === 'create-chat',
      );
      await page.locator('#submit-create').click();
      const body = (await sent).postDataJSON();
      assert.equal(body.provider, provider);
      assert.equal(body.model, undefined);
      assert.equal(body.daybreak, undefined);
    }
  } finally {
    await fixture.close();
  }
});
