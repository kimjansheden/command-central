import { drawGroups, drawMessage } from './controls';
import { atom, update } from 'claude-code';
import type { Elements, EngineInterface, PluginOptions } from 'claude-code';
import type { Chat, View } from '../types';
import { initialView } from '../shared/view';
import { chatProvider } from '../shared/provider';
import { perform } from './state';

const view = atom(
  { plugin: 'command-central', key: 'view' } as const,
  initialView,
);

type Surface = Pick<
  Elements['terminal'],
  'Box' | 'Text' | 'Button' | 'Input' | 'Select'
>;
const STATUS: Record<string, string> = {
  working: 'Arbetar',
  waiting: 'Väntar på dig',
  limited: 'Gränsstopp',
  idle: 'Inaktiv',
  unread: 'Oläst',
  dusty: 'Äldre',
  unknown: 'Okänd',
};
const PAGE_SIZE = 20;

/** Applies explicit group and project filters while keeping selection independent of pagination. */
export function visibleChats(current: View): Chat[] {
  const group = current.snapshot?.groups.find(
    (item) => item.id === current.groupId,
  );
  return (current.snapshot?.chats ?? []).filter(
    (chat) =>
      (!group || group.chatKeys.includes(chat.key)) &&
      (!current.project || chat.project === current.project),
  );
}

/** Uses native controls on desktop and terminal; no timers or I/O run during drawing. */
export function drawCentral(
  $: EngineInterface,
  elements: Surface,
  current: View,
  options: PluginOptions,
) {
  const { Box, Text, Button, Select } = elements;
  const chats = visibleChats(current);
  const pages = Math.max(1, Math.ceil(chats.length / PAGE_SIZE));
  const page = Math.min(current.page, pages - 1);
  return (
    <Box flexDirection="column">
      <Text dimColor>
        Codex vänteläge är inte säkert detekterat. Status kan vara fördröjd.
      </Text>
      {current.snapshot?.sources.map((source) => (
        <Text>
          {source.source}: {source.ok ? 'läst' : 'OLÄSBAR · tidigare data'} ·{' '}
          {source.readAtMs === null
            ? 'aldrig läst'
            : new Date(source.readAtMs).toLocaleString()}
        </Text>
      ))}
      {current.notice && <Text>{current.notice}</Text>}
      {current.busy ? (
        <Text>Arbetar…</Text>
      ) : (
        <Button
          key="refresh"
          onPress={() => {
            void perform($, options, { action: 'snapshot' });
          }}
        >
          Uppdatera
        </Button>
      )}
      {drawFilters($, elements, current)}
      {drawGroups($, elements, current, options)}
      {chats
        .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
        .map((chat) => drawChat($, elements, current, chat, options))}
      <Select
        key="page"
        label={`Sida · ${chats.length} chattar`}
        value={String(page)}
        options={Array.from({ length: pages }, (_, index) => ({
          value: String(index),
          label: `${index + 1} av ${pages}`,
        }))}
        onSelect={(value) => {
          void update($, view, (state) => ({ ...state, page: Number(value) }));
        }}
      />
      {drawMessage($, elements, current, options)}
      {drawReceipts(elements, current.snapshot?.receipts ?? [])}
    </Box>
  );
}

/** Selection carries full source-qualified ids; no title is ever treated as a routing address. */
function drawChat(
  $: EngineInterface,
  elements: Surface,
  current: View,
  chat: Chat,
  options: PluginOptions,
) {
  const { Box, Text, Button } = elements;
  const stale =
    current.snapshot?.sources.find((source) => source.source === chat.source)
      ?.ok === false;
  return (
    <Box flexDirection="column">
      <Text>
        {chat.title} · {chatProvider(chat.source)} · {chat.project}
      </Text>
      <Text>
        {STATUS[chat.status] ?? 'Okänd'}
        {stale ? ' · tidigare data' : ''} ·{' '}
        {new Date(chat.touchedAtMs).toLocaleString()}
      </Text>
      <Button
        key={`select:${chat.key}`}
        onPress={() => {
          void update($, view, (state) => ({
            ...state,
            selected: state.selected.includes(chat.key)
              ? state.selected.filter((key) => key !== chat.key)
              : [...state.selected, chat.key],
          }));
        }}
      >
        {current.selected.includes(chat.key) ? 'Avmarkera' : 'Markera'}{' '}
        {chat.title}
      </Button>
      {!stale && chat.href && (
        <Button
          key={`open:${chat.key}`}
          onPress={() => {
            void perform($, options, { action: 'open', chatKey: chat.key });
          }}
        >
          Öppna {chat.title}
        </Button>
      )}
    </Box>
  );
}

/** Group selection also selects its exact membership for an explicit group send. */
function drawFilters($: EngineInterface, elements: Surface, current: View) {
  const { Box, Select, Button } = elements;
  const projects = [
    ...new Set(current.snapshot?.chats.map((chat) => chat.project) ?? []),
  ].sort();
  return (
    <Box flexDirection="column">
      <Select
        key="group"
        label="Grupp"
        value={current.groupId}
        options={[
          { value: '', label: 'Alla chattar' },
          ...(current.snapshot?.groups.map((group) => ({
            value: group.id,
            label: group.name,
          })) ?? []),
        ]}
        onSelect={(id) => {
          void update($, view, (state) => {
            const group = state.snapshot?.groups.find((item) => item.id === id);
            return {
              ...state,
              groupId: id,
              groupName: group?.name ?? '',
              selected: group?.chatKeys ?? [],
              page: 0,
            };
          });
        }}
      />
      <Select
        key="project"
        label="Projekt"
        value={current.project}
        options={[
          { value: '', label: 'Alla projekt' },
          ...projects.map((project) => ({ value: project, label: project })),
        ]}
        onSelect={(project) => {
          void update($, view, (state) => ({ ...state, project, page: 0 }));
        }}
      />
      <Button
        key="clear-selection"
        onPress={() => {
          void update($, view, (state) => ({ ...state, selected: [] }));
        }}
      >
        Avmarkera alla
      </Button>
    </Box>
  );
}

/** Draws content-free delivery states independently from the editable draft. */
function drawReceipts(
  elements: Surface,
  receipts: NonNullable<View['snapshot']>['receipts'],
) {
  const { Box, Text } = elements;
  return (
    <Box flexDirection="column">
      {receipts.slice(-5).map((receipt) => (
        <Box flexDirection="column">
          <Text>Kvitto {receipt.requestId}</Text>
          {receipt.results.map((item) => (
            <Text>
              {item.key}: {item.status} {item.id ?? ''}
            </Text>
          ))}
        </Box>
      ))}
    </Box>
  );
}
