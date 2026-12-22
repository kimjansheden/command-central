import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture, familyButton } from './browserFixture.mjs';

test('desktop rows and the reader use the native navigation bridge without calling the background opener', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.addInitScript(() => {
      window.nativeOpens = [];
      window.commandCentral = {
        chooseFolder: async () => null,
        openChat: async (href) => {
          window.nativeOpens.push(href);
        },
      };
    });
    await page.goto(fixture.url);
    const chat = fixture.data.chats[0];
    const row = page.locator(`[data-chat-key="${chat.key}"]`);
    await row.waitFor();
    await row
      .getByRole('button', { name: `Öppna ${chat.title}`, exact: true })
      .click();
    await page.waitForFunction(() => window.nativeOpens.length === 1);
    await row
      .getByRole('button', { name: `Läs ${chat.title}`, exact: true })
      .click();
    await page.locator('#reader-open').click();
    await page.waitForFunction(() => window.nativeOpens.length === 2);
    assert.deepEqual(await page.evaluate(() => window.nativeOpens), [
      chat.href,
      chat.href,
    ]);
    assert.equal(
      fixture.commands.some((request) => request.action === 'open'),
      false,
    );
  } finally {
    await fixture.close();
  }
});

test('opening chats stays independent of a pending mutation and only disables the requested chat', async () => {
  const fixture = await openFixture();
  const mutation = Promise.withResolvers();
  const mutationStarted = Promise.withResolvers();
  const opening = Promise.withResolvers();
  const openStarted = Promise.withResolvers();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.locator('[data-chat-key]').first().waitFor();
    await page.locator('#message').fill('Synthetic unsent draft');
    const first = fixture.data.chats[0];
    const second = fixture.data.chats[1];
    second.href = 'claude://code/continue?session=local_synthetic-second';
    await page.locator('#refresh').click();
    // The second chat can be opened once the refreshed list has its link.
    await page
      .locator(`[data-chat-key="${second.key}"] [data-action="open"]:enabled`)
      .waitFor();
    await page.route('**/api/action', async (route) => {
      const request = route.request().postDataJSON();
      if (request.action === 'save-group') {
        mutationStarted.resolve();
        await mutation.promise;
      }
      if (request.action === 'open' && request.chatKey === first.key) {
        openStarted.resolve();
        await opening.promise;
      }
      await route.continue();
    });
    await page.locator('#group-name').fill('Synthetic pending family');
    await page.locator('#create-group').click();
    await mutationStarted.promise;
    assert.equal(await page.locator('#new-chat').isDisabled(), true);
    const firstOpen = page.getByRole('button', {
      name: `Öppna ${first.title}`,
      exact: true,
    });
    const secondOpen = page.getByRole('button', {
      name: `Öppna ${second.title}`,
      exact: true,
    });
    assert.equal(await firstOpen.isEnabled(), true);
    assert.equal(await secondOpen.isEnabled(), true);
    const snapshots = fixture.commands.filter(
      (request) => request.action === 'snapshot',
    ).length;
    await firstOpen.click();
    await openStarted.promise;
    assert.equal(await firstOpen.isDisabled(), true);
    assert.match(await firstOpen.getAttribute('title'), /öppningsbegäran/);
    await secondOpen.click();
    await page
      .getByText('Öppningsbegäran har skickats till providerappen.', {
        exact: true,
      })
      .waitFor();
    assert.equal(
      fixture.commands.some(
        (request) =>
          request.action === 'open' && request.chatKey === second.key,
      ),
      true,
    );
    assert.equal(
      fixture.commands.filter((request) => request.action === 'snapshot')
        .length,
      snapshots,
    );
    await page
      .getByRole('button', { name: `Läs ${first.title}`, exact: true })
      .click();
    await page.locator('#reader-reply').fill('Synthetic unsent reply');
    assert.equal(await page.locator('#reader-open').isDisabled(), true);
    opening.resolve();
    await page.waitForFunction(
      () => !document.querySelector('#reader-open').disabled,
    );
    assert.equal(
      await page.locator('#reader-reply').inputValue(),
      'Synthetic unsent reply',
    );
    assert.equal(
      await page.locator('#message').inputValue(),
      'Synthetic unsent draft',
    );
    assert.equal(
      fixture.commands.some((request) => request.action === 'send'),
      false,
    );
  } finally {
    opening.resolve();
    mutation.resolve();
    await fixture.close();
  }
});

test('a failed open unlocks its button and a missing link explains why reading is available instead', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.locator('[data-chat-key]').first().waitFor();
    await page.route('**/api/action', (route) =>
      route.request().postDataJSON().action === 'open'
        ? route.fulfill({ status: 503, body: '{}' })
        : route.continue(),
    );
    const first = fixture.data.chats[0];
    const open = page.getByRole('button', {
      name: `Öppna ${first.title}`,
      exact: true,
    });
    await open.click();
    await page.getByText(/Öppningsbegäran kunde inte bekräftas/).waitFor();
    assert.equal(await open.isEnabled(), true);
    assert.equal(await page.locator('#new-chat').isEnabled(), true);
    first.href = null;
    await page.locator('#refresh').click();
    await page.waitForFunction(
      (key) =>
        document.querySelector(`[data-action="open"][data-key="${key}"]`)
          .disabled,
      first.key,
    );
    assert.match(
      await open.getAttribute('title'),
      /saknar en giltig länk.*Använd Läs/,
    );
    assert.equal(
      await page
        .getByRole('button', { name: `Läs ${first.title}`, exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(
      fixture.commands.some((request) => request.action === 'send'),
      false,
    );
  } finally {
    await fixture.close();
  }
});

for (const changedBeforeFirstPoll of [false, true]) {
  test(`a changed dashboard build is visible without losing drafts (before first poll: ${changedBeforeFirstPoll})`, async () => {
    const fixture = await openFixture();
    try {
      const page = await fixture.browser.newPage();
      await page.clock.install();
      let changed = changedBeforeFirstPoll;
      await page.route('**/api/health', async (route) => {
        const response = await route.fetch();
        const health = await response.json();
        assert.match(health.buildId, /^[a-f0-9]{64}$/);
        await route.fulfill({
          response,
          json: {
            ...health,
            buildId: changed ? 'replacement-build' : health.buildId,
          },
        });
      });
      await page.goto(fixture.url);
      await page.locator('[data-chat-key]').first().waitFor();
      const loadedBuild = await page
        .locator('meta[name="command-central-build"]')
        .getAttribute('content');
      const health = await (await fetch(`${fixture.url}/api/health`)).json();
      assert.equal(loadedBuild, health.buildId);
      const notice = page.locator('#client-update');
      assert.equal(await notice.isVisible(), changedBeforeFirstPoll);
      await page.locator('#message').fill('Synthetic unsent draft');
      await page.locator('#search').fill('first');
      let navigations = 0;
      page.on('framenavigated', () => navigations++);
      changed = true;
      await page.clock.runFor(31000);
      await notice.waitFor({ state: 'visible' });
      assert.equal(
        await page.locator('#message').inputValue(),
        'Synthetic unsent draft',
      );
      assert.equal(await page.locator('#search').inputValue(), 'first');
      assert.equal(await page.locator('[data-chat-key]').count(), 1);
      assert.equal(navigations, 0);
      assert.equal(
        fixture.commands.some((request) => request.action === 'send'),
        false,
      );
      changed = false;
      await page.reload();
      await page.locator('[data-chat-key]').first().waitFor();
      assert.equal(await notice.isVisible(), false);
    } finally {
      await fixture.close();
    }
  });
}

test('the browser groups server results and sends only after the operator clicks Send', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  const second = 'claude:local_synthetic-second';
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page.locator('#data-directory').waitFor({ state: 'visible' });
    await page.waitForFunction(
      () =>
        document.querySelector('#data-directory')?.textContent !==
        'Verifierar vald plats…',
    );
    assert.equal(
      await page.locator('#data-directory').textContent(),
      fixture.dataDirectory,
    );
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .waitFor();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .check();
    await page.getByLabel('Gruppnamn', { exact: true }).fill('Synthetic group');
    await page.getByRole('button', { name: 'Skapa av markerade' }).click();
    await familyButton(page, 'Synthetic group').waitFor();
    assert.equal(
      await familyButton(page, 'Synthetic group').getAttribute('aria-pressed'),
      'true',
    );
    assert.deepEqual(fixture.data.groups[0].chatKeys, [first, second]);
    await page
      .getByLabel('Projekt', { exact: true })
      .selectOption('Example project');
    await page
      .getByLabel('Till markerade mottagare', { exact: true })
      .fill('Synthetic instruction');
    await page
      .getByLabel('Till markerade mottagare', { exact: true })
      .press('Enter');
    await page.getByRole('button', { name: 'Uppdatera', exact: true }).click();
    await page
      .getByRole('button', { name: 'Skicka till 2', exact: true })
      .waitFor({ state: 'visible' });
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
    await page
      .getByRole('button', { name: 'Skicka till 2', exact: true })
      .click();
    await page.getByText('Inväntar kvitto', { exact: true }).first().waitFor();
    const sent = fixture.commands.filter(
      (request) => request.action === 'send',
    );
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].chatKeys, [first, second]);
    fixture.failCodex();
    await page.getByRole('button', { name: 'Uppdatera', exact: true }).click();
    await page.getByText('Tidigare data', { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole('checkbox', {
          name: 'Markera Synthetic first task',
          exact: true,
        })
        .count(),
      1,
    );
    assert.equal(
      await page
        .getByRole('button', { name: 'Öppna Synthetic first task' })
        .isDisabled(),
      false,
    );
    assert.deepEqual(errors, []);
    await page.setViewportSize({ width: 390, height: 850 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
      false,
    );
  } finally {
    await fixture.close();
  }
});

test('family gestures use the canonical partition for drag moves and Ctrl-selected merges', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .check();
    await page.getByLabel('Gruppnamn', { exact: true }).fill('Synthetic Alpha');
    await page
      .getByRole('button', { name: 'Skapa av markerade', exact: true })
      .click();
    await familyButton(page, 'Synthetic Alpha').waitFor();
    await page.getByRole('button', { name: /Alla konversationer/ }).click();
    await page
      .getByRole('button', { name: 'Avmarkera alla', exact: true })
      .click();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .check();
    await page.getByLabel('Gruppnamn', { exact: true }).fill('Synthetic Beta');
    await page
      .getByRole('button', { name: 'Skapa av markerade', exact: true })
      .click();
    await familyButton(page, 'Synthetic Beta').waitFor();
    assert.equal(
      fixture.data.groups.find((group) => group.name === 'Synthetic Alpha')
        .chatKeys.length,
      1,
    );
    await page.getByRole('button', { name: /Alla konversationer/ }).click();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .check();
    const moved = page.waitForResponse((response) =>
      response.url().endsWith('/api/snapshot'),
    );
    await page
      .locator('tr[data-chat-key]')
      .first()
      .dragTo(familyButton(page, 'Synthetic Beta'));
    await moved;
    assert.equal(
      fixture.data.groups.find((group) => group.name === 'Synthetic Alpha')
        .chatKeys.length,
      0,
    );
    assert.equal(
      fixture.data.groups.find((group) => group.name === 'Synthetic Beta')
        .chatKeys.length,
      2,
    );
    await familyButton(page, 'Synthetic Alpha').click();
    await familyButton(page, 'Synthetic Beta').click({
      modifiers: ['Control'],
    });
    const merged = page.waitForResponse((response) =>
      response.url().endsWith('/api/snapshot'),
    );
    await page
      .getByRole('button', { name: 'Slå ihop valda familjer', exact: true })
      .click();
    await merged;
    assert.deepEqual(
      fixture.data.groups.map((group) => group.chatKeys.length),
      [2],
    );
  } finally {
    await fixture.close();
  }
});

test('creation sends only the selected provider on explicit form submit', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Uppdatera', exact: true })
      .waitFor();
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page.getByLabel('Provider', { exact: true }).selectOption('gemini');
    assert.equal(
      fixture.commands.filter((command) => command.action === 'create-chat')
        .length,
      0,
    );
    await page
      .getByLabel('Chattnamn (valfritt)', { exact: true })
      .fill('Synthetic new session');
    await page
      .getByLabel('Projektmapp', { exact: true })
      .fill('C:/Synthetic/project');
    await page
      .getByLabel('Första meddelandet', { exact: true })
      .fill('Synthetic authorized assignment');
    await page
      .getByRole('button', { name: 'Skapa chatt', exact: true })
      .click();
    await page
      .getByText('Chatten har skapats hos vald provider.', { exact: true })
      .waitFor();
    const creation = fixture.commands.filter(
      (command) => command.action === 'create-chat',
    );
    assert.equal(creation.length, 1);
    assert.equal(creation[0].provider, 'gemini');
    assert.equal(
      fixture.commands.filter((command) => command.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});
