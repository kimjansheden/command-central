import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture, familyButton } from './browserFixture.mjs';

async function ready(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('#connection').dataset.connected === 'true' &&
      !document.querySelector('#new-chat').disabled,
  );
}

test('a legacy eight-chat selection becomes three actual family members and can be cleared completely', async () => {
  const fixture = await openFixture();
  fixture.data.chats.push({
    ...fixture.data.chats[0],
    key: 'codex:90000000-0000-4000-8000-000000000001',
    nativeId: '90000000-0000-4000-8000-000000000001',
    title: 'Invented third family member',
  });
  const members = fixture.data.chats.map(({ key }) => key);
  const outside = 'codex:90000000-0000-4000-8000-000000000002';
  fixture.data.chats.push({
    ...fixture.data.chats[0],
    key: outside,
    nativeId: outside.slice(6),
    title: 'Invented outside task',
  });
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1700, height: 1100 },
    });
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await ready(page);
    for (const name of [
      'Synthetic first task',
      'Synthetic second task',
      'Invented third family member',
    ])
      await page
        .getByRole('checkbox', { name: `Markera ${name}`, exact: true })
        .check();
    await page.locator('#group-name').fill('Invented family');
    await page.locator('#create-group').click();
    await ready(page);
    const id = fixture.data.groups[0].id;
    // Simulate an older server or stale snapshot independently of the new server's validation.
    await page.route('**/api/snapshot', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.familySelections[JSON.stringify([id])] = [
        ...members,
        outside,
        ...Array.from(
          { length: 4 },
          (_, n) => `claude:local_invented-missing-${n}`,
        ),
      ];
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await ready(page);
    await familyButton(page, 'Invented family').click();
    assert.equal(await page.locator('#metric-selected').textContent(), '3');
    assert.equal(await page.locator('#chats input:checked').count(), 3);
    await page.locator('#bulk-rename').click();
    await page.locator('#rename-kind').selectOption('add-prefix');
    await page.locator('#rename-value').fill('Reviewed – ');
    assert.equal(await page.locator('#rename-preview tr').count(), 3);
    assert.ok(
      !(await page.locator('#rename-preview').textContent()).includes(
        'Invented outside task',
      ),
    );
    await page.locator('#close-rename').click();
    let remaining = 2;
    for (const name of [
      'Synthetic first task',
      'Synthetic second task',
      'Invented third family member',
    ]) {
      const written = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.request().postDataJSON().action === 'set-family-selection' &&
          response.request().postDataJSON().scope === JSON.stringify([id]) &&
          response.request().postDataJSON().chatKeys.length === remaining,
      );
      await page
        .getByRole('checkbox', { name: `Markera ${name}`, exact: true })
        .uncheck();
      await written;
      remaining--;
    }
    assert.equal(await page.locator('#metric-selected').textContent(), '0');
    assert.equal(await page.locator('#bulk-delete').isDisabled(), true);
    await page.getByRole('button', { name: /^Alla konversationer/ }).click();
    await familyButton(page, 'Invented family').click();
    assert.equal(await page.locator('#metric-selected').textContent(), '0');
    await page.unroute('**/api/snapshot');
    await page.waitForFunction(
      () => !document.querySelector('#refresh').disabled,
    );
    const saved = fixture.commands.filter(
      (request) =>
        request.action === 'set-family-selection' &&
        request.scope === JSON.stringify([id]),
    );
    assert.ok(saved.length >= 3);
    assert.ok(
      saved.every((request) =>
        request.chatKeys.every((key) => members.includes(key)),
      ),
    );
    await page.reload();
    await ready(page);
    await familyButton(page, 'Invented family').click();
    assert.equal(await page.locator('#metric-selected').textContent(), '0');
    assert.ok(
      fixture.commands.every(
        (request) =>
          !['send', 'manage-chats', 'rename-chats'].includes(request.action),
      ),
    );
  } finally {
    await fixture.close();
  }
});

test('a refreshed membership change prunes selected recipients while global search keeps a separate selection', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await ready(page);
    await page
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await page.locator('#group-name').fill('Invented move source');
    await page.locator('#create-group').click();
    await ready(page);
    assert.equal(await page.locator('#metric-selected').textContent(), '2');
    const moved = fixture.data.chats[1].key;
    const response = await fetch(`${fixture.url}/api/action`, {
      method: 'POST',
      headers: { Origin: fixture.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'move-chats',
        groupId: null,
        chatKeys: [moved],
      }),
    });
    assert.equal(response.status, 200);
    await page.locator('#refresh').click();
    await page.waitForFunction(
      () => document.querySelector('#metric-selected').textContent === '1',
    );
    assert.equal(await page.locator('#metric-selected').textContent(), '1');
    assert.equal(await page.locator('#chats tr').count(), 1);
    await page.locator('#search').fill('Synthetic second');
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic second task',
        exact: true,
      })
      .check();
    assert.equal(
      await page.locator('#list-heading').textContent(),
      'Sökresultat · alla familjer',
    );
    await page.locator('#search').fill('');
    assert.equal(await page.locator('#metric-selected').textContent(), '1');
    assert.equal(await page.locator('#chats input:checked').count(), 1);
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('a first visit selects known members only and leaves missing native members stored', async () => {
  const fixture = await openFixture();
  const missing = 'claude:local_invented-unlisted-member';
  try {
    const response = await fetch(`${fixture.url}/api/action`, {
      method: 'POST',
      headers: { Origin: fixture.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save-group',
        group: {
          id: 'invented-unlisted-family',
          name: 'Invented visible family',
          chatKeys: [fixture.data.chats[0].key, missing],
        },
      }),
    });
    assert.equal(response.status, 200);
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await ready(page);
    await familyButton(page, 'Invented visible family').click();
    assert.equal(await page.locator('#metric-selected').textContent(), '1');
    assert.equal(await page.locator('#chats input:checked').count(), 1);
    assert.ok(fixture.data.groups[0].chatKeys.includes(missing));
  } finally {
    await fixture.close();
  }
});
