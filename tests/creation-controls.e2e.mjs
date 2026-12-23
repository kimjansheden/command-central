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

    // Nothing can be changed while the models are read again, and a failed read keeps the choice.
    const { promise: answered, resolve: answer } = Promise.withResolvers();
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().action !== 'provider-models')
        return route.continue();
      await answered;
      await route.abort('failed');
    });
    const folder = page.getByLabel('Projektmapp', { exact: true });
    await folder.fill('C:/Synthetic/other-project');
    await folder.blur();
    await page.getByText('Hämtar modeller…', { exact: true }).waitFor();
    assert.equal(await daybreak.isDisabled(), true);
    answer();
    await page.getByText(/^Modellkatalogen kunde inte hämtas/).waitFor();
    assert.equal(await daybreak.isEnabled(), true);
    assert.equal(await daybreak.inputValue(), 'on');
    await page.unroute('**/api/action');
    await folder.fill('C:/Synthetic/project');
    await folder.blur();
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
