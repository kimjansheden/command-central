import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

test('overview buttons reset narrowing filters and show the globally counted status with mouse or keyboard', async () => {
  const fixture = await openFixture();
  fixture.data.chats[0].status = 'working';
  fixture.data.chats.push({
    ...fixture.data.chats[1],
    key: 'codex:90000000-0000-4000-8000-000000000001',
    nativeId: '90000000-0000-4000-8000-000000000001',
    source: 'codex',
    title: 'Invented archived waiting task',
    archived: true,
  });
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1600, height: 1100 },
    });
    await page.goto(fixture.url);
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    await page.locator('#group-name').fill('Invented narrow family');
    await page.locator('#create-group').click();
    await page.waitForFunction(
      () => !document.querySelector('#new-chat').disabled,
    );
    await page.locator('#project').selectOption('Example project');
    await page.locator('#source').selectOption('codex');
    await page.locator('#search').fill('no matching conversation');
    await page.locator('#tag-query').fill('MissingTag');
    const waiting = page.getByRole('button', {
      name: 'Visa alla chattar som väntar på dig',
      exact: true,
    });
    await waiting.click();
    assert.equal(
      await page.locator('#list-heading').textContent(),
      'Alla konversationer',
    );
    for (const field of ['#project', '#source', '#search', '#tag-query'])
      assert.equal(await page.locator(field).inputValue(), '');
    assert.equal(await page.locator('#archive-filter').count(), 0);
    assert.equal(
      await page.locator('#status-summary').textContent(),
      'Status (1 av 7)',
    );
    assert.equal(await page.locator('#chats tr').count(), 1);
    assert.equal(await page.locator('#metric-waiting').textContent(), '1');
    assert.doesNotMatch(
      await page.locator('#chats').textContent(),
      /Invented archived waiting task/,
    );
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector('#connection').dataset.connected === 'true',
    );
    assert.equal(
      await page.locator('#status-summary').textContent(),
      'Status (1 av 7)',
    );
    const working = page.getByRole('button', {
      name: 'Visa alla chattar som arbetar',
      exact: true,
    });
    await working.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#chats tr').count(), 1);
    assert.match(
      await page.locator('#chats').textContent(),
      /Synthetic first task/,
    );
    const all = page.getByRole('button', {
      name: 'Visa alla konversationer',
      exact: true,
    });
    await all.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#chats tr').count(), 2);
    assert.equal(
      await page.locator('#status-summary').textContent(),
      'Alla statusar',
    );
    assert.ok(
      fixture.commands.every(
        (request) =>
          !['send', 'rename-chats', 'manage-chats'].includes(request.action),
      ),
    );
  } finally {
    await fixture.close();
  }
});

test('a chat stopped by the usage limit shows Gränsstopp with its reset time and filters as its own status', async () => {
  const fixture = await openFixture();
  try {
    const limited = fixture.data.chats[1];
    limited.status = 'limited';
    limited.limitResetsAtMs = Date.now() + 2 * 60 * 60_000;
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    const row = page.locator('tr').filter({ hasText: 'Synthetic second task' });
    await row.locator('.badge.limited', { hasText: 'Gränsstopp' }).waitFor();
    assert.match(
      (await row.locator('.limit-note').textContent()) ?? '',
      /^Återställs /,
    );

    // A limit that has reset still leaves the chat stopped until it is retried.
    limited.limitResetsAtMs = Date.now() - 60_000;
    await page.reload();
    await row
      .locator('.limit-note', { hasText: 'Gränsen återställd, försök igen' })
      .waitFor();

    const filter = page.locator('#status-filter');
    await filter.locator('summary').click();
    await filter
      .getByRole('checkbox', { name: 'Gränsstopp', exact: true })
      .uncheck();
    await row.waitFor({ state: 'detached' });
    assert.equal(
      await page
        .getByRole('checkbox', { name: 'Markera Synthetic first task' })
        .count(),
      1,
    );
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('the status filter shows chats by status and keeps its choice across reloads', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    const first = page.getByRole('checkbox', {
      name: 'Markera Synthetic first task',
      exact: true,
    });
    const second = page.getByRole('checkbox', {
      name: 'Markera Synthetic second task',
      exact: true,
    });
    await first.waitFor();
    const filter = page.locator('#status-filter');
    const summary = filter.locator('summary');
    const status = (name) =>
      filter.getByRole('checkbox', { name, exact: true });
    const count = page.locator('#result-count');
    const openList = async () => {
      if (!(await filter.evaluate((details) => details.open)))
        await summary.click();
    };
    assert.equal((await summary.textContent())?.trim(), 'Alla statusar');

    // The keyboard opens the list and Escape closes it again.
    await summary.focus();
    await page.keyboard.press('Enter');
    await status('Inaktiv').waitFor();
    for (const name of [
      'Arbetar',
      'Väntar på dig',
      'Gränsstopp',
      'Oläst',
      'Inaktiv',
      'Äldre',
      'Okänd',
    ])
      assert.equal(await status(name).isChecked(), true);
    await page.keyboard.press('Escape');
    await status('Inaktiv').waitFor({ state: 'hidden' });

    // One status off hides only its chats.
    await openList();
    await status('Inaktiv').uncheck();
    await first.waitFor({ state: 'detached' });
    assert.equal(await second.count(), 1);
    assert.equal((await summary.textContent())?.trim(), 'Status (6 av 7)');
    assert.equal(await count.textContent(), '1 i detta urval');

    // It combines with the source filter.
    await status('Inaktiv').check();
    await page.getByLabel('Källa', { exact: true }).selectOption('codex');
    await first.waitFor();
    assert.equal(await second.count(), 0);
    await openList();
    await status('Inaktiv').uncheck();
    await first.waitFor({ state: 'detached' });
    assert.equal(
      await page.locator('#empty').textContent(),
      'Inga konversationer matchar ditt urval.',
    );
    await status('Inaktiv').check();
    await page.getByLabel('Källa', { exact: true }).selectOption('');

    // Avmarkera alla empties the list and says why.
    await filter
      .getByRole('button', { name: 'Avmarkera alla', exact: true })
      .click();
    await first.waitFor({ state: 'detached' });
    assert.equal(await second.count(), 0);
    assert.equal((await summary.textContent())?.trim(), 'Status (0 av 7)');
    assert.equal(
      await page.locator('#empty').textContent(),
      'Alla statusar är avmarkerade. Markera minst en status under Status för att visa chattar.',
    );
    assert.equal(await count.textContent(), '0 i detta urval');

    // The choice survives a reload in this browser.
    await page.reload();
    await page
      .locator('#empty')
      .getByText(/Alla statusar är avmarkerade/)
      .waitFor();
    assert.equal((await summary.textContent())?.trim(), 'Status (0 av 7)');
    await openList();
    assert.equal(await status('Väntar på dig').isChecked(), false);

    // Markera alla brings every chat back.
    await filter
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await first.waitFor();
    await second.waitFor();
    assert.equal((await summary.textContent())?.trim(), 'Alla statusar');
    assert.equal(await count.textContent(), '2 i detta urval');
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});
