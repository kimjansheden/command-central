import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openFixture } from './browserFixture.mjs';

test('local thread totals and individual workers in the reader', async () => {
  const fixture = await openFixture();
  const previous = process.env.CODEX_USAGE_OUTPUT;
  try {
    process.env.CODEX_USAGE_OUTPUT = fixture.dataDirectory;
    const id = '50000000-0000-4000-8000-000000000001';
    const now = Math.floor(Date.now() / 1000);
    const report = {
      version: 1,
      provider: 'codex',
      asOf: now,
      window: { used: 20, observed: now, reset: now + 3600 },
      threads: [
        { id, parent: null, tokens: 100, credits: 10, usd: 1, weight: 1 },
        {
          id: 'worker',
          parent: id,
          tokens: 200,
          credits: 20,
          usd: 2,
          weight: 2,
        },
        {
          id: 'outside',
          parent: null,
          tokens: 300,
          credits: 30,
          usd: 3,
          weight: 3,
        },
      ],
    };
    await writeFile(
      join(fixture.dataDirectory, 'thread-usage.json'),
      JSON.stringify(report),
    );
    const page = await fixture.browser.newPage({
      viewport: { width: 1440, height: 950 },
    });
    page.setDefaultTimeout(15000);
    await page.goto(fixture.url);
    const row = page.locator('tr[data-chat-key="codex:' + id + '"]');
    assert.match(
      await row.locator('.thread-usage').innerText(),
      /30\s+cr.*3\s+USD API.*10\s+%/,
    );
    await row.locator('[data-action="read"]').first().click();
    await page.locator('#reader-usage summary').click();
    const parts = page.locator('#reader-usage .usage-part');
    assert.equal(await parts.count(), 2);
    assert.match(await parts.nth(1).innerText(), /worker/);
    await page.setViewportSize({ width: 375, height: 812 });
    const fit = await page
      .locator('#reader-usage')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.getBoundingClientRect().right <= innerWidth,
      );
    assert.equal(fit, true);
    assert.ok(
      await page
        .locator('#reader-messages')
        .evaluate((el) => el.clientHeight > 50),
    );
  } finally {
    if (previous === undefined) delete process.env.CODEX_USAGE_OUTPUT;
    else process.env.CODEX_USAGE_OUTPUT = previous;
    await fixture.close();
  }
});
