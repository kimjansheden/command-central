import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

/** Observes a complete action/read cycle rather than assuming a render follows the click immediately. */
async function ready(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('#connection').dataset.connected === 'true' &&
      !document.querySelector('#new-chat').disabled,
  );
}

test('shared tag catalog, per-chat column, bulk assignment and boolean filters survive reload', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1700, height: 1100 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await ready(page);
    await page
      .getByRole('columnheader', { name: 'Taggar', exact: true })
      .waitFor();
    for (const name of ['Video', 'Test']) {
      await page.getByLabel('Ny tagg', { exact: true }).fill(name);
      await page.getByLabel('Ny tagg', { exact: true }).press('Enter');
      await page
        .locator(`#tag-list input[data-tag="${name.toLowerCase()}"]`)
        .waitFor();
      await ready(page);
    }
    await page
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Tagga markerade chattar', exact: true })
      .click();
    await ready(page);
    assert.equal(await page.locator('#chats .tag-chip').count(), 4);
    const inline = page.getByLabel('Tagga Synthetic first task', {
      exact: true,
    });
    await inline.fill('Paus');
    await inline.press('Enter');
    await ready(page);
    await page.locator('#tag-list input[data-tag="paus"]').waitFor();
    assert.equal(await page.locator('#known-tags option').count(), 3);
    assert.equal(await inline.inputValue(), '');
    const filter = page.getByLabel('Filtrera på taggar', { exact: true });
    await filter.fill('Video AND Test NOT Paus');
    assert.equal(await page.locator('#chats tr').count(), 1);
    assert.ok(
      (await page.locator('#chats').textContent()).includes(
        'Synthetic second task',
      ),
    );
    await filter.fill('Paus OR (Test AND NOT Video)');
    assert.equal(await page.locator('#chats tr').count(), 1);
    assert.ok(
      (await page.locator('#chats').textContent()).includes(
        'Synthetic first task',
      ),
    );
    await filter.fill('"Video" AND NOT Paus');
    await filter.fill('Video AND');
    assert.equal(await filter.getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#tag-filter-error').isVisible(), true);
    assert.ok(
      (await page.locator('#chats').textContent()).includes(
        'Synthetic second task',
      ),
    );
    await page.reload();
    await ready(page);
    assert.equal(await page.locator('#chats .tag-chip').count(), 5);
    await page
      .getByRole('button', {
        name: 'Ta bort taggen Paus från Synthetic first task',
        exact: true,
      })
      .click();
    await ready(page);
    assert.equal(await page.locator('#chats .tag-chip').count(), 4);
    assert.equal(
      await page.locator('#tag-list input[type="checkbox"]').count(),
      3,
    );
    assert.deepEqual(errors, []);
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('one catalog color updates every matching chip and persists for another client', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1700, height: 1100 },
    });
    await page.goto(fixture.url);
    await ready(page);
    await page.getByLabel('Ny tagg', { exact: true }).fill('Bug');
    await page.getByLabel('Ny tagg', { exact: true }).press('Enter');
    await ready(page);
    await page
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Tagga markerade chattar', exact: true })
      .click();
    await ready(page);
    await page.getByLabel('Färg för Bug', { exact: true }).fill('#e53935');
    await ready(page);
    const backgrounds = await page
      .locator('#chats .tag-chip')
      .evaluateAll((chips) =>
        chips.map((chip) => getComputedStyle(chip).backgroundColor),
      );
    assert.deepEqual(backgrounds, ['rgb(229, 57, 53)', 'rgb(229, 57, 53)']);
    const second = await fixture.browser.newPage();
    await second.goto(fixture.url);
    await ready(second);
    assert.equal(
      await second.getByLabel('Färg för Bug', { exact: true }).inputValue(),
      '#e53935',
    );
    assert.equal(
      await second
        .locator('#chats .tag-chip')
        .first()
        .evaluate((chip) => getComputedStyle(chip).backgroundColor),
      'rgb(229, 57, 53)',
    );
    const picker = page.getByLabel('Färg för Bug', { exact: true });
    await picker.evaluate((input) => {
      input.focus();
      input.dataset.retained = 'native-picker';
      document.querySelector('#chats tr').dataset.beforeRefresh = 'yes';
    });
    await page.evaluate(() => document.querySelector('#refresh').click());
    await page.waitForFunction(
      () =>
        !document
          .querySelector('#chats tr')
          ?.hasAttribute('data-before-refresh'),
    );
    assert.equal(await picker.getAttribute('data-retained'), 'native-picker');
    assert.ok(fixture.commands.every((command) => command.action !== 'send'));
  } finally {
    await fixture.close();
  }
});
