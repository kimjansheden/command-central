import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

const SESSION = '70000000-0000-4000-8000-000000000001';
const KEY = `claude-cli:${SESSION}`;

/** Adds an invented Claude Code session that Command Central started, with its own source row. */
function addStartedChat(data) {
  data.sources.push({ source: 'claude-cli', ok: true, readAtMs: 1000 });
  data.chats.push({
    key: KEY,
    source: 'claude-cli',
    nativeId: SESSION,
    cliSessionId: SESSION,
    title: 'Synthetic started task',
    project: 'Example project',
    status: 'idle',
    touchedAtMs: 3000,
    href: null,
  });
  data.conversations[KEY] = [
    { id: 'q', kind: 'user', text: 'Synthetic assignment', atMs: 1000 },
    { id: 'a', kind: 'assistant', text: 'Synthetic answer', atMs: 1001 },
  ];
}

test('a Claude chat started here opens in the reading view and is answered there', async () => {
  const fixture = await openFixture();
  addStartedChat(fixture.data);
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    const row = page.locator(`[data-chat-key="${KEY}"]`);
    assert.equal(
      await row.locator('.chat-project').textContent(),
      'Claude · Example project',
    );
    const copy = row.getByRole('button', { name: /^Kopiera id/ });
    assert.equal(await copy.getAttribute('data-copy-value'), SESSION);
    // Both kinds of Claude chat have their own source row, and one filter shows both.
    const sources = page.locator('#sources .source');
    assert.equal(await sources.filter({ hasText: 'Claude Code' }).count(), 1);
    await page.getByLabel('Källa', { exact: true }).selectOption('claude');
    assert.deepEqual(
      await page.locator('#chats .chat-title').allTextContents(),
      ['Synthetic second task', 'Synthetic started task'],
    );

    // The phone hides app links; this button is none and stays there.
    await page.evaluate(() => document.body.classList.add('remote'));
    const open = row.getByRole('button', {
      name: 'Öppna Synthetic started task',
      exact: true,
    });
    assert.equal(await open.isVisible(), true);
    await page.evaluate(() => document.body.classList.remove('remote'));
    await open.click();
    const reader = page.getByRole('dialog', { name: 'Synthetic started task' });
    await reader.getByText('Synthetic answer', { exact: true }).waitFor();
    assert.equal(
      await reader.locator('#reader-source').textContent(),
      'Claude · Example project',
    );
    assert.equal(await reader.locator('#reader-open').isDisabled(), true);

    const reply = reader.getByLabel('Svar till chatten', { exact: true });
    await reply.pressSequentially('See /rev');
    await reader.getByRole('option').first().click();
    assert.equal(await reply.inputValue(), 'See /synthetic-review ');
    await reply.fill('Synthetic reply');
    await reader
      .getByRole('button', { name: 'Skicka svar', exact: true })
      .click();
    await reader
      .getByText('Leveranskvitto: Inväntar kvitto', { exact: true })
      .waitFor();

    const sent = (action) =>
      fixture.commands.filter((request) => request.action === action);
    assert.deepEqual(sent('provider-skills'), [
      { action: 'provider-skills', provider: 'claude' },
    ]);
    assert.deepEqual(
      sent('send').map(({ chatKeys, message }) => ({ chatKeys, message })),
      [{ chatKeys: [KEY], message: 'Synthetic reply' }],
    );
    assert.deepEqual(sent('open'), []);
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('the Claude Code source has a row only when it has chats or cannot be read', async () => {
  const fixture = await openFixture();
  const source = { source: 'claude-cli', ok: true, readAtMs: 1000 };
  fixture.data.sources.push(source);
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    const row = page
      .locator('#sources .source')
      .filter({ hasText: 'Claude Code' });
    await page.goto(fixture.url);
    await page.locator('#sources .source').first().waitFor();
    assert.equal(await row.count(), 0);
    source.ok = false;
    await page.reload();
    await row.waitFor();
    assert.match(await row.textContent(), /Oläsbar/);
  } finally {
    await fixture.close();
  }
});
