import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixture } from './browserFixture.mjs';

test('thinking can be chosen before a Gemini model and submitted with the declared provider default', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page.getByLabel('Provider', { exact: true }).selectOption('gemini');
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('low');
    assert.equal(
      await page.getByLabel('Modell', { exact: true }).inputValue(),
      '',
    );
    await page
      .getByText('low används med standardmodellen Synthetic model.', {
        exact: true,
      })
      .waitFor();
    await page
      .getByLabel('Projektmapp', { exact: true })
      .fill('C:/Synthetic/project');
    await page
      .getByLabel('Första meddelandet', { exact: true })
      .fill('Synthetic Gemini assignment');
    await page
      .getByRole('button', { name: 'Skapa chatt', exact: true })
      .click();
    await page
      .getByText('Chatten har skapats hos vald provider.', { exact: true })
      .waitFor();
    const created = fixture.commands.find(
      (request) => request.action === 'create-chat',
    );
    assert.equal(created.provider, 'gemini');
    assert.equal(created.model, undefined);
    assert.equal(created.effort, 'low');
  } finally {
    await fixture.close();
  }
});

test('compatible model switches preserve effort and incompatible choices explain the conflict without clearing either field', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('high');
    await page
      .getByLabel('Modell', { exact: true })
      .selectOption('synthetic-claude-alternate');
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      'high',
    );
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('low');
    assert.equal(
      await page.getByLabel('Modell', { exact: true }).inputValue(),
      'synthetic-claude-alternate',
    );
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      'low',
    );
    await page
      .getByText(
        'Synthetic alternate model stöder inte low. Välj en kompatibel modell eller en annan nivå.',
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: 'Skapa chatt', exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByLabel('Modell', { exact: true })
      .selectOption('synthetic-claude');
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      'low',
    );
    assert.equal(
      await page
        .getByRole('button', { name: 'Skapa chatt', exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(
      fixture.commands.filter((request) => request.action === 'create-chat')
        .length,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test('an unresolved default blocks effort-only creation and project changes refresh the default without discarding effort', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page.getByLabel('Provider', { exact: true }).selectOption('codex');
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('low');
    await page
      .getByText(
        'Standardmodellen kunde inte fastställas. Välj en kompatibel modell eller providerns standardnivå.',
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: 'Skapa chatt', exact: true })
        .isDisabled(),
      true,
    );
    await page.getByLabel('Provider', { exact: true }).selectOption('gemini');
    await page
      .getByLabel('Modell', { exact: true })
      .locator('option[value="synthetic-gemini"]')
      .waitFor({ state: 'attached' });
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      'low',
    );
    await page
      .getByLabel('Projektmapp', { exact: true })
      .fill('C:/Synthetic/alternate-project');
    await page.getByLabel('Första meddelandet', { exact: true }).focus();
    await page
      .getByText(
        'Synthetic alternate model stöder inte low. Välj en kompatibel modell eller en annan nivå.',
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page.getByLabel('Modell', { exact: true }).inputValue(),
      '',
    );
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      'low',
    );
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('medium');
    await page
      .getByText(
        'medium används med standardmodellen Synthetic alternate model.',
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: 'Skapa chatt', exact: true })
        .isEnabled(),
      true,
    );
    assert.ok(
      fixture.commands.some(
        (request) =>
          request.action === 'provider-models' &&
          request.folder === 'C:/Synthetic/alternate-project',
      ),
    );
  } finally {
    await fixture.close();
  }
});

test('Daybreak is offered for Codex, needs a model that has it, and is sent with the new chat', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    const provider = page.getByLabel('Provider', { exact: true });
    const model = page.getByLabel('Modell', { exact: true });
    const daybreak = page.getByLabel('Daybreak', { exact: true });
    const submit = page.getByRole('button', {
      name: 'Skapa chatt',
      exact: true,
    });
    const listed = (id) =>
      model.locator(`option[value="${id}"]`).waitFor({ state: 'attached' });
    await listed('synthetic-claude');
    assert.equal(await daybreak.isVisible(), false);
    await provider.selectOption('codex');
    await listed('synthetic-codex');
    assert.deepEqual(await daybreak.locator('option').allTextContents(), [
      'Providerns standard',
      'På',
      'Av',
    ]);

    // Either list can be used first; what does not fit is explained and not cleared.
    await daybreak.selectOption('På');
    await page
      .getByText('Välj en modell som har Daybreak.', { exact: true })
      .waitFor();
    assert.equal(await submit.isDisabled(), true);
    assert.deepEqual(
      await model
        .locator('option:disabled')
        .evaluateAll((options) => options.map((option) => option.value)),
      ['synthetic-codex-automatic', 'synthetic-codex-alternate'],
    );
    assert.deepEqual(await model.locator('option').allTextContents(), [
      'Providerns standard',
      'Synthetic model',
      'Synthetic automatic model (saknar Daybreak)',
      'Synthetic alternate model (saknar Daybreak)',
    ]);
    await daybreak.selectOption('');
    await model.selectOption('synthetic-codex-alternate');
    await daybreak.selectOption('På');
    await page
      .getByText(
        'Synthetic alternate model har inte Daybreak. Välj en annan modell eller stäng av Daybreak.',
        { exact: true },
      )
      .waitFor();
    assert.equal(await submit.isDisabled(), true);
    await model.selectOption('synthetic-codex');
    assert.equal(await daybreak.inputValue(), 'on');
    assert.equal(await submit.isEnabled(), true);

    // Nothing can be changed while the models are read again. When that fails, the models read before
    // and the choice made among them still stand.
    const { promise: answered, resolve: answer } = Promise.withResolvers();
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().action !== 'provider-models')
        return route.continue();
      await answered;
      await route.abort('failed');
    });
    const reopen = async () => {
      await page.getByRole('button', { name: 'Avbryt', exact: true }).click();
      await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    };
    await reopen();
    await page.getByText('Hämtar modeller…', { exact: true }).waitFor();
    assert.equal(await daybreak.isDisabled(), true);
    answer();
    await page.getByText(/^Modellkatalogen kunde inte hämtas igen/).waitFor();
    assert.equal(await daybreak.isEnabled(), true);
    assert.equal(await daybreak.inputValue(), 'on');
    assert.equal(await model.inputValue(), 'synthetic-codex');
    assert.equal(await model.locator('option').count(), 4);
    assert.equal(await submit.isEnabled(), true);
    await page.unroute('**/api/action');
    await reopen();
    await page.getByText(/^Synthetic provider catalog/).waitFor();
    assert.equal(await model.inputValue(), 'synthetic-codex');
    assert.equal(await daybreak.inputValue(), 'on');
    assert.equal(await submit.isEnabled(), true);

    // Another provider has no such choice, so none is kept or sent.
    await provider.selectOption('claude');
    await listed('synthetic-claude');
    assert.equal(await daybreak.isVisible(), false);
    assert.equal(await daybreak.inputValue(), '');
    await provider.selectOption('codex');
    await listed('synthetic-codex');
    await model.selectOption('synthetic-codex');
    await daybreak.selectOption('På');
    await page
      .getByLabel('Projektmapp', { exact: true })
      .fill('C:/Synthetic/project');
    await page
      .getByLabel('Första meddelandet', { exact: true })
      .fill('Synthetic assignment');
    await submit.click();
    await page
      .getByText('Chatten har skapats hos vald provider.', { exact: true })
      .waitFor();
    const [created] = fixture.commands.filter(
      (request) => request.action === 'create-chat',
    );
    assert.equal(created.model, 'synthetic-codex');
    assert.equal(created.daybreak, true);
  } finally {
    await fixture.close();
  }
});

test('a folder must be a full path, and a refused start says why and keeps the form', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    const open = page.getByRole('button', { name: 'Ny chatt', exact: true });
    await open.click();
    const dialog = page.locator('#create-dialog');
    const folder = dialog.getByLabel('Projektmapp', { exact: true });
    const prompt = dialog.getByLabel('Första meddelandet', { exact: true });
    const submit = dialog.getByRole('button', {
      name: 'Skapa chatt',
      exact: true,
    });
    const creations = () =>
      fixture.commands.filter(({ action }) => action === 'create-chat');
    await folder.fill('Synthetic project');
    await prompt.fill('Synthetic assignment');
    // The models are read without a folder that the server would refuse.
    await dialog.getByText(/^Synthetic provider catalog/).waitFor();
    await submit.click();
    const wrongFolder = dialog.getByText(/^Ange hela sökvägen/);
    await wrongFolder.waitFor();
    assert.equal(creations().length, 0);

    fixture.data.startRefusal = 'Syntetiskt skäl.';
    await folder.fill('C:/Synthetic/project');
    assert.equal(await wrongFolder.isVisible(), false);
    await submit.click();
    await page.getByText('Syntetiskt skäl.', { exact: true }).waitFor();
    assert.equal(creations().length, 1);
    await open.click();
    assert.equal(await prompt.inputValue(), 'Synthetic assignment');
  } finally {
    await fixture.close();
  }
});

test('provider catalogs control model efforts, a native picker fills the folder, and an unnamed chat can be submitted', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.addInitScript(() => {
      window.commandCentral = {
        chooseFolder: async () => 'C:/Synthetic/chosen-project',
      };
    });
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page
      .getByLabel('Modell', { exact: true })
      .locator('option[value="synthetic-claude"]')
      .waitFor({ state: 'attached' });
    await page
      .getByLabel('Modell', { exact: true })
      .selectOption('synthetic-claude');
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('high');
    await page.getByLabel('Provider', { exact: true }).selectOption('codex');
    await page
      .getByLabel('Modell', { exact: true })
      .locator('option[value="synthetic-codex"]')
      .waitFor({ state: 'attached' });
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      'high',
    );
    await page
      .getByLabel('Modell', { exact: true })
      .selectOption('synthetic-codex');
    await page
      .getByLabel('Thinking effort', { exact: true })
      .selectOption('low');
    await page.getByLabel('Thinking effort', { exact: true }).selectOption('');
    await page
      .getByLabel('Modell', { exact: true })
      .selectOption('synthetic-codex-automatic');
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).isDisabled(),
      false,
    );
    assert.equal(
      await page.getByLabel('Thinking effort', { exact: true }).inputValue(),
      '',
    );
    await page
      .getByRole('button', { name: 'Välj projektmapp…', exact: true })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector('#new-folder').value ===
        'C:/Synthetic/chosen-project',
    );
    assert.equal(
      await page
        .getByLabel('Chattnamn (valfritt)', { exact: true })
        .inputValue(),
      '',
    );
    await page
      .getByLabel('Första meddelandet', { exact: true })
      .fill('Synthetic assignment');
    await page
      .getByRole('button', { name: 'Skapa chatt', exact: true })
      .click();
    await page
      .getByText('Chatten har skapats hos vald provider.', { exact: true })
      .waitFor();
    const created = fixture.commands.filter(
      (request) => request.action === 'create-chat',
    );
    assert.equal(created.length, 1);
    assert.equal(created[0].title, undefined);
    assert.equal(created[0].folder, 'C:/Synthetic/chosen-project');
    assert.equal(created[0].model, 'synthetic-codex-automatic');
    assert.equal(created[0].effort, undefined);
    assert.ok(fixture.commands.every((request) => request.action !== 'send'));
  } finally {
    await fixture.close();
  }
});

test('the CHANGED_BY column shows user commands and a before/after family history', async () => {
  const fixture = await openFixture();
  try {
    const page = await fixture.browser.newPage();
    await page.goto(fixture.url);
    await page
      .getByRole('columnheader', { name: 'CHANGED_BY', exact: true })
      .waitFor();
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    await page
      .getByLabel('Gruppnamn', { exact: true })
      .fill('Synthetic family');
    await page.getByLabel('Gruppnamn', { exact: true }).press('Enter');
    await page.getByText('Användare · dashboard', { exact: true }).waitFor();
    await page.locator('.family-history summary').click();
    assert.ok(
      (await page.locator('.family-history ol').textContent()).includes(
        'Utan familj → Synthetic family',
      ),
    );
    await page.locator('.family-history details').evaluate((details) => {
      details.dataset.beforeRefresh = 'yes';
    });
    await page.getByRole('button', { name: 'Uppdatera', exact: true }).click();
    await page.waitForFunction(
      () =>
        !document
          .querySelector('.family-history details')
          ?.hasAttribute('data-before-refresh'),
    );
    assert.equal(
      await page.locator('.family-history details').getAttribute('open'),
      '',
    );
    await page.reload();
    await page.getByText('Användare · dashboard', { exact: true }).waitFor();
  } finally {
    await fixture.close();
  }
});

/** Opens the page at a phone's size, or as the phone's entrance answers when `remote` is set. */
async function openAtPhoneSize(fixture, { remote = false } = {}) {
  const page = await fixture.browser.newPage({
    viewport: { width: 393, height: 851 },
  });
  page.setDefaultTimeout(15000);
  if (remote)
    await page.route('**/api/health', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), remote: true },
      });
    });
  await page.goto(fixture.url);
  await page.getByText('Synthetic first task').first().waitFor();
  const dialog = page.locator('#create-dialog');
  return {
    page,
    notice: page.locator('#notice'),
    open: () =>
      page.getByRole('button', { name: 'Ny chatt', exact: true }).click(),
    folder: dialog.getByLabel('Projektmapp', { exact: true }),
    family: dialog.getByLabel('Familj (valfri)', { exact: true }),
    title: dialog.getByLabel('Chattnamn (valfritt)', { exact: true }),
    prompt: dialog.getByLabel('Första meddelandet', { exact: true }),
    submit: dialog.getByRole('button', { name: 'Skapa chatt', exact: true }),
    cancel: dialog.getByRole('button', { name: 'Avbryt', exact: true }),
    problem: dialog.locator('#create-status'),
  };
}

/** Saves an empty family that new chats can be put in. */
const addFamily = (fixture) =>
  fetch(`${fixture.url}/api/action`, {
    method: 'POST',
    headers: {
      Origin: fixture.url,
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'dashboard',
    },
    body: JSON.stringify({
      action: 'save-group',
      group: {
        id: 'personal:synthetic',
        name: 'Synthetic family',
        chatKeys: [],
      },
    }),
  });

const created = (fixture) =>
  fixture.commands.filter(({ action }) => action === 'create-chat');

/** Answers the page's requests for one action with `answer(route)`; undo it with `page.unroute`. */
const answerAction = (page, action, answer) =>
  page.route('**/api/action', (route) =>
    route.request().postDataJSON().action === action
      ? answer(route)
      : route.fallback(),
  );

/** The server handles the request, but its answer never reaches the page. */
async function loseAnswer(route) {
  await route.fetch();
  await route.abort('connectionreset');
}

/** Lets the page read the chats again as it does by itself when it is shown, and waits until it has. */
async function refreshByItself(page) {
  const read = ['requestfinished', 'requestfailed'].map((event) =>
    page.waitForEvent(event, (request) =>
      request.url().endsWith('/api/snapshot'),
    ),
  );
  const health = page.waitForResponse('**/api/health');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await Promise.all([Promise.any(read), health]);
  // The page has handled both answers and drawn itself again.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
}

test('what is wrong with the form is shown beside its buttons on a phone, and a long message is kept whole', async () => {
  const fixture = await openFixture();
  try {
    const form = await openAtPhoneSize(fixture);
    await form.open();
    const refused = async (text) => {
      await form.submit.click();
      await form.problem.getByText(text).waitFor();
      const [problem, button] = await Promise.all([
        form.problem.boundingBox(),
        form.submit.boundingBox(),
      ]);
      assert.ok(problem.y >= 0);
      assert.ok(problem.y + problem.height <= button.y);
      assert.ok(button.y + button.height <= 851);
      assert.equal(created(fixture).length, 0);
    };
    await form.prompt.fill('Synthetic assignment');
    await form.folder.fill('Synthetic project');
    await refused(/^Ange hela sökvägen/);
    await form.folder.fill('C:/Synthetic/project');
    assert.equal(await form.problem.isVisible(), false);
    await form.prompt.fill('   ');
    await refused('Skriv det första meddelandet.');

    const pasted = `${'x'.repeat(20_998)} SLUT`;
    await form.prompt.fill('');
    await form.page.evaluate(
      (text) => document.execCommand('insertText', false, text),
      pasted,
    );
    await refused(/^Meddelandet har 21\s003 tecken\. .* högst 20\s000\.$/);
    assert.equal(await form.prompt.inputValue(), pasted);
  } finally {
    await fixture.close();
  }
});

test('Ny chatt follows the project filter until the user picks a folder, and shows no family as Välj familj', async () => {
  const fixture = await openFixture();
  try {
    fixture.data.projects = [
      { name: 'Example project', folder: 'c:/synthetic/example' },
      { name: 'Other project', folder: 'c:/synthetic/other' },
    ];
    const form = await openAtPhoneSize(fixture, { remote: true });
    const openedWith = async (project) => {
      await form.page.locator('#project').selectOption(project);
      await form.open();
      return form.folder.inputValue();
    };
    assert.equal(await openedWith('Example project'), 'c:/synthetic/example');
    await form.cancel.click();
    assert.equal(await openedWith('Other project'), 'c:/synthetic/other');
    await form.cancel.click();
    assert.equal(await openedWith(''), '');
    // The same folder, now the user's own choice.
    await form.page
      .getByLabel('Befintliga projektmappar')
      .selectOption('Example project');
    await form.cancel.click();
    assert.equal(await openedWith('Other project'), 'c:/synthetic/example');
    await form.cancel.click();

    await form.page
      .locator('[data-action="group"][data-key="__unassigned__"]')
      .click();
    await form.open();
    assert.equal(
      await form.family.evaluate((select) => select.selectedOptions[0]?.text),
      'Välj familj',
    );
  } finally {
    await fixture.close();
  }
});

test('a start without an answer is repeated under its id, and only a created chat empties the message', async () => {
  const fixture = await openFixture();
  try {
    await addFamily(fixture);
    const form = await openAtPhoneSize(fixture);
    const { page } = form;
    await answerAction(page, 'create-chat', loseAnswer);
    const unanswered = async () => {
      await form.submit.click();
      await form.notice.getByText(/^Begäran kunde inte bekräftas/).waitFor();
      await form.open();
    };
    await form.open();
    await form.folder.fill('C:/Synthetic/project');
    await form.title.fill('Synthetic name');
    await form.prompt.fill('Synthetic assignment');
    await form.family.selectOption('Synthetic family');
    await unanswered();
    // That the phone was locked at a later try says nothing about the first.
    await answerAction(page, 'create-chat', (route) =>
      route.fulfill({ status: 423, json: { error: 'Locked' } }),
    );
    await form.submit.click();
    const access = page.locator('#pair-dialog');
    await access.waitFor();
    await access.evaluate((dialog) => dialog.close());
    await answerAction(page, 'create-chat', loseAnswer);
    await form.open();
    await unanswered();
    await form.prompt.fill('Synthetic changed assignment');
    await unanswered();
    const [first, repeated, changed] = created(fixture);
    assert.deepEqual(repeated, first);
    assert.equal(first.familyId, 'personal:synthetic');
    assert.notEqual(changed.requestId, first.requestId);

    await page.unroute('**/api/action');
    await form.submit.click();
    await form.notice.getByText(/^Chatten har skapats/).waitFor();
    assert.equal(created(fixture)[3].requestId, changed.requestId);
    await form.open();
    assert.equal(await form.title.inputValue(), '');
    assert.equal(await form.prompt.inputValue(), '');
    assert.equal(await form.folder.inputValue(), 'C:/Synthetic/project');
    assert.equal(await form.family.inputValue(), '');

    // An answered start is over, so the same words again are a new chat.
    await form.prompt.fill('Synthetic changed assignment');
    await form.submit.click();
    await form.notice.getByText(/^Chatten har skapats/).waitFor();
    assert.notEqual(created(fixture)[4].requestId, changed.requestId);
  } finally {
    await fixture.close();
  }
});

test('a start without an answer keeps its folder and family when the list shows another project', async () => {
  const fixture = await openFixture();
  try {
    await addFamily(fixture);
    fixture.data.projects = [
      { name: 'Example project', folder: 'c:/synthetic/example' },
      { name: 'Other project', folder: 'c:/synthetic/other' },
    ];
    const form = await openAtPhoneSize(fixture, { remote: true });
    const project = form.page.locator('#project');
    await project.selectOption('Example project');
    await form.open();
    await form.family.selectOption('Synthetic family');
    await form.prompt.fill('Synthetic assignment');
    await answerAction(form.page, 'create-chat', loseAnswer);
    await form.submit.click();
    await form.notice.getByText(/^Begäran kunde inte bekräftas/).waitFor();
    await form.page.unroute('**/api/action');

    await project.selectOption('Other project');
    await form.open();
    await form.submit.click();
    await form.notice.getByText(/^Chatten har skapats/).waitFor();
    const [first, repeated] = created(fixture);
    assert.equal(first.folder, 'c:/synthetic/example');
    assert.equal(first.familyId, 'personal:synthetic');
    assert.deepEqual(repeated, first);

    // The start is over, so the form follows the list again.
    await form.open();
    assert.equal(await form.folder.inputValue(), 'c:/synthetic/other');
    assert.equal(await form.family.inputValue(), '');
  } finally {
    await fixture.close();
  }
});

test('that a message was sent is said until the next refresh', async () => {
  const fixture = await openFixture();
  try {
    const { page, notice } = await openAtPhoneSize(fixture);
    await page
      .getByRole('checkbox', { name: 'Markera Synthetic first task' })
      .check();
    await page.locator('#message').fill('Synthetic message');
    await page.locator('#send').click();
    await notice
      .getByText('Resultatet per mottagare finns i leveranskvittona.', {
        exact: true,
      })
      .waitFor();
    await refreshByItself(page);
    assert.equal(await notice.isVisible(), false);
  } finally {
    await fixture.close();
  }
});

test('the result of an action stays until Uppdatera, and a refresh takes back only its own failure', async () => {
  const fixture = await openFixture();
  try {
    const { page, notice, ...form } = await openAtPhoneSize(fixture);
    const failReads = () =>
      page.route('**/api/snapshot', (route) => route.abort('failed'));
    const failed = notice.getByText(/^Datorn svarar, men listan/);
    await failReads();
    await refreshByItself(page);
    await failed.waitFor();
    await page.unroute('**/api/snapshot');
    await refreshByItself(page);
    await notice.waitFor({ state: 'hidden' });

    fixture.data.startRefusal = 'Syntetiskt skäl.';
    await form.open();
    await form.folder.fill('C:/Synthetic/project');
    await form.prompt.fill('Synthetic assignment');
    await form.submit.click();
    const refusal = notice.getByText('Syntetiskt skäl.', { exact: true });
    await refusal.waitFor();
    await refreshByItself(page);
    assert.equal(await refusal.isVisible(), true);
    await failReads();
    await refreshByItself(page);
    await page.locator('#connection[data-connected="false"]').waitFor();
    assert.equal(await refusal.isVisible(), true);
    await page.unroute('**/api/snapshot');
    await page.getByRole('button', { name: 'Uppdatera', exact: true }).click();
    await notice.waitFor({ state: 'hidden' });

    // The list could not be read after the start, but the start itself was answered.
    fixture.data.startRefusal = undefined;
    await failReads();
    await form.open();
    await form.submit.click();
    await notice.getByText(/^Chatten har skapats/).waitFor();
  } finally {
    await fixture.close();
  }
});

test('a refused phone is told why and that nothing was done, and gets the access dialog at once', async () => {
  const fixture = await openFixture();
  try {
    const { page, notice, ...form } = await openAtPhoneSize(fixture);
    const access = page.locator('#pair-dialog');
    await page
      .getByRole('checkbox', { name: 'Markera Synthetic first task' })
      .check();
    const told = async (text) => {
      await notice.getByText(text, { exact: true }).waitFor();
      assert.equal(await access.isVisible(), true);
      await access.evaluate((dialog) => dialog.close());
    };
    for (const [status, error, reason] of [
      [423, 'Locked', 'Telefonen var låst.'],
      [401, 'Not signed', 'Datorn godtog inte telefonens anrop.'],
    ]) {
      for (const action of ['create-chat', 'send', 'save-group'])
        await answerAction(page, action, (route) =>
          route.fulfill({ status, json: { error } }),
        );
      await form.open();
      await form.folder.fill('C:/Synthetic/project');
      await form.prompt.fill('Synthetic assignment');
      await form.submit.click();
      await told(`${reason} Inget skickades.`);
      await form.open();
      assert.equal(await form.prompt.inputValue(), 'Synthetic assignment');
      await form.cancel.click();

      await page.locator('#message').fill('Synthetic message');
      await page.locator('#send').click();
      await told(`${reason} Inget skickades.`);
      await page.getByLabel('Gruppnamn', { exact: true }).fill('Synthetic');
      await page.getByLabel('Gruppnamn', { exact: true }).press('Enter');
      await told(`${reason} Inget ändrades.`);
    }
  } finally {
    await fixture.close();
  }
});

test('on a phone the result of an action is read where the page is scrolled to, without moving it', async () => {
  const fixture = await openFixture();
  try {
    const { page, notice } = await openAtPhoneSize(fixture);
    await page
      .getByRole('checkbox', { name: 'Markera Synthetic first task' })
      .check();
    const message = page.locator('#message');
    await message.fill('Synthetic message');
    const send = page.locator('#send');
    // The tap itself then scrolls nothing.
    await send.evaluate((button) => button.scrollIntoView({ block: 'end' }));
    const before = await message.boundingBox();
    assert.ok(await page.evaluate(() => window.scrollY > 0));
    await send.click();
    await notice.getByText(/^Resultatet per mottagare/).waitFor();
    const shown = await notice.boundingBox();
    assert.ok(shown.y >= 0 && shown.y < 40, `at ${shown.y}`);
    const after = await message.boundingBox();
    assert.ok(Math.abs(after.y - before.y) < 2, `${before.y} to ${after.y}`);
    // Drawn above the panel it lies on, and below the button that brings a hidden panel back.
    assert.equal(
      await notice.evaluate((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return (
          document.elementFromPoint(left + width / 2, top + height / 2) ===
          element
        );
      }),
      true,
    );
    const layer = (selector) =>
      page
        .locator(selector)
        .evaluate((element) => Number(getComputedStyle(element).zIndex));
    assert.ok((await layer('#notice')) < (await layer('.panel-edge-families')));
  } finally {
    await fixture.close();
  }
});
