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
    await panel.locator('[data-provider]').selectOption('muse');
    await panel.getByText('Öppna Muse på webben').waitFor({ timeout: 5000 });
    assert.equal(await panel.locator('[data-provider] option').count(), 4);
    await panel.locator('[data-session]').fill('session_123');
    await panel.locator('[data-new]').click();
    assert.equal(await panel.locator('[data-session]').inputValue(), '');
    await panel.locator('[data-close]').click();
    assert.equal(await panel.isVisible(), false);
  } finally {
    await fixture.close();
  }
});
