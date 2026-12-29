import type { Provider } from '../shared/provider';
import { control, text } from './dom';
import { api } from './transport';

/**
 * The skill list of the reply box: a slash at the start of a word lists the
 * skills installed for the chat's provider, narrowed by what is typed after
 * it. Choosing one writes its name into the reply; nothing is sent.
 */

type Skill = { name: string; description: string };

/** A slash that starts a word, and the letters typed after it, up to the caret. */
const FRAGMENT = /(^|\s)\/([\w:.-]*)$/;
/** How each provider's chats name a skill in a message. */
const PREFIX: Record<Provider, string> = {
  claude: '/',
  codex: '$',
  gemini: '/',
  grok: '/',
  'grok-bot': '/',
  antigravity: '/',
  kimi: '/',
  muse: '/',
};

const lists = new Map<Provider, Promise<Skill[]>>();

/** One read per provider and page; a failed read is tried again at the next slash. */
function skillsOf(provider: Provider): Promise<Skill[]> {
  let list = lists.get(provider);
  if (!list) {
    list = api('api/action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Command-Central-Client': 'dashboard',
      },
      body: JSON.stringify({ action: 'provider-skills', provider }),
    }).then(async (response) => {
      if (!response.ok) throw new Error('Skills unavailable');
      return ((await response.json()) as { skills: Skill[] }).skills;
    });
    lists.set(provider, list);
    list.catch(() => lists.delete(provider));
  }
  return list;
}

export function wireSkillPicker(
  reply: HTMLTextAreaElement,
  provider: () => Provider | undefined,
  changed: () => void,
): void {
  const list = control<HTMLElement>('#reader-skills');
  /** Counts up when the list is asked for or put away, so that an answer to an earlier question draws nothing. */
  let question = 0;
  const hide = () => {
    question += 1;
    list.hidden = true;
    list.replaceChildren();
  };

  const choose = (source: Provider, name: string) => {
    const before = reply.value.slice(0, reply.selectionStart);
    const typed = FRAGMENT.exec(before)?.[2];
    if (typed === undefined) return hide();
    const start = before.length - typed.length - 1;
    const inserted = `${PREFIX[source]}${name} `;
    reply.value =
      before.slice(0, start) + inserted + reply.value.slice(before.length);
    reply.selectionStart = reply.selectionEnd = start + inserted.length;
    hide();
    reply.focus();
    changed();
  };

  const update = async () => {
    const source = provider();
    const typed = FRAGMENT.exec(
      reply.value.slice(0, reply.selectionStart),
    )?.[2];
    if (!source || typed === undefined) return hide();
    const asked = ++question;
    const skills = await skillsOf(source).catch(() => null);
    if (asked !== question) return;
    const wanted = typed.toLowerCase();
    const matches = (skills ?? []).filter((skill) =>
      skill.name.toLowerCase().includes(wanted),
    );
    list.replaceChildren(
      ...(matches.length > 0
        ? matches.map((skill) => {
            const option = text('button', '');
            option.type = 'button';
            option.setAttribute('role', 'option');
            option.append(
              text('strong', `${PREFIX[source]}${skill.name}`),
              text('span', skill.description),
            );
            option.onclick = () => choose(source, skill.name);
            return option;
          })
        : [
            text(
              'p',
              skills === null
                ? 'Kunde inte läsa listan över skills.'
                : 'Ingen skill matchar.',
            ),
          ]),
    );
    list.hidden = false;
  };

  reply.addEventListener('input', () => void update());
  reply.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !list.hidden) {
      event.stopPropagation();
      event.preventDefault();
      hide();
    }
  });
  control<HTMLDialogElement>('#reader').addEventListener('close', hide);
}
