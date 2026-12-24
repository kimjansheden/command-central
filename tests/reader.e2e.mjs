import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

test('the reading view pages a chat and sends a reply only on Skicka svar', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    await reader.waitFor();
    const messages = reader.getByRole('list', {
      name: 'Meddelanden och aktivitet',
    });
    await messages.getByText('Synthetic message 24', { exact: true }).waitFor();
    assert.equal(await messages.getByRole('listitem').count(), 20);
    assert.equal(
      await messages.getByText('Synthetic message 4', { exact: true }).count(),
      0,
    );

    await reader
      .getByRole('button', { name: 'Visa äldre meddelanden', exact: true })
      .click();
    await messages.getByText('Synthetic message 0', { exact: true }).waitFor();
    assert.equal(await messages.getByRole('listitem').count(), 25);
    assert.equal(
      await reader
        .getByRole('button', { name: 'Visa äldre meddelanden', exact: true })
        .isVisible(),
      false,
    );
    assert.deepEqual(
      fixture.commands
        .filter((request) => request.action === 'conversation')
        .map((request) => request.before ?? null),
      [null, 'o5'],
    );

    const reply = reader.getByLabel('Svar till chatten', { exact: true });
    // A slash lists the provider's skills; choosing one writes it the way that provider names a skill.
    const skills = reader.getByRole('listbox', {
      name: 'Skills för chattens provider',
    });
    await reply.pressSequentially('See /rev');
    // The list appears when the provider's skills have been read, so wait for it.
    await skills.getByRole('option').first().waitFor();
    assert.deepEqual(await skills.getByRole('option').allTextContents(), [
      '$synthetic-reviewReviews it',
    ]);
    await skills.getByRole('option').click();
    assert.equal(await reply.inputValue(), 'See $synthetic-review ');
    await skills.waitFor({ state: 'hidden' });
    assert.deepEqual(
      fixture.commands.filter(
        (request) => request.action === 'provider-skills',
      ),
      [{ action: 'provider-skills', provider: 'codex' }],
    );
    await reply.fill('Synthetic reply');
    await reply.press('Enter');
    assert.equal(
      fixture.commands.filter((request) => request.action === 'send').length,
      0,
    );
    await reader
      .getByRole('button', { name: 'Skicka svar', exact: true })
      .click();
    await reader
      .getByText('Leveranskvitto: Inväntar kvitto', { exact: true })
      .waitFor();
    const sent = fixture.commands.filter(
      (request) => request.action === 'send',
    );
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].chatKeys, [first]);
    assert.equal(sent[0].message, 'Synthetic reply');
    assert.equal(await reply.inputValue(), '');

    // A sleeping chat records the reply some seconds later and the bridge then confirms
    // delivery; the view follows the chat after a reply and shows both without a refresh.
    await page.waitForTimeout(4000);
    fixture.data.conversations[first].push({
      id: 'synthetic-reply',
      kind: 'user',
      text: 'Synthetic reply',
      atMs: 2000,
    });
    fixture.data.receipts.at(-1).results[0].status = 'delivered';
    await reader
      .getByText('Leveranskvitto: Levererat', { exact: true })
      .waitFor();
    await messages.getByText('Synthetic reply', { exact: true }).waitFor();
    assert.equal(await messages.getByRole('listitem').count(), 26);

    await reader.getByRole('button', { name: 'Stäng', exact: true }).click();
    await reader.waitFor({ state: 'hidden' });
    await page.reload();
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    await reader
      .getByText('Leveranskvitto: Levererat', { exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('the reading view groups agent activity and follows a running turn live', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  const conversation = fixture.data.conversations[first];
  conversation.splice(
    0,
    conversation.length,
    { id: 'q', kind: 'user', text: 'Synthetic question', atMs: 1000 },
    { id: 'r1', kind: 'reasoning', text: 'Planning the check', atMs: 1001 },
    {
      id: 'c1',
      kind: 'tool',
      text: 'npm test',
      atMs: 1002,
      tool: {
        name: 'Kommando',
        input: 'npm test',
        output: 'Synthetic output',
        status: 'completed',
      },
    },
    {
      id: 'e1',
      kind: 'tool',
      text: 'C:/example/a.ts',
      atMs: 1002,
      tool: {
        name: 'Edit',
        input: '{"file_path":"C:/example/a.ts"}',
        output: '',
        status: 'completed',
        diff: ' kept\n-removed\n+added one\n+added two',
      },
    },
  );
  fixture.data.running = true;
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    const list = reader.getByRole('list', {
      name: 'Meddelanden och aktivitet',
    });
    const live = reader.locator('#reader-live');
    await live.getByText('Edit: C:/example/a.ts', { exact: true }).waitFor();
    assert.equal(await live.getByText('Arbetar', { exact: true }).count(), 1);

    const group = list.locator('.reader-activity > details');
    await group
      .locator('summary')
      .getByText(/^Arbetade: 1 kommando, 1 filändring, 1 tankesteg/)
      .click();
    await list.getByText('Planning the check', { exact: true }).waitFor();
    await list.locator('.reader-tool summary').first().click();
    await list.getByText('Synthetic output', { exact: true }).waitFor();

    // An edit shows its icon, its line counts and its changes in place of raw arguments.
    const edit = list.locator('.reader-tool').nth(1);
    assert.equal(await edit.locator('summary .reader-icon-edit').count(), 1);
    assert.equal(
      await list
        .locator('.reader-tool')
        .first()
        .locator('summary .reader-icon-terminal')
        .count(),
      1,
    );
    assert.deepEqual(
      await edit.locator('summary .reader-diff-count').allTextContents(),
      ['+2', '−1'],
    );
    await edit.locator('summary').click();
    assert.deepEqual(
      await edit.locator('pre .reader-diff-add').allTextContents(),
      ['+added one', '+added two'],
    );
    assert.deepEqual(
      await edit.locator('pre .reader-diff-del').allTextContents(),
      ['-removed'],
    );
    assert.equal(await edit.getByText('Indata', { exact: true }).count(), 0);
    await edit.locator('summary').click();

    // The agent records a new step: the open panel shows it without a reload or a click.
    conversation.push({
      id: 'r2',
      kind: 'reasoning',
      text: 'Reading the results',
      atMs: 1003,
    });
    await live.getByText('Reading the results', { exact: true }).waitFor();
    await list.getByText('Reading the results', { exact: true }).waitFor();
    assert.equal(await group.evaluate((details) => details.open), true);
    assert.equal(
      await list
        .locator('.reader-tool')
        .first()
        .evaluate((details) => details.open),
      true,
    );

    // The turn ends with a reply: the status line goes away and polling stops.
    conversation.push({
      id: 'a',
      kind: 'assistant',
      text: 'Synthetic answer',
      atMs: 1004,
    });
    fixture.data.running = false;
    await list.getByText('Synthetic answer', { exact: true }).waitFor();
    await live.waitFor({ state: 'hidden' });
    const reads = fixture.commands.filter(
      (request) => request.action === 'conversation',
    ).length;
    await page.waitForTimeout(4000);
    assert.equal(
      fixture.commands.filter((request) => request.action === 'conversation')
        .length,
      reads,
    );
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('the reading view renders Markdown safely and sends attached files', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  try {
    fixture.data.conversations[first].push({
      id: 'synthetic-markdown',
      kind: 'assistant',
      text: '**Synthetic bold** and `code`\n\n- item\n\n<img src=x onerror="window.injected=1">\n\n| Principle | State of the synthetic work | Note |\n| --- | :-: | --: |\n| Count the work | Done from the synthetic log, with a long enough text to need room | A synthetic remark that also needs room |\n| Measure it | Done | None |',
      atMs: 3000,
    });
    const page = await fixture.browser.newPage({
      viewport: { width: 1200, height: 900 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    const bold = reader.locator('.reader-text strong', {
      hasText: 'Synthetic bold',
    });
    await bold.waitFor();
    assert.equal(await reader.locator('.reader-text li').count(), 1);
    assert.equal(await reader.locator('.reader-text img').count(), 0);
    assert.equal(await page.evaluate(() => window.injected), undefined);

    // On a narrow screen the reply buttons stand side by side inside the view.
    await page.setViewportSize({ width: 375, height: 812 });
    const attach = await reader.locator('#reader-attach').boundingBox();
    const send = await reader.locator('#reader-send').boundingBox();
    assert.ok(send.x >= attach.x + attach.width, 'the buttons do not overlap');
    assert.ok(
      send.x + send.width <= 375,
      `Skicka svar ends at ${send.x + send.width}px`,
    );
    assert.equal(Math.round(send.y), Math.round(attach.y));

    // A table keeps its columns there and scrolls sideways inside the message.
    const scroll = reader.locator('.reader-table');
    assert.deepEqual(
      await scroll
        .locator('tbody tr')
        .first()
        .locator('td')
        .evaluateAll((cells) =>
          cells.map((cell) => getComputedStyle(cell).textAlign),
        ),
      ['left', 'center', 'right'],
    );
    const header = scroll.locator('th').first();
    const before = await header.evaluate(
      (cell) => cell.getBoundingClientRect().width,
    );
    assert.ok(before >= 90, `the first column is ${before}px wide`);
    assert.ok(
      await scroll.evaluate((box) => box.scrollWidth > box.clientWidth),
      'the table scrolls sideways',
    );
    assert.ok(
      await reader
        .locator('.reader-messages')
        .evaluate((list) => list.scrollWidth <= list.clientWidth),
      'the message list itself does not scroll sideways',
    );
    // Dragging the edge of a header widens its column by the distance dragged.
    const handle = header.getByRole('separator');
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2);
    await page.mouse.up();
    const after = await header.evaluate(
      (cell) => cell.getBoundingClientRect().width,
    );
    assert.ok(Math.abs(after - before - 60) <= 2, `${before} -> ${after}`);
    await page.setViewportSize({ width: 1200, height: 900 });

    await reader.locator('#reader-files').setInputFiles({
      name: 'synthetic.png',
      mimeType: 'image/png',
      buffer: Buffer.from('synthetic-png-bytes'),
    });
    const chips = reader.getByRole('list', { name: 'Bifogade filer' });
    await chips.getByText('synthetic.png', { exact: false }).waitFor();
    await reader
      .getByRole('button', { name: 'Skicka svar', exact: true })
      .click();
    await reader
      .getByText('Leveranskvitto: Inväntar kvitto', { exact: true })
      .waitFor();
    const [sent] = fixture.commands.filter(
      (request) => request.action === 'send',
    );
    assert.equal(sent.message, '');
    assert.equal(sent.attachments.length, 1);

    fixture.data.receipts.at(-1).results[0].status = 'delivered';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await chips.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('the reading view shows attached images and images the agent shows', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  const folder = await mkdtemp(path.join(os.tmpdir(), 'central-image-test-'));
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const attached = path.join(folder, 'Attached shot.png');
  const shown = path.join(folder, 'agent-view.png');
  const viewed = path.join(folder, 'viewed.png');
  await Promise.all(
    [attached, shown, viewed].map((file) => writeFile(file, png)),
  );
  const conversation = fixture.data.conversations[first];
  conversation.splice(
    0,
    conversation.length,
    {
      id: 'u1',
      kind: 'user',
      text: `Från Synthetic sender\n\nBifogade filer, sparade på datorn:\n- ${attached} (1 kB)`,
      atMs: 1000,
    },
    {
      id: 'a1',
      kind: 'assistant',
      text: `Here is the result: ![agent view](${shown.replaceAll('\\', '/')})\n\nMissing: ${path.join(folder, 'gone.png')}`,
      atMs: 1001,
    },
    {
      id: 't1',
      kind: 'tool',
      text: viewed,
      atMs: 1002,
      tool: { name: 'Bild', input: viewed, output: '', status: 'completed' },
    },
  );
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 700, height: 900 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    const list = reader.getByRole('list', {
      name: 'Meddelanden och aktivitet',
    });
    await list
      .locator('.reader-message.user img[alt="Attached shot.png"]')
      .waitFor();
    await list
      .locator('.reader-message.assistant img[alt="agent-view.png"]')
      .waitFor();
    assert.equal(
      await list.locator('.reader-message.assistant .reader-text img').count(),
      0,
      'the Markdown image itself is not drawn as a broken picture',
    );
    await list
      .getByText('gone.png: Bilden kunde inte läsas, eller finns inte kvar.')
      .waitFor();
    assert.ok(
      await list
        .locator('.reader-message.user img')
        .evaluate((image) => image.naturalWidth === 1),
      'the picture decoded',
    );

    // A picture the agent viewed through a tool call appears when its call is opened.
    await list.locator('.reader-activity > details > summary').click();
    assert.equal(await list.locator('.reader-tool img').count(), 0);
    await list.locator('.reader-tool > summary').click();
    await list.locator('.reader-tool img[alt="viewed.png"]').waitFor();

    assert.deepEqual(
      fixture.commands
        .filter((request) => request.action === 'image')
        .map((request) => request.path)
        .sort(),
      [attached, path.join(folder, 'gone.png'), shown, viewed].sort(),
    );
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('a code block and a tool output are copied whole with their own button', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  const conversation = fixture.data.conversations[first];
  conversation.splice(
    0,
    conversation.length,
    { id: 'q', kind: 'user', text: 'Synthetic question', atMs: 1000 },
    {
      id: 'c1',
      kind: 'tool',
      text: 'npm test',
      atMs: 1001,
      tool: {
        name: 'Kommando',
        input: 'npm test',
        output: 'output one\noutput two',
        status: 'completed',
      },
    },
    {
      id: 'a',
      kind: 'assistant',
      text: 'Run this:\n\n```\nnpm test\nnpm run lint\n```\n\nThen a second block:\n\n```\nsecond block\n```',
      atMs: 1002,
    },
  );
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1200, height: 900 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => {
            window.copied.push(value);
          },
        },
      });
    });
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    const list = reader.getByRole('list', {
      name: 'Meddelanden och aktivitet',
    });
    const blocks = list.locator('.reader-text .copy-block');
    await blocks.first().waitFor();
    assert.equal(await blocks.count(), 2);

    // Each button copies exactly the text of its own block, with its line breaks.
    const button = blocks
      .first()
      .getByRole('button', { name: 'Kopiera', exact: true });
    await button.click();
    await blocks.first().getByRole('button', { name: 'Kopierat' }).waitFor();
    await blocks.nth(1).getByRole('button').click();
    assert.deepEqual(await page.evaluate(() => window.copied), [
      'npm test\nnpm run lint\n',
      'second block\n',
    ]);

    // A tool call's input and output each carry a button too.
    await list.locator('.reader-activity > details > summary').click();
    await list.locator('.reader-tool > summary').click();
    const tool = list.locator('.reader-tool .copy-block');
    assert.equal(await tool.count(), 2);
    await tool.nth(1).getByRole('button').click();
    assert.deepEqual(
      (await page.evaluate(() => window.copied)).at(-1),
      'output one\noutput two',
    );
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a text selection in the reading view is left alone while the chat keeps updating', async () => {
  const fixture = await openFixture();
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  const conversation = fixture.data.conversations[first];
  conversation.splice(
    0,
    conversation.length,
    { id: 'q', kind: 'user', text: 'Synthetic question', atMs: 1000 },
    { id: 'a', kind: 'assistant', text: 'Synthetic answer text', atMs: 1001 },
  );
  fixture.data.running = true;
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1200, height: 900 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    const list = reader.getByRole('list', {
      name: 'Meddelanden och aktivitet',
    });
    const live = reader.locator('#reader-live');
    await list.getByText('Synthetic answer text', { exact: true }).waitFor();

    // Select the answer, then let the chat add a step during the next live read.
    await page.evaluate(() => {
      const target = document.querySelector(
        '#reader-messages .assistant .reader-text p',
      );
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    conversation.push({
      id: 'r2',
      kind: 'reasoning',
      text: 'A step drawn after the selection',
      atMs: 1002,
    });
    const reads = fixture.commands.filter(
      (request) => request.action === 'conversation',
    ).length;
    // Wait for at least one more live read, then check the selection is intact and nothing was redrawn.
    for (let waited = 0; waited < 8000; waited += 250) {
      if (
        fixture.commands.filter((request) => request.action === 'conversation')
          .length > reads
      )
        break;
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(500);
    assert.equal(
      await page.evaluate(() => window.getSelection().toString()),
      'Synthetic answer text',
    );
    assert.equal(
      await live
        .getByText('A step drawn after the selection', { exact: true })
        .count(),
      0,
    );

    // Releasing the selection draws what arrived meanwhile.
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await live
      .getByText('A step drawn after the selection', { exact: true })
      .waitFor();
    await list.locator('.reader-activity').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a link that is no web or mail address is only its text', async () => {
  const fixture = await openFixture();
  try {
    fixture.data.conversations[
      'codex:50000000-0000-4000-8000-000000000001'
    ].push({
      id: 'synthetic-links',
      kind: 'assistant',
      text: 'See [the web](https://example.test/a), [mail](mailto:someone@example.test), [drive](C:/synthetic/one.ts:12), [rooted](/C:/synthetic/tv%C3%A5.md#L3), [relative](README.md), [file](file:///c:/synthetic.txt) and [script](javascript:window.injected=1).',
      atMs: 3000,
    });
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const message = page.locator('.reader-text').last();
    await message.getByText('See the web', { exact: false }).waitFor();
    assert.equal(
      (await message.textContent()).trim(),
      'See the web, mail, drive, rooted, relative, file and script.',
    );
    assert.deepEqual(
      await message
        .getByRole('link')
        .evaluateAll((links) =>
          links.map((link) => [link.getAttribute('href'), link.target]),
        ),
      [
        ['https://example.test/a', '_blank'],
        ['mailto:someone@example.test', '_blank'],
      ],
    );
    assert.deepEqual(
      await message
        .locator('[title]')
        .evaluateAll((texts) =>
          texts.map((element) => [element.textContent, element.title]),
        ),
      [
        ['drive', 'C:/synthetic/one.ts:12'],
        ['rooted', '/C:/synthetic/två.md#L3'],
        ['relative', 'README.md'],
        ['file', 'file:///c:/synthetic.txt'],
        ['script', 'javascript:window.injected=1'],
      ],
    );
    // A tap on such a text stays on the page.
    await message.getByText('relative', { exact: true }).click();
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(page.context().pages().length, 1);
  } finally {
    await fixture.close();
  }
});

test('a web link ends after its text, also when that text holds an address in angle brackets', async () => {
  const fixture = await openFixture();
  try {
    fixture.data.conversations[
      'codex:50000000-0000-4000-8000-000000000001'
    ].push({
      id: 'synthetic-nested-address',
      kind: 'assistant',
      text: '[see <src:reader.ts> now](https://example.test/x) after\n\nSynthetic next paragraph\n\n```\nsynthetic code\n```',
      atMs: 3000,
    });
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const message = page.locator('.reader-text').last();
    await message.getByText('Synthetic next paragraph').waitFor();
    assert.deepEqual(
      await message
        .locator('a')
        .evaluateAll((links) =>
          links.map((link) => [link.getAttribute('href'), link.textContent]),
        ),
      [['https://example.test/x', 'see src:reader.ts now']],
    );
    assert.equal(
      await message.locator('p').first().textContent(),
      'see src:reader.ts now after',
    );
    assert.equal(await message.locator('pre').count(), 1);
  } finally {
    await fixture.close();
  }
});

test('the skills asked for in a closed chat are not listed in the next one', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    const { promise: held, resolve: release } = Promise.withResolvers();
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().action === 'provider-skills')
        await held;
      await route.continue();
    });
    await page.goto(fixture.url);
    const reader = page.locator('#reader');
    const reply = reader.getByLabel('Svar till chatten', { exact: true });
    const skills = reader.locator('#reader-skills');
    const open = async (title) => {
      await page
        .getByRole('button', { name: `Läs ${title}`, exact: true })
        .click();
      await reader.getByRole('heading', { name: title }).waitFor();
    };
    const close = () =>
      reader.getByRole('button', { name: 'Stäng', exact: true }).click();
    // Both chats have a reply that ends in the same started name.
    await open('Synthetic second task');
    await reply.pressSequentially('Then /syn');
    await close();
    await open('Synthetic first task');
    await reply.pressSequentially('/syn');
    await close();
    await open('Synthetic second task');
    const answers = ['claude', 'codex'].map((provider) =>
      page.waitForResponse(
        (response) =>
          response.request().postDataJSON()?.provider === provider &&
          response.request().postDataJSON().action === 'provider-skills',
      ),
    );
    release();
    for (const answer of await Promise.all(answers)) await answer.finished();
    // The page has had its turn with both answers after two frames.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    assert.equal(await skills.isVisible(), false);
    assert.equal(await reply.inputValue(), 'Then /syn');

    // Typing on lists the open chat's own skills.
    await reply.press('End');
    await reply.pressSequentially('thetic-r');
    await skills.getByRole('option').first().click();
    assert.equal(await reply.inputValue(), 'Then /synthetic-review ');
  } finally {
    await fixture.close();
  }
});

test('an enlarged wide picture scrolls sideways in its own box', async () => {
  const fixture = await openFixture();
  try {
    fixture.data.conversations[
      'codex:50000000-0000-4000-8000-000000000001'
    ].push({
      id: 'synthetic-wide',
      kind: 'assistant',
      text: 'Synthetic wide picture `C:\\synthetic\\wide.png`',
      atMs: 3000,
    });
    const page = await fixture.browser.newPage({
      viewport: { width: 393, height: 851 },
    });
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    const data = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1600;
      canvas.height = 400;
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.route('**/api/action', (route) =>
      route.request().postDataJSON().action === 'image'
        ? route.fulfill({ json: { name: 'wide.png', mime: 'image/png', data } })
        : route.continue(),
    );
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const picture = page.getByRole('img', { name: 'wide.png', exact: true });
    const width = () =>
      picture.evaluate((image) => image.getBoundingClientRect().width);
    await picture.waitFor();
    assert.ok((await width()) < 393, 'the picture first fits the screen');
    await picture.click();
    assert.ok((await width()) >= 1600, `the picture is ${await width()}px`);
    assert.ok(
      await page
        .locator('.reader-image')
        .evaluate((box) => box.scrollWidth > box.clientWidth),
      'the picture scrolls sideways in its box',
    );
    assert.ok(
      await page
        .locator('.reader-messages')
        .evaluate((list) => list.scrollWidth <= list.clientWidth),
      'the message list does not scroll sideways',
    );
    await picture.click();
    assert.ok((await width()) < 393, 'a second click makes it small again');
  } finally {
    await fixture.close();
  }
});

test('a picture that could not be fetched is asked for again when the chat is opened again', async () => {
  const fixture = await openFixture();
  const text = 'Synthetic picture `C:\\synthetic\\shot.png`';
  try {
    fixture.data.conversations[
      'codex:50000000-0000-4000-8000-000000000001'
    ].push({
      id: 'synthetic-picture',
      kind: 'assistant',
      text,
      atMs: 3000,
    });
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    let connected = false;
    let asked = 0;
    await page.route('**/api/action', (route) => {
      if (route.request().postDataJSON().action !== 'image')
        return route.continue();
      asked += 1;
      return connected
        ? route.fulfill({
            json: {
              name: 'shot.png',
              mime: 'image/gif',
              data: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
            },
          })
        : route.abort();
    });
    await page.goto(fixture.url);
    const open = (title) =>
      page.getByRole('button', { name: `Läs ${title}`, exact: true }).click();
    const close = () => page.locator('#reader-close').click({ timeout: 10000 });
    const failure = page.getByText('shot.png: Bilden kunde inte hämtas.', {
      exact: true,
    });
    const picture = page.getByRole('img', { name: 'shot.png', exact: true });

    // The same chat, closed and opened again.
    await open('Synthetic first task');
    await failure.waitFor();
    await close();
    await open('Synthetic first task');
    await failure.waitFor();
    await page.waitForFunction(() =>
      document.querySelector('.reader-image[data-failed]'),
    );
    assert.equal(asked, 2);

    // Another chat in between, now with the connection back.
    await close();
    await open('Synthetic second task');
    await close();
    connected = true;
    await open('Synthetic first task');
    await picture.waitFor();
    assert.equal(await failure.count(), 0);
    assert.equal(asked, 3);

    // A picture that is shown is not asked for again.
    await close();
    await open('Synthetic first task');
    await picture.waitFor();
    assert.equal(asked, 3);
  } finally {
    await fixture.close();
  }
});

test('a working chat without messages keeps one status text', async () => {
  const fixture = await openFixture();
  fixture.data.running = true;
  try {
    const page = await fixture.browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic second task', exact: true })
      .click();
    const status = page.locator('#reader-status');
    await status
      .getByText('Inga meddelanden att visa ännu.', { exact: true })
      .waitFor();
    await status.evaluate((element) => {
      window.statusTexts = [];
      new MutationObserver(() =>
        window.statusTexts.push(element.textContent),
      ).observe(element, { childList: true });
    });
    const reads = () =>
      fixture.commands.filter((request) => request.action === 'conversation')
        .length;
    const before = reads();
    while (reads() < before + 2) await page.waitForTimeout(200);
    assert.deepEqual(
      [...new Set(await page.evaluate(() => window.statusTexts))],
      ['Inga meddelanden att visa ännu.'],
    );
  } finally {
    await fixture.close();
  }
});
