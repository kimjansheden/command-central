import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

const FIRST = 'codex:50000000-0000-4000-8000-000000000001';
const FILE = {
  name: 'synthetic.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('synthetic file'),
};
const UNCONFIRMED =
  'Sändningens utfall är inte bekräftat. Uppdatera och kontrollera kvittona innan du skickar igen.';

/** Opens the dashboard; `hold` stops the matching requests until the function it returns is called, and then lets them on or aborts them. */
async function openPage(fixture) {
  const page = await fixture.browser.newPage({
    viewport: { width: 1500, height: 1000 },
  });
  page.setDefaultTimeout(10000);
  await page.goto(fixture.url);
  const reader = page.locator('#reader');
  return {
    page,
    reader,
    reply: reader.getByLabel('Svar till chatten', { exact: true }),
    send: reader.locator('#reader-send'),
    receipt: reader.locator('#reader-receipt'),
    effort: reader.getByLabel('Thinking effort för chatten', { exact: true }),
    files: reader.getByRole('list', { name: 'Bifogade filer' }),
    attach: () => reader.locator('#reader-files').setInputFiles(FILE),
    async open(title) {
      if (await reader.isVisible())
        await reader.getByRole('button', { name: 'Stäng' }).click();
      await page
        .getByRole('button', { name: `Läs ${title}`, exact: true })
        .click();
      await reader.getByRole('heading', { name: title }).waitFor();
      // The choice can be made once the chat's stored values are read.
      await reader
        .getByText('Behåll nuvarande (low)')
        .waitFor({ state: 'attached' });
    },
    async says(element, text) {
      await element.getByText(text, { exact: true }).waitFor();
    },
    async hold(matches, failed = false) {
      let release;
      const held = new Promise((resolve) => (release = resolve));
      await page.route('**/api/*', async (route) => {
        if (!matches(route.request())) return route.fallback();
        await held;
        return failed ? route.abort() : route.fallback();
      });
      return release;
    },
  };
}

const isUpload = (request) => request.url().endsWith('/api/attachments');
const isSend = (request) =>
  request.url().endsWith('/api/action') &&
  request.postDataJSON().action === 'send';
const sends = (fixture) =>
  fixture.commands.filter((request) => request.action === 'send');

test('a reply goes to the chat it was written in when another chat is opened during the upload', async () => {
  const fixture = await openFixture();
  try {
    const chat = await openPage(fixture);
    const release = await chat.hold(isUpload);
    await chat.open('Synthetic first task');
    await chat.reply.fill('Synthetic reply to the first');
    await chat.effort.selectOption('high');
    await chat.attach();
    await chat.send.click();
    await chat.says(chat.reader, 'Laddar upp fil 1 av 1…');

    await chat.open('Synthetic second task');
    assert.equal(await chat.reply.inputValue(), '');
    assert.equal(await chat.files.isVisible(), false);
    await chat.reply.fill('Synthetic draft to the second');
    await chat.effort.selectOption('high');
    // One request at a time: this reply waits for the one that is being sent.
    assert.equal(await chat.send.textContent(), 'Begäran pågår…');
    assert.equal(await chat.send.isDisabled(), true);

    release();
    await chat.says(chat.send, 'Skicka svar');
    assert.equal(sends(fixture).length, 1);
    const [sent] = sends(fixture);
    assert.deepEqual(sent.chatKeys, [FIRST]);
    assert.equal(sent.message, 'Synthetic reply to the first');
    assert.equal(sent.attachments.length, 1);
    assert.equal(sent.effort, 'high');
    assert.equal(
      await chat.reply.inputValue(),
      'Synthetic draft to the second',
    );
    assert.equal(await chat.receipt.textContent(), '');

    // What was sent is gone from its own chat, which shows the receipt.
    await chat.open('Synthetic first task');
    await chat.says(chat.receipt, 'Leveranskvitto: Inväntar kvitto');
    assert.equal(await chat.reply.inputValue(), '');
    assert.equal(await chat.files.isVisible(), false);
    assert.equal(await chat.effort.inputValue(), '');
    // The same choice made for the other chat's reply is still there.
    await chat.open('Synthetic second task');
    assert.equal(await chat.effort.inputValue(), 'high');
  } finally {
    await fixture.close();
  }
});

test('an accepted direct Codex reply stays with its files until delivery is confirmed', async () => {
  const fixture = await openFixture();
  fixture.data.sendOutcome = {
    status: 'sending',
    id: 'synthetic-native-receipt',
  };
  try {
    const chat = await openPage(fixture);
    await chat.open('Synthetic first task');
    await chat.reply.fill('Synthetic reply awaiting Codex history');
    await chat.attach();
    await chat.send.click();
    await chat.says(chat.receipt, 'Leveranskvitto: Skickar');
    assert.equal(
      await chat.reply.inputValue(),
      'Synthetic reply awaiting Codex history',
    );
    assert.equal(await chat.files.isVisible(), true);
    assert.equal(await chat.send.isDisabled(), true);

    fixture.data.receipts.at(-1).results[0].status = 'delivered';
    await chat.says(chat.receipt, 'Leveranskvitto: Levererat');
    assert.equal(await chat.reply.inputValue(), '');
    assert.equal(await chat.files.isVisible(), false);
    assert.equal(sends(fixture).length, 1);
  } finally {
    await fixture.close();
  }
});

test('an unsent reply and its files wait in their chat while others are read', async () => {
  const fixture = await openFixture();
  try {
    const chat = await openPage(fixture);
    await chat.open('Synthetic first task');
    await chat.reply.fill('Synthetic first draft');
    await chat.attach();
    await chat.open('Synthetic second task');
    assert.equal(await chat.reply.inputValue(), '');
    assert.equal(await chat.files.isVisible(), false);
    await chat.reply.fill('Synthetic second draft');

    await chat.open('Synthetic first task');
    assert.equal(await chat.reply.inputValue(), 'Synthetic first draft');
    await chat.files.getByText('synthetic.txt', { exact: false }).waitFor();
    assert.equal(await chat.send.isEnabled(), true);
    await chat.open('Synthetic second task');
    assert.equal(await chat.reply.inputValue(), 'Synthetic second draft');
    assert.equal(await chat.files.isVisible(), false);
  } finally {
    await fixture.close();
  }
});

test('a slow send leaves the chat that was opened meanwhile alone, and its failure waits in its own', async () => {
  const fixture = await openFixture();
  try {
    const chat = await openPage(fixture);
    const release = await chat.hold(isSend, true);
    await chat.open('Synthetic first task');
    await chat.reply.fill('Synthetic reply that fails');
    await chat.effort.selectOption('low');
    await chat.send.click();
    await chat.open('Synthetic second task');
    await chat.reply.fill('Synthetic reply to the second');
    await chat.effort.selectOption('high');

    release();
    await chat.says(chat.send, 'Skicka svar');
    assert.equal(await chat.receipt.textContent(), '');
    assert.equal(await chat.effort.inputValue(), 'high');

    await chat.open('Synthetic first task');
    await chat.says(chat.receipt, UNCONFIRMED);
    assert.equal(await chat.reply.inputValue(), 'Synthetic reply that fails');
    assert.equal(await chat.effort.inputValue(), 'low');
    await chat.reply.press('End');
    await chat.reply.press('!');
    assert.equal(await chat.receipt.textContent(), '');
  } finally {
    await fixture.close();
  }
});

test('a failed send and a failed upload stay beside the button while a working chat is read', async () => {
  const fixture = await openFixture();
  fixture.data.running = true;
  fixture.data.receipts.push({
    requestId: 'synthetic-earlier',
    results: [{ key: FIRST, status: 'pending' }],
  });
  const reads = () =>
    fixture.commands.filter((request) => request.action === 'conversation')
      .length;
  try {
    const chat = await openPage(fixture);
    const twoReads = async () => {
      const before = reads();
      while (reads() < before + 2) await chat.page.waitForTimeout(200);
    };
    await chat.open('Synthetic first task');
    await chat.says(chat.receipt, 'Leveranskvitto: Inväntar kvitto');
    (await chat.hold(isSend, true))();
    await chat.reply.fill('Synthetic reply that fails');
    await chat.send.click();
    await chat.says(chat.receipt, UNCONFIRMED);
    await twoReads();
    assert.equal(await chat.receipt.textContent(), UNCONFIRMED);

    (await chat.hold(isUpload, true))();
    await chat.attach();
    await chat.says(chat.receipt, 'Leveranskvitto: Inväntar kvitto');
    await chat.send.click();
    const notUploaded = 'Filerna kunde inte laddas upp. Inget skickades.';
    await chat.says(chat.receipt, notUploaded);
    await twoReads();
    assert.equal(await chat.receipt.textContent(), notUploaded);
    assert.equal(await chat.reply.inputValue(), 'Synthetic reply that fails');

    // Sent again, the reply is delivered as usual.
    await chat.page.unroute('**/api/*');
    await chat.send.click();
    // The earlier reply's receipt reads the same, so the emptied box is what shows this one's.
    await chat.page.waitForFunction(
      () => document.querySelector('#reader-reply').value === '',
    );
    await chat.says(chat.receipt, 'Leveranskvitto: Inväntar kvitto');
    assert.equal(sends(fixture).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a reply whose answer was lost is taken as sent when its receipt is read', async () => {
  const fixture = await openFixture();
  try {
    const chat = await openPage(fixture);
    await chat.page.route('**/api/action', async (route) => {
      if (!isSend(route.request())) return route.fallback();
      await route.fetch();
      return route.abort();
    });
    await chat.open('Synthetic first task');
    await chat.reply.fill('Synthetic reply');
    await chat.send.click();
    await chat.says(chat.receipt, 'Leveranskvitto: Inväntar kvitto');
    assert.equal(await chat.reply.inputValue(), '');
    assert.equal(sends(fixture).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a locked phone is told that its upload sent nothing, and is asked to unlock', async () => {
  const fixture = await openFixture();
  try {
    const chat = await openPage(fixture);
    await chat.page.route('**/api/attachments', (route) =>
      route.fulfill({ status: 423, json: { error: 'Synthetic lock' } }),
    );
    await chat.open('Synthetic first task');
    await chat.attach();
    await chat.send.click();
    await chat.says(chat.receipt, 'Telefonen var låst. Inget skickades.');
    await chat.page.locator('#pair-dialog[open]').waitFor();
    assert.equal(await chat.files.isVisible(), true);
    assert.equal(sends(fixture).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a reply and a message over the limit stay whole, say so and wait', async () => {
  const fixture = await openFixture();
  const long = 'x'.repeat(20_001);
  const tooLong = 'Meddelandet har 20 001 tecken. Korta det till högst 20 000.';
  try {
    const chat = await openPage(fixture);
    const { page } = chat;
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    const panel = {
      field: page.locator('#message'),
      line: page.locator('#message-limit'),
      send: page.locator('#send'),
    };
    const check = async ({ field, line, send }) => {
      await field.fill(long);
      await line.getByText(tooLong, { exact: true }).waitFor();
      assert.equal((await field.inputValue()).length, long.length);
      assert.equal(await send.isDisabled(), true);
      await field.fill('Synthetic message that fits');
      await line.getByText(tooLong).waitFor({ state: 'hidden' });
      assert.equal(await send.isDisabled(), false);
    };
    await check(panel);
    await chat.open('Synthetic first task');
    await check({ field: chat.reply, line: chat.receipt, send: chat.send });
  } finally {
    await fixture.close();
  }
});
