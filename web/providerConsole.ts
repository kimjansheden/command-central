import { extraNames, extraSource } from '../shared/extraSources';
import { nativeBridge, postJson } from './transport';

type Run = {
  id: string;
  folder: string;
  session?: string;
  state: string;
  response?: string;
  started: number;
};
type Result = {
  error?: string;
  state?: string;
  version?: string;
  desktop?: boolean;
  ide?: boolean;
  ready?: boolean;
  sessions?: { session: string; time: number }[];
  runs?: Run[];
  entries?: { session: string; role: string; text: string; source: string }[];
};
const states: Record<string, string> = {
  'setup-required': 'Koppla en Grok Bot-rutin först',
  accepted: 'Rutinen tog emot anropet. Kontrollera svar i historiken.',
  rejected: 'Rutinen avvisade anropet',
  running: 'Arbetar',
  stopping: 'Stoppar',
  stopped: 'Stoppad',
  replied: 'Svar mottaget',
  acknowledged: 'ACK verifierat',
  mismatch: 'Svaret matchade inte ACK',
  unavailable: 'Klienten saknas',
  'login-required': 'Logga in i klienten',
  unconfirmed: 'Obekräftat – kontrollera historiken före nytt försök',
};
function wire(button: HTMLButtonElement) {
  if (nativeBridge()) {
    button.hidden = true;
    return;
  }
  const panel = document.createElement('dialog');
  panel.id = 'provider-tools';
  panel.setAttribute('aria-label', 'Agentverktyg');
  panel.innerHTML =
    '<header><strong>Agentverktyg</strong><button data-close>Stäng</button></header>' +
    '<label>Leverantör<select data-provider><option value="antigravity">Google Antigravity</option><option value="kimi">Kimi Code</option><option value="grok">Grok Build</option><option value="grok-bot">Grok Bot</option><option value="muse">Meta Muse Code</option></select></label>' +
    '<section><button data-desktop>Öppna app</button><button data-ide>Öppna IDE</button><button data-terminal>Öppna CLI</button><button data-version>Kontrollera CLI</button></section>' +
    '<label>Arbetsmapp för CLI<input data-folder list="provider-folders" placeholder="Absolut sökväg"></label><datalist id="provider-folders"></datalist>' +
    '<label>Session<input data-session list="provider-sessions" placeholder="Lämna tomt för en ny CLI-chatt"></label><datalist id="provider-sessions"></datalist>' +
    '<section><button data-catalog>Lokala sessioner</button><button data-new>Ny session</button><button data-read>Läs historik</button><button data-live>Följ</button></section>' +
    '<label>Uppdrag<textarea data-text rows="3" placeholder="Körs i vald projektmapp med klientens egna inställningar"></textarea></label>' +
    '<section><button data-send>Skicka</button><button data-ack>Begär ACK</button><button data-refresh>Uppdatera</button></section>' +
    '<p data-status role="status"></p><div data-runs></div>' +
    '<section><input data-query aria-label="Sökord" placeholder="Sök i leverantörens chattar"><button data-search>Sök</button></section><div data-log></div>';
  document.body.append(panel);
  const get = <T extends HTMLElement = HTMLButtonElement>(name: string) =>
    panel.querySelector<T>('[data-' + name + ']')!;
  const provider = get<HTMLSelectElement>('provider'),
    folder = get<HTMLInputElement>('folder'),
    session = get<HTMLInputElement>('session'),
    prompt = get<HTMLTextAreaElement>('text'),
    status = get('status'),
    log = get('log');
  let timer = 0,
    epoch = 0,
    following = false,
    serial = 0;
  const show = (s: string) => {
    status.textContent = s;
  };
  const call = async (
    operation: string,
    params: Record<string, string> = {},
  ) => {
    const generation = epoch;
    const response = await postJson(
      'api/action',
      {
        action: 'provider-console',
        provider: provider.value,
        operation,
        ...params,
      },
      { 'X-Command-Central-Client': 'dashboard' },
    );
    const data = (await response.json()) as Result;
    if (generation !== epoch) return;
    if (!response.ok || data.error)
      throw Error(data.error || 'Servern avvisade åtgärden.');
    return data;
  };
  function safely(fn: () => Promise<void>) {
    const generation = epoch;
    void fn().catch((err: unknown) => {
      if (generation === epoch)
        show(err instanceof Error ? err.message : 'Anropet misslyckades');
    });
  }
  const control = (name: string, fn: () => Promise<void>) => {
    get(name).onclick = () => safely(fn);
  };
  function select(id: string, dir?: string) {
    session.value = id;
    if (dir) folder.value = dir;
    following = false;
    get('live').textContent = 'Följ';
    log.replaceChildren();
  }
  let consumer = crypto.randomUUID();
  async function read(search = false, live = false) {
    const id = session.value.trim();
    if (!search && !id) throw Error('Ange ett sessions-ID.');
    const data = await call(
      live ? 'follow' : search ? 'search' : 'history',
      search
        ? { text: get<HTMLInputElement>('query').value }
        : { session: id, ...(live ? { id: consumer } : {}) },
    );
    if (!data || session.value.trim() !== id) return;
    if (!live) log.replaceChildren();
    for (const entry of data.entries ?? []) {
      const stream =
        !search &&
        entry.role === 'assistant' &&
        (entry.source === 'Bridge' || /[\\/]bridge[\\/]/.test(entry.source))
          ? entry.session + '|' + entry.source
          : '';
      const previous = log.lastElementChild;
      if (
        stream &&
        previous instanceof HTMLDetailsElement &&
        previous.dataset.stream === stream
      ) {
        const body = previous.querySelector('pre')!;
        body.append(entry.text);
        previous.querySelector('summary')!.textContent =
          entry.role +
          ' · ' +
          entry.session +
          ' · ' +
          (body.textContent ?? '').slice(0, 70);
        continue;
      }
      const item = document.createElement('details'),
        head = document.createElement('summary'),
        text = document.createElement('pre');
      head.textContent =
        entry.role + ' · ' + entry.session + ' · ' + entry.text.slice(0, 70);
      text.textContent = entry.text;
      const use = document.createElement('button');
      use.textContent = 'Välj session';
      use.onclick = () => select(entry.session);
      item.dataset.stream = stream;
      if (live) item.open = true;
      item.append(head, text, entry.source, use);
      log.append(item);
    }
    if (!live && !log.childElementCount) log.textContent = 'Inga träffar';
  }
  async function refresh() {
    window.clearTimeout(timer);
    const n = ++serial;
    const data = await call('list');
    if (!data || n !== serial || !panel.open) return;
    const bot = provider.value === 'grok-bot';
    folder.closest('label')!.hidden = bot;
    get('terminal').textContent = bot ? 'Koppla rutin' : 'Öppna CLI';
    get('version').textContent = bot ? 'Kontrollera app' : 'Kontrollera CLI';
    get('new').textContent = bot ? 'Standardrutin' : 'Ny session';
    get('catalog').textContent = bot ? 'Brygghistorik' : 'Lokala sessioner';
    session.placeholder = bot
      ? 'Rutinens brygg-ID (tomt om du har en rutin)'
      : 'Lämna tomt för en ny CLI-chatt';
    prompt.placeholder = bot
      ? 'Skickas till molnet. Stoppa arbetet i Grok Bot.'
      : 'Körs i vald projektmapp med klientens egna inställningar';
    get('desktop').textContent =
      provider.value === 'muse' ? 'Öppna Muse på webben' : 'Öppna app';
    get('desktop').disabled = !data.desktop && provider.value !== 'muse';
    get('ide').hidden = !data.ide;
    get('send').disabled = get('ack').disabled = !data.ready;
    if (!data.ready)
      show(
        'Konfigurera skillsRoot med agent-channel-bridge för att skicka uppdrag.',
      );
    panel
      .querySelector('#provider-sessions')!
      .replaceChildren(
        ...(data.sessions ?? []).map((s) => new Option(s.session, s.session)),
      );
    const list = get('runs');
    list.replaceChildren();
    for (const run of data.runs ?? []) {
      const card = document.createElement('article');
      const title = document.createElement('strong');
      title.textContent =
        (states[run.state] ?? run.state) +
        ' · ' +
        new Date(run.started).toLocaleTimeString() +
        ' · ' +
        run.folder;
      card.append(title);
      if (run.session) {
        const use = document.createElement('button');
        use.textContent = run.session;
        use.onclick = () => select(run.session!, bot ? undefined : run.folder);
        card.append(use);
      }
      if (!bot && run.state === 'running') {
        const stop = document.createElement('button');
        stop.textContent = 'Stoppa uppdrag';
        stop.onclick = () =>
          safely(async () => {
            if (await call('stop', { id: run.id })) await refresh();
          });
        card.append(stop);
      }
      if (run.response) {
        const text = document.createElement('pre');
        text.textContent = run.response;
        card.append(text);
      }
      list.append(card);
    }
    if (
      following ||
      data.runs?.some((run) => ['running', 'stopping'].includes(run.state))
    )
      timer = window.setTimeout(() => safely(refresh), 3000);
    if (following) await read(false, true);
  }
  async function send(ack: boolean) {
    const text = ack
      ? 'Reply only with ACK-' + crypto.randomUUID() + '. Use no tools.'
      : prompt.value.trim();
    if ((provider.value !== 'grok-bot' && !folder.value.trim()) || !text)
      throw Error('Ange projektmapp och uppdrag.');
    const id = session.value.trim();
    get('send').disabled = get('ack').disabled = true;
    show('Startar…');
    try {
      const result = await call('send', {
        text,
        folder: provider.value === 'grok-bot' ? '' : folder.value.trim(),
        id: crypto.randomUUID(),
        ...(id ? { session: id } : {}),
      });
      if (!result) return;
      if (!ack && prompt.value.trim() === text) prompt.value = '';
      show(
        ack
          ? 'Förväntat svar: ' + text.split(' ')[3]?.slice(0, -1)
          : 'Uppdraget registrerades.',
      );
    } finally {
      await refresh();
    }
  }
  for (const name of ['desktop', 'ide', 'terminal', 'versions']) {
    control(name === 'versions' ? 'version' : name, async () => {
      const data = await call(
        name,
        name === 'versions'
          ? {}
          : {
              folder: provider.value === 'grok-bot' ? '' : folder.value.trim(),
              ...(name === 'terminal' && session.value.trim()
                ? { session: session.value.trim() }
                : {}),
            },
      );
      if (data) show(data.version ?? 'Startbegäran skickad.');
    });
  }
  control('catalog', async () => {
    following = false;
    get('live').textContent = 'Följ';
    const result = await call('catalog');
    if (!result) return;
    log.replaceChildren();
    for (const item of result.sessions ?? []) {
      const use = document.createElement('button');
      use.textContent =
        new Date(item.time).toLocaleString('sv-SE') + ' · ' + item.session;
      use.onclick = () => {
        select(item.session);
        safely(() => read());
      };
      log.append(use);
    }
    if (!log.childElementCount)
      log.textContent = 'Inga lokala sessioner hittades.';
    log.scrollIntoView({ block: 'nearest' });
  });
  control('send', () => send(false));
  control('ack', () => send(true));
  control('refresh', refresh);
  control('read', () => read());
  control('search', () => {
    following = false;
    get('live').textContent = 'Följ';
    return read(true);
  });
  control('live', async () => {
    if (!session.value.trim()) throw Error('Välj en session.');
    following = !following;
    if (following) {
      consumer = crypto.randomUUID();
      show('Följer nya meddelanden från och med nu.');
    } else show('Bevakning avslutad.');
    get('live').textContent = following ? 'Sluta följa' : 'Följ';
    await refresh();
  });
  get('new').onclick = () => select('');
  get('close').onclick = () => panel.close();
  session.oninput = () => select(session.value);
  panel.onclose = () => {
    epoch++;
    window.clearTimeout(timer);
  };
  provider.onchange = () => {
    epoch++;
    select('');
    show('');
    get('runs').replaceChildren();
    safely(refresh);
  };
  button.addEventListener('provider-session', (e) => {
    const chat = (
      e as CustomEvent<{ source: string; nativeId: string; project: string }>
    ).detail;
    provider.value = chat.source;
    provider.dispatchEvent(new Event('change'));
    select(
      chat.nativeId,
      /^(?:[a-z]:[\\/]|\/)/i.test(chat.project) ? chat.project : '',
    );
    if (!/^(?:[a-z]:[\\/]|\/)/i.test(chat.project)) folder.value = '';
    panel.showModal();
    safely(refresh);
  });
  button.onclick = () => {
    if (!folder.value)
      folder.value =
        document.querySelector<HTMLInputElement>('#new-folder')?.value ?? '';
    panel.showModal();
    safely(refresh);
  };
}
const opener = document.querySelector<HTMLButtonElement>('#provider-console');
if (opener) wire(opener);

export function updateProviderProjects(
  projects: readonly { name: string; folder: string }[],
  starts: readonly string[] = [],
) {
  const picker = document.querySelector<HTMLSelectElement>('#new-provider');
  if (picker) {
    for (const option of Array.from(picker.options)) {
      if (extraSource(option.value) && !starts.includes(option.value))
        option.remove();
    }
    for (const name of starts) {
      if (
        !extraSource(name) ||
        Array.from(picker.options).some((o) => o.value === name)
      )
        continue;
      picker.add(
        new Option(
          name === 'grok-bot' ? 'Grok Bot (rutin)' : extraNames[name] + ' CLI',
          name,
        ),
      );
    }
  }
  const target = document.querySelector('#provider-folders');
  if (target && !target.childElementCount)
    target.replaceChildren(
      ...projects.map((p) => new Option(p.name, p.folder)),
    );
}
