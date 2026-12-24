import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture, familyButton } from './browserFixture.mjs';

/** Waits for the actual action/read cycle, not a fixed UI delay. */
async function ready(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector('#refresh').disabled &&
      document.querySelector('#connection').dataset.connected === 'true',
  );
}

/** Creates a family through the same Enter gesture used by an operator. */
async function createFamily(page, name, chat) {
  await page.getByRole('button', { name: /Alla konversationer/ }).click();
  await page.getByRole('searchbox', { name: 'Sök', exact: true }).fill('');
  if (chat)
    await page
      .getByRole('checkbox', { name: `Markera ${chat}`, exact: true })
      .check();
  await page.getByLabel('Gruppnamn', { exact: true }).fill(name);
  await page.getByLabel('Gruppnamn', { exact: true }).press('Enter');
  await familyButton(page, name).waitFor();
  await ready(page);
}

test('typing searches outside an empty family and Enter creates or renames without sending', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Synthetic empty');
    assert.equal(fixture.data.groups[0].chatKeys.length, 0);
    await page
      .getByRole('searchbox', { name: 'Sök', exact: true })
      .fill('  SYNTHETIC first  ');
    const match = page.getByRole('checkbox', {
      name: 'Markera Synthetic first task',
      exact: true,
    });
    await match.waitFor();
    assert.equal(
      await match
        .locator('xpath=ancestor::tr')
        .locator('.chat-family')
        .textContent(),
      'Utan familj',
    );
    assert.equal(
      await page.locator('#list-heading').textContent(),
      'Sökresultat · alla familjer',
    );
    await page
      .getByRole('searchbox', { name: 'Sök', exact: true })
      .press('Enter');
    await ready(page);
    await match.check();
    await page
      .getByRole('button', {
        name: 'Lägg till 1 i Synthetic empty',
        exact: true,
      })
      .click();
    await ready(page);
    assert.equal(fixture.data.groups[0].chatKeys.length, 1);
    assert.equal(
      await match
        .locator('xpath=ancestor::tr')
        .locator('.chat-family')
        .textContent(),
      'Familj: Synthetic empty',
    );
    await page
      .getByLabel('Gruppnamn', { exact: true })
      .fill('Synthetic renamed');
    await page.getByLabel('Gruppnamn', { exact: true }).press('Enter');
    await familyButton(page, 'Synthetic renamed').waitFor();
    assert.equal(fixture.data.groups.length, 1);
    await page.getByRole('searchbox', { name: 'Sök', exact: true }).fill('');
    await match.waitFor();
    await page
      .getByRole('searchbox', { name: 'Sök', exact: true })
      .fill('Synthetic second');
    await page
      .getByRole('button', {
        name: 'Lägg till i Synthetic renamed',
        exact: true,
      })
      .click();
    await ready(page);
    await page.getByRole('searchbox', { name: 'Sök', exact: true }).fill('');
    assert.equal(await page.locator('#chats tr').count(), 2);
    await page.reload();
    await ready(page);
    await familyButton(page, 'Synthetic renamed').click();
    assert.equal(await page.locator('#chats tr').count(), 2);
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('family sort directions, pins and animated drag previews persist only on completed drops', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Zulu', 'Synthetic first task');
    await createFamily(page, 'Alpha', 'Synthetic second task');
    const names = () =>
      page
        .locator('[data-family-id] .group > span:first-child')
        .allTextContents();
    await page
      .getByLabel('Sortera familjer', { exact: true })
      .selectOption('name');
    await ready(page);
    assert.deepEqual(await names(), ['Alpha', 'Zulu']);
    await page
      .getByRole('button', { name: 'Byt till fallande ordning', exact: true })
      .click();
    await ready(page);
    assert.deepEqual(await names(), ['Zulu', 'Alpha']);
    await page
      .getByRole('button', { name: 'Byt till stigande ordning', exact: true })
      .click();
    await ready(page);
    await page.getByRole('button', { name: 'Fäst Zulu', exact: true }).click();
    await ready(page);
    assert.deepEqual(await names(), ['Zulu', 'Alpha']);
    await page.reload();
    await ready(page);
    assert.deepEqual(await names(), ['Zulu', 'Alpha']);
    await page.getByRole('button', { name: 'Lossa Zulu', exact: true }).click();
    await ready(page);
    await page
      .getByLabel('Sortera familjer', { exact: true })
      .selectOption('activity');
    await ready(page);
    assert.deepEqual(await names(), ['Alpha', 'Zulu']);
    await page
      .getByRole('button', { name: 'Byt till stigande ordning', exact: true })
      .click();
    await ready(page);
    assert.deepEqual(await names(), ['Zulu', 'Alpha']);
    await page
      .getByLabel('Sortera familjer', { exact: true })
      .selectOption('manual');
    await ready(page);
    assert.equal(
      await page
        .locator('[data-action="family-up"], [data-action="family-down"]')
        .count(),
      0,
    );
    const source = await familyButton(page, 'Alpha').boundingBox();
    const target = await familyButton(page, 'Zulu').boundingBox();
    await page.mouse.move(source.x + 30, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + 40, source.y + source.height / 2, {
      steps: 5,
    });
    await page.mouse.move(target.x + 30, target.y + 3, { steps: 10 });
    await page.waitForFunction(() =>
      document
        .querySelector('[data-family-id] .group')
        .textContent.includes('Alpha'),
    );
    assert.deepEqual(await names(), ['Alpha', 'Zulu']);
    assert.equal(
      fixture.commands.filter(
        (request) => request.action === 'reorder-families',
      ).length,
      0,
    );
    assert.equal(await page.locator('.family-dragging').count(), 1);
    await page.mouse.up();
    await ready(page);
    await page
      .locator('[data-family-id]')
      .filter({ hasText: 'Zulu' })
      .dragTo(familyButton(page, 'Alpha'), { targetPosition: { x: 30, y: 3 } });
    await ready(page);
    assert.deepEqual(await names(), ['Zulu', 'Alpha']);
    await page.reload();
    await ready(page);
    assert.deepEqual(await names(), ['Zulu', 'Alpha']);
    assert.equal(fixture.data.familySort.by, 'manual');
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('panel resizing previews continuously and shares saved widths and wrapping with another client', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1600, height: 1000 },
    });
    await page.goto(fixture.url);
    await ready(page);
    const familyName =
      'Synthetic family with a sufficiently long descriptive title for line wrapping';
    await createFamily(page, familyName);
    assert.equal(await page.locator('.sidebar #wrap-titles').count(), 1);
    const card = page.locator('[data-family-id]');
    const pin = page.getByRole('button', {
      name: `Fäst ${familyName}`,
      exact: true,
    });
    const cardBox = await card.boundingBox();
    const pinBox = await pin.boundingBox();
    assert.ok(
      pinBox.x >= cardBox.x &&
        pinBox.x + pinBox.width <= cardBox.x + cardBox.width,
    );
    const separator = page.getByRole('separator', {
      name: 'Ändra bredd på familjepanelen',
    });
    const box = await separator.boundingBox();
    const before = (await page.locator('.sidebar').boundingBox()).width;
    await page.mouse.move(box.x + box.width / 2, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 40, {
      steps: 10,
    });
    assert.ok(
      (await page.locator('.sidebar').boundingBox()).width > before + 70,
    );
    assert.equal(fixture.data.dashboardLayout.familiesWidth, 260);
    await page.mouse.up();
    await ready(page);
    assert.equal(fixture.data.dashboardLayout.familiesWidth, 340);
    const right = page.getByRole('separator', {
      name: 'Ändra bredd på meddelandepanelen',
    });
    await right.focus();
    await right.press('ArrowLeft');
    await ready(page);
    assert.equal(fixture.data.dashboardLayout.composerWidth, 320);
    await page.getByLabel('Radbryt rubriker').check();
    await ready(page);
    assert.equal(
      await page
        .locator('[data-family-id] .group span:first-child')
        .evaluate((el) => getComputedStyle(el).whiteSpace),
      'normal',
    );
    const other = await fixture.browser.newPage({
      viewport: { width: 1600, height: 1000 },
    });
    await other.goto(fixture.url);
    await ready(other);
    assert.equal(await other.getByLabel('Radbryt rubriker').isChecked(), true);
    assert.equal((await other.locator('.sidebar').boundingBox()).width, 340);
    assert.equal((await other.locator('.composer').boundingBox()).width, 320);
    await other.setViewportSize({ width: 900, height: 1000 });
    assert.equal(await other.locator('.composer-separator').isVisible(), false);
    assert.equal(
      await other.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('select all and exact empty or partial family selections survive navigation and reload; a second family click exits editing', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Selection example', 'Synthetic first task');
    await page
      .getByRole('searchbox', { name: 'Sök', exact: true })
      .fill('Synthetic second');
    await page
      .getByRole('button', {
        name: 'Lägg till i Selection example',
        exact: true,
      })
      .click();
    await ready(page);
    await page.getByRole('searchbox', { name: 'Sök', exact: true }).fill('');
    const saved = () =>
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.request().postDataJSON().action === 'set-family-selection',
      );
    let writing = saved();
    await page
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await writing;
    assert.equal(await page.locator('#chats input:checked').count(), 2);
    writing = saved();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .uncheck();
    await writing;
    await page.getByRole('button', { name: /Alla konversationer/ }).click();
    await familyButton(page, 'Selection example').click();
    assert.equal(
      await page
        .getByRole('checkbox', {
          name: 'Markera Synthetic first task',
          exact: true,
        })
        .isChecked(),
      true,
    );
    assert.equal(
      await page
        .getByRole('checkbox', {
          name: 'Markera Synthetic second task',
          exact: true,
        })
        .isChecked(),
      false,
    );
    await page.reload();
    await ready(page);
    await familyButton(page, 'Selection example').click();
    assert.equal(await page.locator('#chats input:checked').count(), 1);
    writing = saved();
    await page
      .getByRole('button', { name: 'Avmarkera alla', exact: true })
      .click();
    await writing;
    await familyButton(page, 'Selection example').click();
    assert.equal(
      await page.getByLabel('Gruppnamn', { exact: true }).inputValue(),
      '',
    );
    assert.equal(
      await familyButton(page, 'Selection example').getAttribute(
        'aria-current',
      ),
      'false',
    );
    await familyButton(page, 'Selection example').click();
    assert.equal(await page.locator('#chats input:checked').count(), 0);
    await page.reload();
    await ready(page);
    await familyButton(page, 'Selection example').click();
    assert.equal(await page.locator('#chats input:checked').count(), 0);
    await familyButton(page, 'Selection example').click();
    await page
      .getByLabel('Gruppnamn', { exact: true })
      .fill('Separate example');
    await page.getByLabel('Gruppnamn', { exact: true }).press('Enter');
    await familyButton(page, 'Separate example').waitFor();
    assert.deepEqual(fixture.data.groups.map((group) => group.name).sort(), [
      'Selection example',
      'Separate example',
    ]);
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('dragging a chat title moves the chat while a background snapshot is still pending', async () => {
  const fixture = await openFixture();
  let release;
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Drag target', 'Synthetic second task');
    await page.getByRole('button', { name: /Alla konversationer/ }).click();
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route('**/api/snapshot', async (route) => {
      await held;
      await route.continue();
    });
    const reading = page.waitForRequest((request) =>
      request.url().endsWith('/api/snapshot'),
    );
    await page.getByRole('button', { name: 'Uppdatera', exact: true }).click();
    await reading;
    const row = page
      .locator('tr[data-chat-key]')
      .filter({ hasText: 'Synthetic first task' });
    assert.equal(await row.getAttribute('draggable'), 'true');
    assert.equal(
      await row.evaluate((el) => getComputedStyle(el).userSelect),
      'none',
    );
    const moved = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.request().postDataJSON().action === 'move-chats',
    );
    await row.locator('.chat-title').dragTo(familyButton(page, 'Drag target'));
    assert.equal((await moved).status(), 200);
    const stored = await (await fetch(`${fixture.url}/api/snapshot`)).json();
    assert.equal(stored.groups[0].chatKeys.length, 2);
    release();
    await ready(page);
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    release?.();
    await fixture.close();
  }
});

test('Ctrl-click toggles families and Shift-click selects the visible range', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    for (const name of ['Range A', 'Range B', 'Range C', 'Range D'])
      await createFamily(page, name);
    const buttons = page.locator(
      '[data-action="group"][data-key^="personal:"]',
    );
    const pressed = () =>
      buttons.evaluateAll((items) =>
        items.map((item) => item.getAttribute('aria-pressed') === 'true'),
      );
    assert.equal(await buttons.count(), 4);

    await buttons.nth(0).click();
    await buttons.nth(2).click({ modifiers: ['Shift'] });
    assert.deepEqual(await pressed(), [true, true, true, false]);

    await buttons.nth(3).click({ modifiers: ['Control'] });
    assert.deepEqual(await pressed(), [true, true, true, true]);

    await buttons.nth(1).click({ modifiers: ['Control'] });
    assert.deepEqual(await pressed(), [true, false, true, true]);

    await buttons.nth(3).click();
    await buttons.nth(1).click({ modifiers: ['Shift'] });
    assert.deepEqual(await pressed(), [false, true, true, true]);
  } finally {
    await fixture.close();
  }
});

test('a family counts only the chats the list shows and keeps an unlisted member', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Synthetic count', 'Synthetic first task');
    // A member the sources no longer list, such as an archived chat.
    const unlisted = 'claude:local_synthetic-archived';
    const stored = async () =>
      (await (await fetch(`${fixture.url}/api/snapshot`)).json()).groups[0];
    const moved = await fetch(`${fixture.url}/api/action`, {
      method: 'POST',
      headers: { Origin: fixture.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'move-chats',
        groupId: (await stored()).id,
        chatKeys: [unlisted],
      }),
    });
    assert.equal(moved.status, 200);
    assert.equal((await stored()).chatKeys.length, 2);
    await page.reload();
    await ready(page);
    const family = familyButton(page, 'Synthetic count');
    assert.equal(await family.locator('.count').textContent(), '1');
    await family.click();
    assert.equal(
      await page.locator('#result-count').textContent(),
      '1 i detta urval',
    );
    assert.ok((await stored()).chatKeys.includes(unlisted));
  } finally {
    await fixture.close();
  }
});

test('Alla konversationer clears a search, while a family chosen during it keeps the search', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Synthetic destination');
    const search = page.getByRole('searchbox', { name: 'Sök', exact: true });
    const heading = page.locator('#list-heading');
    const first = page.getByRole('checkbox', {
      name: 'Markera Synthetic first task',
      exact: true,
    });
    await search.fill('Synthetic second');
    await first.waitFor({ state: 'detached' });

    await familyButton(page, 'Synthetic destination').click();
    assert.equal(await search.inputValue(), 'Synthetic second');
    assert.equal(await heading.textContent(), 'Sökresultat · alla familjer');

    await page.getByRole('button', { name: /Alla konversationer/ }).click();
    assert.equal(await search.inputValue(), '');
    assert.equal(await heading.textContent(), 'Alla konversationer');
    await first.waitFor();
    assert.equal(
      await page.locator('#result-count').textContent(),
      '2 i detta urval',
    );
    assert.equal(await page.locator('#search-status').textContent(), '');
  } finally {
    await fixture.close();
  }
});

test('Ta bort asks before it removes every selected family and leaves nothing selected', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    for (const name of ['Del A', 'Del B', 'Del C'])
      await createFamily(page, name);
    const buttons = page.locator(
      '[data-action="group"][data-key^="personal:"]',
    );
    await buttons.nth(0).click();
    await buttons.nth(1).click({ modifiers: ['Control'] });
    const remove = page.locator('#delete-group');
    assert.equal(await remove.textContent(), 'Ta bort (2)');
    await remove.click();
    assert.equal(await remove.textContent(), 'Bekräfta');
    assert.equal(
      await remove.getAttribute('aria-label'),
      'Bekräfta borttagning av 2 familjer',
    );
    // Going on to something else is an answer too: the button asks anew next time.
    await page.locator('#group-name').focus();
    assert.equal(await remove.textContent(), 'Ta bort (2)');
    await remove.click();
    assert.equal(fixture.data.groups.length, 3);
    await remove.click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          '[data-action="group"][data-key^="personal:"]',
        ).length === 1 && !document.querySelector('#refresh').disabled,
    );
    assert.equal(fixture.data.groups.length, 1);
    assert.equal(
      await page.locator('[data-action="group"][aria-pressed="true"]').count(),
      0,
    );
    assert.equal(await remove.isDisabled(), true);
  } finally {
    await fixture.close();
  }
});

test('one click on a family, a checkbox or Läs takes effect while Ta bort asks', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Del A');
    await createFamily(page, 'Del B', 'Synthetic first task');
    await familyButton(page, 'Del A').click();
    const remove = page.locator('#delete-group');
    const ask = async () => {
      await remove.click();
      assert.equal(await remove.textContent(), 'Bekräfta');
    };

    await ask();
    await familyButton(page, 'Del B').click();
    assert.equal(
      await familyButton(page, 'Del B').getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await remove.textContent(), 'Ta bort');

    const checkbox = page.getByRole('checkbox', {
      name: 'Markera Synthetic first task',
      exact: true,
    });
    const checked = await checkbox.isChecked();
    await ask();
    await checkbox.click();
    assert.equal(await checkbox.isChecked(), !checked);
    assert.equal(await remove.textContent(), 'Ta bort');

    await ask();
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    assert.equal(await page.locator('#reader[open]').count(), 1);
    assert.equal(await remove.textContent(), 'Ta bort');
    assert.equal(fixture.data.groups.length, 2);
  } finally {
    await fixture.close();
  }
});

test('a double click on Ta bort and a held Enter only ask, and the next press removes', async () => {
  const fixture = await openFixture();
  const removals = () =>
    fixture.commands.filter((request) => request.action === 'delete-groups')
      .length;
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await createFamily(page, 'Del A');
    const remove = page.locator('#delete-group');
    await remove.dblclick();
    assert.equal(await remove.textContent(), 'Bekräfta');

    // Leaving the button with the keyboard and coming back starts over.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await remove.textContent(), 'Ta bort');
    for (let n = 0; n < 4; n++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await remove.textContent(), 'Bekräfta');
    assert.equal(removals(), 0);

    await page.keyboard.press('Enter');
    await familyButton(page, 'Del A').waitFor({ state: 'detached' });
    assert.equal(removals(), 1);
  } finally {
    await fixture.close();
  }
});

test('adding to a family waits for a chosen family, and a search hit offers it in few words', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    const name =
      'Synthetic family whose name is far too long for a table column';
    await createFamily(page, name, 'Synthetic first task');
    await page.getByRole('button', { name: /Alla konversationer/ }).click();
    const move = page.locator('#move-chats');
    const target = page.locator('#move-target');
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .check();
    assert.equal(await target.inputValue(), '');
    assert.equal(await move.isDisabled(), true);
    await target.selectOption({ label: name });
    assert.equal(await move.isDisabled(), false);
    await target.selectOption({ label: 'Välj familj' });
    assert.equal(await move.isDisabled(), true);

    // Opening a family makes it the destination at once.
    await familyButton(page, name).click();
    assert.equal(await move.isDisabled(), false);
    await page
      .getByRole('searchbox', { name: 'Sök', exact: true })
      .fill('Synthetic');
    const hits = page.locator('.add-to-family');
    assert.deepEqual((await hits.allTextContents()).toSorted(), [
      'I familjen',
      'Lägg till',
    ]);
    const add = page.getByRole('button', {
      name: `Lägg till i ${name}`,
      exact: true,
    });
    assert.equal(await add.getAttribute('title'), `Lägg till i ${name}`);
  } finally {
    await fixture.close();
  }
});

test('the recipient line says how many chats too many are selected', async () => {
  const fixture = await openFixture();
  const [chat] = fixture.data.chats;
  for (let n = 0; n < 99; n++) {
    const id = `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    fixture.data.chats.push({
      ...chat,
      key: `codex:${id}`,
      nativeId: id,
      title: `Synthetic extra ${n}`,
    });
  }
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    await page.locator('#message').fill('Synthetic message');
    await page.locator('#select-all').click();
    const line = page.locator('#recipient-count');
    assert.equal(
      await line.textContent(),
      '101 markerade mottagare. Högst 100 per meddelande: avmarkera 1 chatt.',
    );
    assert.equal(await page.locator('#send').isDisabled(), true);
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .uncheck();
    assert.equal(await line.textContent(), '100 markerade mottagare');
    assert.equal(await page.locator('#send').isDisabled(), false);
  } finally {
    await fixture.close();
  }
});
