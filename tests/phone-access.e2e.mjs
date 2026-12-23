import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { openFixture, PHONE_URL } from './browserFixture.mjs';

// Loaded after the fixture has registered the TypeScript loader.
const { SoftPhone } = await import('../src/__fixtures__/softKeys.ts');

const PHONE = new URL(PHONE_URL);

/** Delivers one routed browser request to the phone listener as the relay does. */
function relay(port, route) {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname.slice(PHONE.pathname.length - 1) + url.search;
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: request.method(),
        headers: { ...request.headers(), host: PHONE.host },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () =>
          resolve(
            route.fulfill({
              status: response.statusCode,
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          ),
        );
      },
    );
    outgoing.once('error', reject);
    outgoing.end(request.postDataBuffer() ?? undefined);
  });
}

/**
 * Stands in for the Android app's plugin: the same calls, with a software
 * signing key, a scanner that returns `scanned()`, and the browser's own
 * WebAuthn in place of the native Titan ceremony. It exercises the page and
 * server contract only; the real plugin's restrictions are tested in the app.
 */
async function installApp(page, phone, scanned) {
  await page.exposeFunction('__ccSign', (method, path, body) =>
    phone.headers(method, path, body),
  );
  await page.exposeFunction('__ccPublicKey', () => phone.publicKey);
  await page.exposeFunction('__ccScan', () => scanned());
  await page.addInitScript(() => {
    window.Capacitor = {
      Plugins: {
        CommandCentral: {
          async checkUpdate() {
            const { status, body } = await this.request({
              method: 'GET',
              path: 'api/app/update',
              body: '',
            });
            if (status !== 200) throw new Error('Offer unavailable');
            const { versionCode, versionName } = JSON.parse(body);
            return {
              available: versionCode > 122,
              versionName,
              installed: '1.2.2',
            };
          },
          async request({ method, path, headers, body }) {
            const signed = await window.__ccSign(method, path, body);
            const response = await fetch(path, {
              method,
              headers: { ...headers, ...signed },
              body: method === 'GET' ? undefined : body,
            });
            return { status: response.status, body: await response.text() };
          },
          async publicKey() {
            return { publicKey: await window.__ccPublicKey() };
          },
          async scanCode() {
            return { text: await window.__ccScan() };
          },
          async createCredential({ requestJson }) {
            const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(
              JSON.parse(requestJson),
            );
            const credential = await navigator.credentials.create({
              publicKey,
            });
            return { responseJson: JSON.stringify(credential.toJSON()) };
          },
          async getCredential({ requestJson }) {
            const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
              JSON.parse(requestJson),
            );
            const credential = await navigator.credentials.get({ publicKey });
            return { responseJson: JSON.stringify(credential.toJSON()) };
          },
        },
      },
    };
  });
}

test('a phone pairs, registers its Titan, unlocks and reads chats through signed calls', async () => {
  const fixture = await openFixture({ remote: true });
  try {
    // As the server lists them: a Codex project by name, another folder by its path.
    const project = path.resolve('synthetic-mobile-project');
    const elsewhere = path.resolve('synthetic-other-folder');
    fixture.data.projects = [
      { name: 'Example project', folder: project, codex: true },
      { name: elsewhere, folder: elsewhere },
    ];
    const context = await fixture.browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.route(`${PHONE.origin}/**`, (route) =>
      relay(fixture.remotePort, route),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // A software authenticator in the browser plays the Titan: PIN verified, device-bound.
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'nfc',
        hasResidentKey: false,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    const phone = new SoftPhone();
    const issued = await fetch(`${fixture.url}/api/remote/pairing`, {
      method: 'POST',
      headers: { Origin: fixture.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Testtelefon' }),
    });
    const { link } = await issued.json();
    await installApp(page, phone, () => link);
    await page.goto(PHONE_URL);

    const dialog = page.locator('#pair-dialog');
    const title = dialog.locator('#pair-title');
    const action = dialog.locator('#titan-action');
    await title.getByText('Koppla den här telefonen').waitFor();
    await dialog.getByRole('button', { name: 'Skanna QR-koden' }).click();
    await title.getByText('Godkänn telefonen på datorn').waitFor();
    const shown = await dialog.locator('#pair-hint').textContent();
    const pending = (await (await fetch(`${fixture.url}/api/remote`)).json())
      .devices[0];
    assert.ok(shown?.endsWith(pending.fingerprint));
    await fetch(`${fixture.url}/api/remote/approve`, {
      method: 'POST',
      headers: { Origin: fixture.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: phone.deviceId }),
    });
    await title.getByText('Registrera din Titan').waitFor();
    await action.click();
    await title.getByText('Lås upp med Titan').waitFor();
    await action.click();
    await title.getByText('Lägg till en reservnyckel').waitFor();
    await dialog.getByRole('button', { name: 'Inte nu' }).click();

    await page.getByText('Synthetic first task').first().waitFor();
    assert.equal(
      await page.evaluate(() => document.body.classList.contains('remote')),
      true,
    );
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    const create = page.locator('#create-dialog');
    const folders = create.getByLabel('Befintliga projektmappar');
    assert.deepEqual(await folders.locator('option').allTextContents(), [
      'Välj projekt eller skriv sökvägen nedan',
      'Example project',
      elsewhere,
    ]);
    // Codex starts chats only in its own projects.
    await create.getByLabel('Provider', { exact: true }).selectOption('codex');
    assert.deepEqual(await folders.locator('option').allTextContents(), [
      'Välj projekt eller skriv sökvägen nedan',
      'Example project',
    ]);
    const model = create.getByLabel('Modell', { exact: true });
    const daybreak = create.getByLabel('Daybreak', { exact: true });
    await model.selectOption('synthetic-codex');
    await daybreak.selectOption('På');
    await folders.selectOption('Example project');
    assert.equal(
      await create.getByLabel('Projektmapp', { exact: true }).inputValue(),
      project,
    );
    assert.equal(await model.inputValue(), 'synthetic-codex');
    assert.equal(await daybreak.inputValue(), 'on');
    await create
      .getByLabel('Första meddelandet')
      .fill('Synthetic phone request');
    assert.equal(
      fixture.commands.filter((command) => command.action === 'create-chat')
        .length,
      0,
    );
    await create
      .getByRole('button', { name: 'Skapa chatt', exact: true })
      .click();
    await page
      .getByText('Chatten har skapats hos vald provider.', { exact: true })
      .waitFor();
    const creations = fixture.commands.filter(
      (command) => command.action === 'create-chat',
    );
    assert.equal(creations.length, 1);
    assert.equal(creations[0].provider, 'codex');
    assert.equal(creations[0].daybreak, true);
    assert.equal(creations[0].folder, project);
    assert.equal(creations[0].prompt, 'Synthetic phone request');
    assert.equal(
      await page.locator('[data-action="open"]').first().isVisible(),
      false,
    );
    const offer = page.getByText(
      'Version 1.2.3 av appen finns (du har 1.2.2).',
    );
    await offer.waitFor();
    await page
      .getByRole('button', { name: 'Läs Synthetic first task', exact: true })
      .click();
    const reader = page.getByRole('dialog', { name: 'Synthetic first task' });
    await reader
      .getByText('Version 1.2.3 av appen finns (du har 1.2.2).')
      .waitFor();
    await reader
      .getByRole('button', { name: 'Installera', exact: true })
      .waitFor();
    await reader.getByRole('button', { name: 'Stäng', exact: true }).click();
    await offer.waitFor();

    // Archiving goes through the app's signed calls; renaming and deleting stay on the computer.
    assert.equal(await page.locator('#bulk-delete').isVisible(), false);
    assert.equal(await page.locator('#bulk-rename').isVisible(), false);
    await page
      .getByRole('checkbox', {
        name: 'Markera Synthetic first task',
        exact: true,
      })
      .check();
    await page
      .getByRole('button', { name: 'Arkivera markerade…', exact: true })
      .click();
    await page.locator('#apply-lifecycle').click();
    await page.getByText('1 klara av 1.').waitFor();
    assert.deepEqual(
      fixture.commands
        .filter((command) => command.action === 'manage-chats')
        .map(({ operation, targets }) => [operation, targets[0].title]),
      [['archive', 'Synthetic first task']],
    );
    await page.locator('#close-lifecycle').click();

    const listed = await (await fetch(`${fixture.url}/api/remote`)).json();
    assert.equal(listed.devices.length, 1);
    assert.ok(listed.devices[0].unlockedUntilMs > Date.now());
    assert.equal(listed.titans.length, 1);
    assert.deepEqual(errors, []);
  } finally {
    await fixture.close();
  }
});

test('a phone browser without the app is told to use the app and reads nothing', async () => {
  const fixture = await openFixture({ remote: true });
  try {
    const context = await fixture.browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.route(`${PHONE.origin}/**`, (route) =>
      relay(fixture.remotePort, route),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${PHONE_URL}#pair=${'a'.repeat(48)}`);
    const dialog = page.locator('#pair-dialog');
    await dialog.getByText('Använd Command Central-appen').waitFor();
    assert.equal(await dialog.locator('#pair-code-step').isVisible(), false);
    assert.equal(
      fixture.commands.filter((command) => command.action === 'snapshot')
        .length,
      0,
    );
  } finally {
    await fixture.close();
  }
});
