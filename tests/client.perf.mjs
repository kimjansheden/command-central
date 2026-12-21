import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';
import { report } from './perf/measure.mjs';

/**
 * Budgets for the dashboard with the reading view open on a running chat.
 * Time is driven by Playwright's clock, so a long session runs in seconds.
 */
const LIVE_INTERVAL_MS = 3000;
const TICKS = 200;
// Every 20th tick the agent records a step.
const STEP_EVERY = 20;
// A new step adds one list entry or rebuilds the activity group it joins.
const MAX_ENTRIES_CHANGED_PER_STEP = 2;
// The document grows only with the steps shown: a step is a handful of elements.
const DOM_NODES_PER_STEP = 20;
// Script memory stays flat apart from the items it holds.
const HEAP_GROWTH_BYTES = 4 * 1024 * 1024;

const FIRST = 'codex:50000000-0000-4000-8000-000000000001';

/** Elements in the document and the script heap after a collection. */
async function metrics(page, cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics: values } = await cdp.send('Performance.getMetrics');
  return {
    nodes: await page.evaluate(() => document.querySelectorAll('*').length),
    heap: values.find((metric) => metric.name === 'JSHeapUsedSize')?.value,
  };
}

function conversationReads(fixture) {
  return fixture.commands.filter(
    (request) => request.action === 'conversation',
  );
}

async function setHidden(page, hidden) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => value,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (value ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('an open reading view follows a running chat with small, bounded work', async () => {
  const fixture = await openFixture();
  const conversation = fixture.data.conversations[FIRST];
  fixture.data.running = true;
  try {
    const page = await fixture.browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.clock.install();
    await page.goto(fixture.url);
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const list = page.locator('#reader-messages');
    await list.getByText('Synthetic message 24', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.changedEntries = 0;
      new MutationObserver((records) => {
        for (const record of records)
          window.changedEntries +=
            record.addedNodes.length + record.removedNodes.length;
      }).observe(document.querySelector('#reader-messages'), {
        childList: true,
      });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const start = await metrics(page, cdp);
    const readsBefore = conversationReads(fixture).length;

    let steps = 0;
    let quietChanges = 0;
    let busiestStep = 0;
    for (let tick = 1; tick <= TICKS; tick += 1) {
      const step = tick % STEP_EVERY === 0;
      if (step) {
        steps += 1;
        conversation.push({
          id: `step-${tick}`,
          kind: 'tool',
          text: `Synthetic step ${tick}`,
          atMs: 2000 + tick,
          tool: {
            name: 'Kommando',
            input: `echo ${tick}`,
            output: 'ok',
            status: 'completed',
          },
        });
      }
      const before = await page.evaluate(() => window.changedEntries);
      const read = page.waitForResponse((response) =>
        response.url().endsWith('/api/action'),
      );
      await page.clock.runFor(LIVE_INTERVAL_MS);
      await read;
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const changed =
        (await page.evaluate(() => window.changedEntries)) - before;
      if (step) busiestStep = Math.max(busiestStep, changed);
      else quietChanges += changed;
    }
    await list
      .getByText(`Synthetic step ${TICKS}`)
      .waitFor({ state: 'attached' });
    const end = await metrics(page, cdp);
    const reads = conversationReads(fixture).slice(readsBefore);

    console.log(
      `Reading view over ${TICKS} live ticks with ${steps} new steps`,
    );
    report('list changes on ticks without news', quietChanges, 1, 'nodes');
    report(
      'list changes per new step',
      busiestStep,
      MAX_ENTRIES_CHANGED_PER_STEP,
      'nodes',
    );
    report(
      'DOM growth',
      end.nodes - start.nodes,
      steps * DOM_NODES_PER_STEP,
      'elements',
    );
    report(
      'script heap growth',
      Math.max(0, end.heap - start.heap),
      HEAP_GROWTH_BYTES,
      'bytes',
    );
    assert.ok(
      reads.length >= TICKS && reads.every((request) => request.after),
      'Every live tick asks only for changes',
    );
    assert.equal(quietChanges, 0, 'A tick without news leaves the list alone');
    assert.ok(busiestStep <= MAX_ENTRIES_CHANGED_PER_STEP);
    assert.ok(end.nodes - start.nodes <= steps * DOM_NODES_PER_STEP);
    assert.ok(end.heap - start.heap <= HEAP_GROWTH_BYTES);

    // A hidden page makes no requests at all, and catches up once shown.
    const hiddenFrom = fixture.commands.length;
    await setHidden(page, true);
    await page.clock.runFor(120_000);
    assert.equal(fixture.commands.length, hiddenFrom, 'A hidden page is quiet');
    const caughtUp = page.waitForResponse((response) =>
      response.url().endsWith('/api/action'),
    );
    await setHidden(page, false);
    await caughtUp;
    assert.ok(conversationReads(fixture).at(-1)?.after);

    // When the turn ends, live reads stop; only the 30-second refresh remains.
    fixture.data.running = false;
    await page.clock.runFor(LIVE_INTERVAL_MS);
    await page.locator('#reader-live').waitFor({ state: 'hidden' });
    const finishedFrom = conversationReads(fixture).length;
    await page.clock.runFor(60_000);
    const finished = conversationReads(fixture).slice(finishedFrom);
    assert.ok(finished.length <= 2, 'At most the two dashboard refreshes');
    assert.ok(finished.every((request) => !request.after));

    // A closed view reads nothing, even for a running chat.
    fixture.data.running = true;
    await page.getByRole('button', { name: 'Stäng', exact: true }).click();
    // Let a read sent before the view closed reach the server first.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const closedFrom = conversationReads(fixture).length;
    await page.clock.runFor(60_000);
    assert.equal(conversationReads(fixture).length, closedFrom);
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});
