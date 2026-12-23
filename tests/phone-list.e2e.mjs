import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture, familyButton } from './browserFixture.mjs';

/** Opens the page the way the phone's entrance serves it: a narrow screen and a health answer that says so. */
async function openAsPhone(fixture) {
  const page = await fixture.browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(10000);
  await page.route('**/api/health', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), remote: true },
    });
  });
  await page.goto(fixture.url);
  await ready(page);
  return page;
}

async function ready(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('#connection').dataset.connected === 'true' &&
      !document.querySelector('#refresh').disabled,
  );
}

async function createFamily(page, name) {
  await page.locator('#group-name').fill(name);
  await page.locator('#create-group').click();
  await familyButton(page, name).waitFor();
  await ready(page);
  await familyButton(page, 'Alla konversationer').click();
}

test('a chat on a phone shows status, activity and Läs under its whole title, which opens it', async () => {
  const fixture = await openFixture();
  try {
    const title = `Synthetic heading that wraps ${'unbroken'.repeat(8)}`;
    fixture.data.chats[0].title = title;
    const page = await openAsPhone(fixture);
    const row = page.locator('#chats tr').filter({ hasText: title });
    const seen = await row.evaluate((element) => {
      const list = element.closest('.table-scroll');
      const box = (selector) =>
        element.querySelector(selector).getBoundingClientRect().toJSON();
      return {
        sideways: list.scrollWidth - list.clientWidth,
        heading: box('.chat-title'),
        clipped:
          element.querySelector('.chat-title').scrollWidth >
          element.querySelector('.chat-title').clientWidth,
        badge: box('.badge'),
        activity: box('.activity'),
        read: box('.read'),
        family: box('.chat-family'),
        history: box('.family-history').width,
      };
    });
    assert.equal(seen.sideways, 0);
    assert.equal(seen.clipped, false);
    for (const part of [seen.badge, seen.activity, seen.read]) {
      assert.ok(part.width > 0 && part.left >= 0 && part.right <= 390);
      assert.ok(part.top >= seen.heading.bottom, 'under the title');
      assert.ok(part.bottom <= seen.family.top, 'above the family');
    }
    assert.equal(seen.history, 0);

    await row.locator('.chat-title').click();
    await page.locator('#reader[open]').waitFor();
    assert.equal(await page.locator('#reader-title').textContent(), title);
    await page.locator('#reader-close').click();

    // On a wide screen the title is only a title, for dragging and selecting.
    await page.setViewportSize({ width: 1400, height: 900 });
    await row.locator('.chat-title').click();
    assert.equal(await page.locator('#reader[open]').count(), 0);
  } finally {
    await fixture.close();
  }
});

test('a phone keeps wrapping and message search for itself', async () => {
  const fixture = await openFixture();
  try {
    const page = await openAsPhone(fixture);
    await page.locator('#wrap-titles').check();
    await page.locator('#search-messages').check();
    await page.reload();
    await ready(page);
    assert.equal(await page.locator('#wrap-titles').isChecked(), true);
    assert.equal(await page.locator('body.wrap-titles').count(), 1);
    assert.equal(await page.locator('#search-messages').isChecked(), true);
    assert.deepEqual(
      fixture.commands.filter(
        ({ action }) => action === 'set-dashboard-layout',
      ),
      [],
    );
  } finally {
    await fixture.close();
  }
});

test('Välj flera lets taps select several families for a merge', async () => {
  const fixture = await openFixture();
  try {
    const page = await openAsPhone(fixture);
    for (const name of ['Synthetic one', 'Synthetic two', 'Synthetic three'])
      await createFamily(page, name);
    const several = page.locator('#select-several');
    await several.click();
    assert.equal(await several.getAttribute('aria-pressed'), 'true');
    for (const name of ['one', 'three', 'two', 'three'])
      await familyButton(page, `Synthetic ${name}`).click();
    const pressed = page.locator('[data-action="group"][aria-pressed="true"]');
    assert.deepEqual(
      await pressed.locator('span:first-child').allTextContents(),
      ['Synthetic one', 'Synthetic two'],
    );
    await page.locator('#merge-groups').click();
    await familyButton(page, 'Synthetic two').waitFor({ state: 'detached' });
    await ready(page);
    assert.equal(fixture.data.groups.length, 2);
    // The name box follows, so Spara namn cannot give the target the other family's name.
    assert.equal(
      await page.locator('#group-name').inputValue(),
      'Synthetic one',
    );
    // An entry that is no family opens alone.
    await familyButton(page, 'Alla konversationer').click();
    assert.equal(await page.locator('#merge-groups').isDisabled(), true);
  } finally {
    await fixture.close();
  }
});
