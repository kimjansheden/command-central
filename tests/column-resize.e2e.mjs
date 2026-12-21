import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

const width = (page, index) =>
  page
    .locator('thead th')
    .nth(index)
    .evaluate((header) => Math.round(header.getBoundingClientRect().width));

test('column edges resize by drag and keys, persist, and reset on double-click', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.setViewportSize({ width: 1700, height: 900 });
    await page.goto(fixture.url);
    await page.waitForSelector('.col-resize');
    assert.equal(await page.locator('.col-resize').count(), 5);
    const handle = page.locator('thead th').nth(2).locator('.col-resize');
    const before = await width(page, 2);

    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
    assert.ok(
      (await width(page, 2)) >= before + 70,
      'dragging widens the column',
    );

    await handle.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    const narrowed = await width(page, 2);

    await page.reload();
    await page.waitForSelector('.col-resize');
    assert.equal(await width(page, 2), narrowed, 'the width survives a reload');

    await page.locator('thead th').nth(2).locator('.col-resize').dblclick();
    assert.equal(
      await width(page, 2),
      before,
      'double-click restores the default',
    );

    const tiny = page.locator('thead th').nth(4).locator('.col-resize');
    await tiny.focus();
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowLeft');
    assert.ok(
      (await width(page, 4)) >= 70,
      'a column never shrinks below its minimum',
    );
  } finally {
    await fixture.close();
  }
});
