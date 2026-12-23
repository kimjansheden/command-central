import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

const LOCKED = {
  fingerprint: 'ab12-cd34',
  approved: true,
  titans: 1,
  unlockedUntilMs: null,
  canRegisterTitan: false,
};
const refused = (error) => ({ status: 401, value: { error } });

/**
 * Stands in for the app's plugin. A call is answered by the entry for its path or action in
 * `window.app.answers`, else by the fixture's server. The answer `silent` never comes, so the call
 * ends as in the app: when its own time limit has passed.
 */
function installApp() {
  const app = { answers: {}, calls: [], installs: 0 };
  window.app = app;
  const plugin = {
    async request({ method, path, headers, body, timeoutMs }) {
      const key = path === 'api/action' ? JSON.parse(body).action : path;
      app.calls.push({ key, timeoutMs });
      const answer = app.answers[key] ?? app.answers.everything;
      if (answer === 'silent')
        return new Promise((_, reject) => {
          if (timeoutMs) setTimeout(() => reject(new Error()), timeoutMs);
        });
      if (answer)
        return { status: answer.status, body: JSON.stringify(answer.value) };
      const response = await fetch(path, {
        method,
        headers,
        body: method === 'GET' ? undefined : body,
      });
      const text = await response.text();
      return {
        status: response.status,
        body:
          key === 'api/health'
            ? JSON.stringify({ ...JSON.parse(text), remote: true })
            : text,
      };
    },
    checkUpdate: () =>
      Promise.resolve({
        available: true,
        versionName: '1.2.3',
        installed: '1.2.2',
      }),
    installUpdate: () => new Promise(() => undefined),
    getCredential: () => Promise.reject({ code: 'CANCELLED' }),
  };
  window.Capacitor = { Plugins: { CommandCentral: plugin } };
}

/** Opens the page with a clock that the test can move, inside the app unless `app` is false. */
async function open(fixture, { app = true, answers = {} } = {}) {
  const page = await fixture.browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(10000);
  await page.clock.install();
  if (app) {
    await page.addInitScript(installApp);
    await page.addInitScript((given) => {
      window.app.answers = given;
    }, answers);
  }
  await page.goto(fixture.url);
  return page;
}

const answer = (page, answers) =>
  page.evaluate((given) => {
    window.app.answers = given;
  }, answers);

const count = (page, key) =>
  page.evaluate(
    (wanted) => window.app.calls.filter((call) => call.key === wanted).length,
    key,
  );

/** Lets the page refresh by itself, as every 30 seconds, until the entrance has answered for `key`. */
async function refreshes(page, key, afterMs = 30_000) {
  const before = await count(page, key);
  await page.clock.fastForward(afterMs);
  await page.waitForFunction(
    ([wanted, seen]) =>
      window.app.calls.filter((call) => call.key === wanted).length > seen,
    [key, before],
  );
  // The answers are at hand, so what they lead to is drawn by the next task.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

const firstChat = (page) => page.getByText('Synthetic first task').first();
const failure = (page) =>
  page.locator('#notice').getByText('Kunde inte uppdatera.');
const back = (page) => page.evaluate(() => window.commandCentralBack());
const isOpen = (page, selector) =>
  page.locator(selector).evaluate((dialog) => dialog.open);

test('a list read that is never answered ends, and the next refresh works', async (t) => {
  const fixture = await openFixture();
  try {
    await t.test('in the app', async () => {
      const page = await open(fixture);
      await firstChat(page).waitFor();
      await answer(page, { 'api/snapshot': 'silent' });
      await page.locator('#refresh').click();
      await page.clock.fastForward(29_000);
      assert.equal(await failure(page).isVisible(), false);
      await page.clock.fastForward(1_500);
      await failure(page).waitFor();
      await answer(page, {});
      await page.locator('#refresh').click();
      await failure(page).waitFor({ state: 'hidden' });
      await page.close();
    });

    await t.test('in a browser', async () => {
      const page = await fixture.browser.newPage();
      page.setDefaultTimeout(10000);
      await page.clock.install();
      // The browser's own timer for this follows no test clock.
      await page.addInitScript(() => {
        AbortSignal.timeout = (ms) => {
          const controller = new AbortController();
          setTimeout(() => controller.abort(), ms);
          return controller.signal;
        };
      });
      await page.goto(fixture.url);
      await firstChat(page).waitFor();
      await page.route('**/api/snapshot', () => undefined);
      await page.locator('#refresh').click();
      await page.clock.fastForward(30_500);
      await failure(page).waitFor();
      await page.unroute('**/api/snapshot');
      await page.locator('#refresh').click();
      await failure(page).waitFor({ state: 'hidden' });
    });
  } finally {
    await fixture.close();
  }
});

test('reads have a time limit in the app, and what changes something has none', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture);
    await firstChat(page).waitFor();
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    await page.getByText('Synthetic message 24').waitFor();
    await page.locator('#reader-reply').fill('Synthetic reply');
    await page.locator('#reader-send').click();
    await page.waitForFunction(() =>
      window.app.calls.some((call) => call.key === 'send'),
    );
    await page.locator('#reader-close').click();
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page.waitForFunction(() =>
      window.app.calls.some((call) => call.key === 'provider-models'),
    );
    const limits = Object.fromEntries(
      (await page.evaluate(() => window.app.calls)).map((call) => [
        call.key,
        call.timeoutMs,
      ]),
    );
    assert.equal(limits['api/snapshot'], 30_000);
    assert.equal(limits['api/health'], 30_000);
    assert.equal(limits.conversation, 30_000);
    assert.equal(limits['provider-models'], 60_000);
    assert.equal(limits.send, undefined);
  } finally {
    await fixture.close();
  }
});

test('a wrong clock is told as such, and the dialog closes when the clocks agree again', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture, {
      answers: {
        'api/snapshot': refused('Not signed'),
        'api/session': refused('Not signed'),
      },
    });
    const dialog = page.locator('#pair-dialog');
    await dialog.getByText('Klockorna går olika').waitFor();
    await dialog.getByText('Telefonen är fortfarande kopplad').waitFor();
    assert.equal(await dialog.locator('button:visible').count(), 0);
    await answer(page, {});
    await refreshes(page, 'api/snapshot');
    await firstChat(page).waitFor();
    await dialog.waitFor({ state: 'hidden' });
  } finally {
    await fixture.close();
  }
});

test('a refresh leaves a half-typed code and the message about a failed login alone', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture, {
      answers: {
        'api/snapshot': refused('Not paired'),
        'api/session': refused('Not paired'),
      },
    });
    const title = page.locator('#pair-title');
    await page.locator('#pair-code').fill('0123abcd');
    await refreshes(page, 'api/session');
    assert.equal(await page.locator('#pair-code').inputValue(), '0123abcd');

    // Another step is drawn as before.
    const locked = {
      'api/snapshot': { status: 423, value: { error: 'Locked' } },
      'api/session': { status: 200, value: LOCKED },
      'api/titan/login/options': { status: 200, value: {} },
    };
    await answer(page, locked);
    await refreshes(page, 'api/session');
    await title.getByText('Lås upp med Titan').waitFor();
    await page.locator('#titan-action').click();
    const message = page.locator('#pair-status').getByText('avbröts det');
    await message.waitFor();
    await refreshes(page, 'api/session');
    assert.equal(await message.isVisible(), true);

    // The offer of a spare key waits for the user although the list can be read again.
    await page.evaluate(() => {
      window.Capacitor.Plugins.CommandCentral.getCredential = () =>
        Promise.resolve({ responseJson: '{}' });
    });
    await answer(page, {
      'api/titan/login/options': { status: 200, value: {} },
      'api/titan/login': {
        status: 200,
        value: {
          ...LOCKED,
          unlockedUntilMs: 9_999_999_999_999,
          canRegisterTitan: true,
        },
      },
    });
    await page.locator('#titan-action').click();
    await title.getByText('Lägg till en reservnyckel').waitFor();
    await refreshes(page, 'api/snapshot');
    await firstChat(page).waitFor();
    assert.equal(await isOpen(page, '#pair-dialog'), true);
    await page.getByRole('button', { name: 'Inte nu' }).click();
    assert.equal(await isOpen(page, '#pair-dialog'), false);
  } finally {
    await fixture.close();
  }
});

test('a phone whose clock is wrong is told so when it is paired', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture, {
      answers: {
        'api/snapshot': refused('Not paired'),
        'api/session': refused('Not paired'),
        'api/pair': refused('Not signed'),
      },
    });
    await page.evaluate(() => {
      window.Capacitor.Plugins.CommandCentral.publicKey = () =>
        Promise.resolve({ publicKey: 'synthetic' });
    });
    await page.locator('#pair-code').fill('a'.repeat(48));
    await page.locator('#pair-submit').click();
    await page
      .locator('#pair-status')
      .getByText('Telefonens och datorns klockor skiljer sig för mycket.')
      .waitFor();
  } finally {
    await fixture.close();
  }
});

test('the back button closes the dialog opened last, and only then leaves the app', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture);
    await firstChat(page).waitFor();
    assert.equal(await back(page), false);

    // The reading view comes first in the document, so the order on the page does not decide.
    await page.evaluate(() =>
      document.querySelector('#devices-dialog').showModal(),
    );
    await page.evaluate(() => document.querySelector('#reader').showModal());
    assert.equal(await back(page), true);
    assert.equal(await isOpen(page, '#reader'), false);
    assert.equal(await isOpen(page, '#devices-dialog'), true);
    assert.equal(await back(page), true);
    assert.equal(await back(page), false);

    // Archiving that is under way keeps its dialog, as with Escape.
    await answer(page, { 'manage-chats': 'silent' });
    await page
      .getByRole('checkbox', { name: 'Markera Synthetic first task' })
      .check();
    await page.getByRole('button', { name: 'Arkivera markerade…' }).click();
    await page.locator('#apply-lifecycle').click();
    assert.equal(await back(page), true);
    assert.equal(await isOpen(page, '#lifecycle-dialog'), true);
    await page.reload();

    // Access is needed whatever is open behind it.
    await firstChat(page).waitFor();
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    await answer(page, {
      'api/snapshot': refused('Not paired'),
      'api/session': refused('Not paired'),
    });
    await refreshes(page, 'api/session');
    assert.equal(await back(page), false);
    assert.equal(await isOpen(page, '#pair-dialog'), true);
    assert.equal(await isOpen(page, '#reader'), true);
  } finally {
    await fixture.close();
  }
});

test('an update that is being downloaded is not offered again', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture);
    const text = page.locator('#app-update-text');
    await text.getByText('Version 1.2.3 av appen finns').waitFor();
    // A check that is already under way when the download starts, and the ones that come during it.
    await page.evaluate(() => {
      window.Capacitor.Plugins.CommandCentral.checkUpdate = () =>
        new Promise((resolve) => (window.app.offer = resolve));
    });
    await page.clock.fastForward(61_000);
    await page.waitForFunction(() => window.app.offer);
    await page.getByRole('button', { name: 'Installera', exact: true }).click();
    await page.evaluate(() =>
      window.app.offer({
        available: true,
        versionName: '1.2.3',
        installed: '1.2.2',
      }),
    );
    await page.evaluate(() => {
      delete window.app.offer;
    });
    await refreshes(page, 'api/snapshot', 61_000);
    assert.equal(
      await text.textContent(),
      'Laddar ner och kontrollerar den nya versionen…',
    );
    assert.equal(await page.evaluate(() => 'offer' in window.app), false);
  } finally {
    await fixture.close();
  }
});

test('the app has the phone’s layout before the computer has answered', async () => {
  const fixture = await openFixture();
  try {
    const page = await open(fixture, {
      answers: { everything: { status: 502, value: {} } },
    });
    await failure(page).waitFor();
    assert.equal(await page.locator('#open-settings').isVisible(), false);
    assert.equal(
      await page.locator('[data-workspace="orders"]').isVisible(),
      false,
    );
    assert.equal(await page.getByText('Dataplats').isVisible(), false);
  } finally {
    await fixture.close();
  }
});
