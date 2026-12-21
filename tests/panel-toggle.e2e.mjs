import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

/** True while the element takes part in the layout. */
const shown = (page, selector) =>
  page.locator(selector).evaluate((element) => element.offsetWidth > 0);

test('buttons and shortcuts fold the family and tag panels and remember the choice', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(fixture.url);
    await page.waitForSelector('#toggle-families');
    assert.equal(await shown(page, '.sidebar'), true);
    assert.equal(await shown(page, '.composer'), true);

    await page.keyboard.press('Control+b');
    assert.equal(await shown(page, '.sidebar'), false);
    assert.equal(await shown(page, '.composer'), true);
    assert.equal(
      await page.locator('#toggle-families').getAttribute('aria-pressed'),
      'false',
    );

    await page.locator('#toggle-composer').click();
    assert.equal(await shown(page, '.composer'), false);
    assert.ok(
      (await page.locator('.conversations').boundingBox()).width > 1400,
      'the conversation list takes the whole row',
    );

    await page.reload();
    await page.waitForSelector('#toggle-families');
    assert.equal(await shown(page, '.sidebar'), false);
    assert.equal(await shown(page, '.composer'), false);

    assert.equal(await shown(page, '.panel-edge-families'), true);
    await page.locator('.panel-edge-families').click();
    assert.equal(await shown(page, '.sidebar'), true);
    assert.equal(await shown(page, '.panel-edge-families'), false);
    await page.locator('.panel-fold[data-fold="families"]').click();
    assert.equal(await shown(page, '.sidebar'), false);
    await page.keyboard.press('Control+Shift+B');
    await page.keyboard.press('Control+b');
    assert.equal(await shown(page, '.sidebar'), true);
    assert.equal(await shown(page, '.composer'), true);
  } finally {
    await fixture.close();
  }
});
