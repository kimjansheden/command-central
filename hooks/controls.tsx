import { atom, read, update } from 'claude-code';
import type { Elements, EngineInterface, PluginOptions } from 'claude-code';
import type { View } from '../types';
import { initialView } from '../shared/view';
import { perform } from './state';
const view = atom(
  { plugin: 'command-central', key: 'view' } as const,
  initialView,
);
type Surface = Pick<
  Elements['terminal'],
  'Box' | 'Text' | 'Button' | 'Input' | 'Select'
>;

/** Reads the current group selection when pressed, avoiding a stale rendered edit. */
async function saveGroup(
  $: EngineInterface,
  options: PluginOptions,
  create: boolean,
) {
  const state = await read($, view);
  if (!create) {
    await perform($, options, {
      action: 'rename-group',
      id: state.groupId,
      name: state.groupName.trim(),
    });
    return;
  }
  await perform($, options, {
    action: 'save-group',
    group: {
      id: `personal:${crypto.randomUUID()}`,
      name: state.groupName.trim(),
      chatKeys: state.selected,
    },
  });
}

/** Only a Send press calls this; Enter and refresh timers never send. */
async function sendSelected($: EngineInterface, options: PluginOptions) {
  const state = await read($, view);
  await perform($, options, {
    action: 'send',
    requestId: crypto.randomUUID(),
    chatKeys: state.selected,
    message: state.message,
  });
}

/** All family edits persist through the server's exclusive membership rule. */
export function drawGroups(
  $: EngineInterface,
  elements: Surface,
  current: View,
  options: PluginOptions,
) {
  const { Box, Input, Button } = elements;
  return (
    <Box flexDirection="column">
      <Input
        key="group-name"
        onSubmit={() => {
          void saveGroup($, options, !current.groupId);
        }}
        label="Gruppnamn"
        value={current.groupName}
        onInput={(name) => {
          void update($, view, (state) => ({
            ...state,
            groupName: name.slice(0, 80),
          }));
        }}
      />
      {!current.busy && current.groupName.trim() && (
        <Button
          key="create-group"
          onPress={() => {
            void saveGroup($, options, true);
          }}
        >
          Skapa grupp av markerade
        </Button>
      )}
      {!current.busy && !!current.groupId && (
        <Button
          key="save-group"
          onPress={() => {
            void saveGroup($, options, false);
          }}
        >
          Spara namn
        </Button>
      )}
      {!current.busy && !!current.groupId && (
        <Button
          key="delete-group"
          onPress={() => {
            void perform($, options, {
              action: 'delete-group',
              id: current.groupId,
            });
          }}
        >
          Ta bort grupp
        </Button>
      )}
    </Box>
  );
}

/** Sending exists only in this Button handler, with the selected recipient names shown beside it. */
export function drawMessage(
  $: EngineInterface,
  elements: Surface,
  current: View,
  options: PluginOptions,
) {
  const { Box, Text, Input, Button } = elements;
  return (
    <Box flexDirection="column">
      <Text>
        Mottagare:{' '}
        {current.selected
          .map(
            (key) =>
              current.snapshot?.chats.find((chat) => chat.key === key)?.title ??
              key,
          )
          .join(', ') || 'inga'}
      </Text>
      <Input
        key="message"
        onSubmit={() => {}}
        label="Meddelande"
        rows={4}
        value={current.message}
        onInput={(message) => {
          void update($, view, (state) => ({ ...state, message }));
        }}
      />
      {!current.busy &&
        current.message.trim() &&
        current.selected.length > 0 && (
          <Button
            key="send"
            variant="primary"
            onPress={() => {
              void sendSelected($, options);
            }}
          >
            Skicka till {current.selected.length} chattar
          </Button>
        )}
      <Text dimColor>
        pending/accepted betyder köat. delivered är ett leveranskvitto, inte att
        uppgiften är utförd.
      </Text>
    </Box>
  );
}
