import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

async function openRename(fixture) {
  const page = await fixture.browser.newPage({
    viewport: { width: 1600, height: 1100 },
  });
  await page.goto(fixture.url);
  await page.waitForFunction(
    () => document.querySelector('#connection').dataset.connected === 'true',
  );
  await page.getByRole('button', { name: 'Markera alla', exact: true }).click();
  await page.locator('#bulk-rename').click();
  await page
    .locator('#rename-work-item option[value="67890"]')
    .waitFor({ state: 'attached' });
  return page;
}

test('ADO account is reachable without a chat selection and shares authentication with the rename picker', async () => {
  const fixture = await openFixture();
  fixture.data.workItemsStatus = 'auth-required';
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1600, height: 1100 },
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page.waitForFunction(
      () => document.querySelector('#connection').dataset.connected === 'true',
    );
    assert.equal(await page.locator('#metric-selected').textContent(), '0');
    await page.getByRole('button', { name: 'ADO-konto', exact: true }).click();
    await page
      .getByRole('dialog', {
        name: 'ADO-konto och mina work items',
        exact: true,
      })
      .waitFor();
    await page.locator('#ado-password').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#rename-rule-fields').isVisible(), false);
    assert.equal(await page.locator('#apply-rename').isVisible(), false);
    assert.equal(
      await page.locator('#rename-preview-section').isVisible(),
      false,
    );
    delete fixture.data.workItemsStatus;
    await page.locator('#ado-username').fill('EXAMPLE\\operator');
    await page.locator('#ado-password').fill('invented-account-entry-password');
    await page.locator('#ado-password').press('Enter');
    await page.locator('#ado-login-fields').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#ado-password').inputValue(), '');
    assert.equal(await page.locator('#apply-rename').isDisabled(), true);
    await page.locator('#close-rename').click();
    await page
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await page.locator('#bulk-rename').click();
    await page
      .getByRole('dialog', {
        name: 'Byt namn på markerade konversationer',
        exact: true,
      })
      .waitFor();
    await page
      .locator('#rename-work-item option[value="67890"]')
      .waitFor({ state: 'attached' });
    assert.equal(await page.locator('#rename-rule-fields').isVisible(), true);
    assert.equal(
      await page.locator('#rename-preview-section').isVisible(),
      true,
    );
    await page.locator('#rename-work-item').selectOption('67890');
    assert.equal(await page.locator('#apply-rename').isEnabled(), true);
    assert.equal(
      fixture.commands.filter((row) => row.action === 'ado-login').length,
      1,
    );
    assert.equal(
      fixture.commands.filter((row) => row.action === 'rename-chats').length,
      0,
    );
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('selected native names gain one work-item prefix, preserve their own subjects, and can be undone', async () => {
  const fixture = await openFixture();
  fixture.data.chats[0].title = '# 12345 – First subject';
  try {
    const page = await openRename(fixture);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    assert.equal(
      fixture.commands.filter((row) => row.action === 'rename-chats').length,
      0,
    );
    await page.locator('#rename-work-item').selectOption('67890');
    assert.match(
      await page.locator('#rename-preview').textContent(),
      /#67890 – First subject/,
    );
    assert.match(
      await page.locator('#rename-preview').textContent(),
      /#67890 – Synthetic second task/,
    );
    await page.locator('#apply-rename').click();
    await page.locator('#undo-rename').waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => !document.querySelector('#undo-rename').disabled,
    );
    assert.equal(fixture.data.chats[0].title, '#67890 – First subject');
    assert.equal(fixture.data.chats[1].title, '#67890 – Synthetic second task');
    await page.locator('#undo-rename').click();
    await page.waitForFunction(
      () => !document.querySelector('#close-rename').disabled,
    );
    assert.equal(fixture.data.chats[0].title, '# 12345 – First subject');
    assert.equal(fixture.data.chats[1].title, 'Synthetic second task');
    await page.locator('#close-rename').click();
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector('#connection').dataset.connected === 'true',
    );
    assert.match(
      await page.locator('#chats').textContent(),
      /# 12345 – First subject/,
    );
    assert.deepEqual(errors, []);
    assert.equal(
      fixture.commands.filter((row) => row.action === 'rename-chats').length,
      2,
    );
    assert.equal(
      fixture.commands.filter((row) => row.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('literal affixes, replacement, cancellation and empty-name validation apply only to the frozen selection', async () => {
  const fixture = await openFixture();
  try {
    const page = await openRename(fixture);
    await page.locator('#rename-kind').selectOption('add-suffix');
    await page.locator('#rename-value').fill(' – review');
    await page.locator('#apply-rename').click();
    await page.waitForFunction(
      () => !document.querySelector('#close-rename').disabled,
    );
    await page.locator('#rename-kind').selectOption('replace-suffix');
    await page.locator('#rename-find').fill(' – review');
    await page.locator('#rename-value').fill(' – ready');
    assert.match(
      await page.locator('#rename-preview').textContent(),
      /Synthetic first task – ready/,
    );
    await page.locator('#apply-rename').click();
    await page.waitForFunction(
      () => !document.querySelector('#close-rename').disabled,
    );
    assert.equal(fixture.data.chats[0].title, 'Synthetic first task – ready');
    await page.locator('#rename-kind').selectOption('remove-prefix');
    await page.locator('#rename-find').fill('Synthetic first task – ready');
    assert.equal(await page.locator('#apply-rename').isDisabled(), true);
    await page.locator('#close-rename').click();
    assert.equal(
      fixture.commands.filter((row) => row.action === 'rename-chats').length,
      2,
    );
    await page.locator('#clear-selection').click();
    await page.locator('#chats [data-action="toggle"]').first().click();
    await page.locator('#bulk-rename').click();
    await page.locator('#rename-kind').selectOption('add-prefix');
    await page.locator('#rename-value').fill('[Ready] ');
    assert.equal(await page.locator('#rename-preview tr').count(), 1);
    await page.locator('#apply-rename').click();
    await page.waitForFunction(
      () => !document.querySelector('#close-rename').disabled,
    );
    assert.equal(
      fixture.commands.filter((row) => row.action === 'rename-chats').at(-1)
        .changes.length,
      1,
    );
  } finally {
    await fixture.close();
  }
});

test('work-item search keeps only matching assignments and failed login clears the password and selection', async () => {
  const fixture = await openFixture();
  try {
    const page = await openRename(fixture);
    await page.locator('#work-item-search').fill('78901');
    assert.equal(await page.locator('#rename-work-item option').count(), 2);
    await page.locator('#rename-work-item').selectOption('78901');
    fixture.data.workItemsStatus = 'auth-required';
    await page.locator('#load-work-items').click();
    await page.locator('#ado-password').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#apply-rename').isDisabled(), true);
    await page.locator('#ado-username').fill('EXAMPLE\\operator');
    await page.locator('#ado-password').fill('invented-browser-test-password');
    await page.locator('#ado-sign-in').click();
    await page.waitForFunction(
      () => document.querySelector('#ado-password').value === '',
    );
    assert.equal(await page.locator('#apply-rename').isDisabled(), true);
    delete fixture.data.workItemsStatus;
    await page.locator('#ado-password').fill('invented-browser-test-password');
    await page.locator('#ado-sign-in').click();
    await page.locator('#ado-login-fields').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#ado-password').inputValue(), '');
    assert.equal(
      fixture.commands.filter((row) => row.action === 'rename-chats').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('bulk archive hides completed chats and offers no restore or archive view', async () => {
  const fixture = await openFixture();
  try {
    const page = await openRename(fixture);
    await page.locator('#close-rename').click();
    await page.locator('#bulk-archive').click();
    assert.equal(await page.locator('#lifecycle-targets li').count(), 2);
    assert.equal(
      fixture.commands.filter((row) => row.action === 'manage-chats').length,
      0,
    );
    await page.locator('#apply-lifecycle').click();
    await page.waitForFunction(
      () => !document.querySelector('#close-lifecycle').disabled,
    );
    assert.ok(fixture.data.chats.every((chat) => chat.archived));
    await page.locator('#close-lifecycle').click();
    assert.equal(await page.locator('#chats tr').count(), 0);
    assert.equal(await page.locator('#archive-filter').count(), 0);
    assert.equal(await page.locator('#bulk-unarchive').count(), 0);
    assert.equal(
      fixture.commands.filter((row) => row.action === 'manage-chats').length,
      1,
    );
    assert.equal(
      fixture.commands.filter((row) => row.action === 'send').length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('a rename and an archive take away what an earlier action said', async () => {
  const fixture = await openFixture();
  try {
    const page = await openRename(fixture);
    page.setDefaultTimeout(10000);
    await page.route('**/api/action', (route) =>
      route.request().postDataJSON().action === 'save-group'
        ? route.abort()
        : route.fallback(),
    );
    const notice = page.locator('#notice');
    const failEarlierAction = async () => {
      await page.locator('#group-name').fill('Synthetic family');
      await page.locator('#create-group').click();
      await notice
        .getByText(
          'Begäran kunde inte bekräftas. Uppdatera för att läsa aktuell status.',
          { exact: true },
        )
        .waitFor();
    };
    await page.locator('#close-rename').click();
    await failEarlierAction();
    await page.locator('#bulk-rename').click();
    await page.locator('#rename-work-item').selectOption('67890');
    await page.locator('#apply-rename').click();
    await page.locator('#undo-rename:enabled').waitFor();
    await page.locator('#close-rename').click();
    assert.equal(await notice.textContent(), '');
    assert.equal(await notice.isVisible(), false);

    await failEarlierAction();
    await page.locator('#bulk-archive').click();
    await page.locator('#apply-lifecycle').click();
    await page
      .locator('#lifecycle-status', { hasText: '2 klara av 2.' })
      .waitFor();
    await page.locator('#close-lifecycle').click();
    assert.equal(await notice.textContent(), '');
    assert.equal(await notice.isVisible(), false);
  } finally {
    await fixture.close();
  }
});

test('archive progress arrives before completion and archived chats stay hidden through overview, search and reload', async () => {
  const fixture = await openFixture();
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  let progress = null;
  try {
    const page = await fixture.browser.newPage();
    const chats = fixture.data.chats;
    await page.route('**/api/action', async (route) => {
      const request = route.request().postDataJSON();
      if (request.action === 'lifecycle-progress') {
        await route.fulfill({ json: progress });
      } else if (request.action === 'manage-chats') {
        started.resolve();
        await release.promise;
        chats.forEach((chat) => {
          chat.archived = true;
        });
        await route.fulfill({
          json: {
            results: chats.map(({ key, title }) => ({
              key,
              title,
              status: 'completed',
            })),
          },
        });
      } else await route.continue();
    });
    await page.goto(fixture.url);
    await page.locator('#chats tr').first().waitFor();
    await page
      .getByRole('button', { name: 'Markera alla', exact: true })
      .click();
    await page.locator('#bulk-archive').click();
    await page.locator('#apply-lifecycle').click();
    await started.promise;
    assert.equal(await page.locator('#apply-lifecycle').isDisabled(), true);
    progress = {
      results: chats.map(({ key, title }, index) => ({
        key,
        title,
        status: index === 0 ? 'completed' : 'running',
      })),
    };
    await page
      .locator('#lifecycle-status', { hasText: '1 av 2 behandlade. 1 klara.' })
      .waitFor();
    assert.equal(
      await page.locator('#lifecycle-progress').getAttribute('value'),
      '1',
    );
    assert.match(
      await page.locator('#lifecycle-targets').textContent(),
      /Arkiverad/,
    );
    assert.match(
      await page.locator('#lifecycle-targets').textContent(),
      /Pågår/,
    );
    release.resolve();
    await page.waitForFunction(
      () => !document.querySelector('#close-lifecycle').disabled,
    );
    await page.locator('#close-lifecycle').click();
    assert.equal(await page.locator('#chats tr').count(), 0);
    await page.waitForFunction(
      () => !document.querySelector('#new-chat').disabled,
    );
    await page
      .getByRole('button', { name: 'Visa alla konversationer', exact: true })
      .click();
    assert.equal(await page.locator('#chats tr').count(), 0);
    await page.locator('#search').fill('Synthetic');
    assert.equal(await page.locator('#chats tr').count(), 0);
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector('#connection').dataset.connected === 'true',
    );
    assert.equal(await page.locator('#chats tr').count(), 0);
    assert.equal(await page.locator('#metric-total').textContent(), '0');
    assert.equal(await page.locator('#bulk-archive').isDisabled(), true);
    assert.ok(chats.every((chat) => chat.archived));
    assert.equal(
      fixture.commands.some((request) => request.action === 'send'),
      false,
    );
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test('bulk deletion requires a fresh confirmation for the entire frozen selection', async () => {
  const fixture = await openFixture();
  try {
    const page = await openRename(fixture);
    await page.locator('#close-rename').click();
    await page.locator('#bulk-delete').click();
    assert.equal(await page.locator('#lifecycle-targets li').count(), 2);
    assert.equal(await page.locator('#apply-lifecycle').isDisabled(), true);
    await page.locator('#lifecycle-confirm').check();
    await page.locator('#close-lifecycle').click();
    assert.equal(
      fixture.commands.filter((row) => row.action === 'manage-chats').length,
      0,
    );
    await page.locator('#bulk-delete').click();
    assert.equal(await page.locator('#lifecycle-confirm').isChecked(), false);
    await page.locator('#lifecycle-confirm').check();
    await page.locator('#apply-lifecycle').click();
    await page.waitForFunction(
      () => !document.querySelector('#close-lifecycle').disabled,
    );
    assert.equal(fixture.data.chats.length, 0);
    const action = fixture.commands.find(
      (row) => row.action === 'manage-chats',
    );
    assert.equal(action.confirmDelete, true);
    assert.equal(action.targets.length, 2);
    await page.locator('#close-lifecycle').click();
    assert.equal(await page.locator('#bulk-delete').isDisabled(), true);
  } finally {
    await fixture.close();
  }
});
