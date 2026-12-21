import { atom, read, update } from 'claude-code';
import type { Register } from 'claude-code';
import { initialView } from '../shared/view';
import { perform, refreshOpenPanel } from './state';
import { drawCentral } from './render';

const view = atom(
  { plugin: 'command-central', key: 'view' } as const,
  initialView,
);

/** Registers one explicit panel command; reads refresh while open, sends require a Send press. */
export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'command-central',
      description: 'Öppna Command Central',
    });
    $.clock.every(30000, () => {
      void refreshOpenPanel($, options);
    });
    return next(e);
  });
  on('command.run', { command: 'command-central' }, async ($) => {
    await update($, view, (current) => ({ ...current, open: true }));
    await $.ui.open({ id: 'command-central', title: 'Command Central' });
    await perform($, options, { action: 'snapshot' });
    return { text: 'Command Central öppnad.' };
  });
  on('ui.close', { id: 'command-central' }, async ($, e, next) => {
    await update($, view, (current) => ({ ...current, open: false }));
    return next(e);
  }).catch((_, e, next) => next(e));
  on(
    'ui.render',
    { component: 'Pane', requestId: 'command-central' },
    async ($, e, next) => {
      if (e.surface !== 'desktop' && e.surface !== 'terminal') return next(e);
      const current = await read($, view);
      return drawCentral($, $.ui.resolve(e), current, options);
    },
  );
};
