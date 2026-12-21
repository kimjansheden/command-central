import { ipcMain, shell } from 'electron';
import { createDeepLinkBuilder } from './deepLinks.mjs';

const links = createDeepLinkBuilder({
  isExistingDirectory: () => false,
  knownProjectFolders: () => [],
});

/** Opens provider links from the foreground client; the canonical validator also limits this IPC capability. */
export function registerChatOpener(window, origin) {
  ipcMain.handle('command-central:open-chat', async (event, href) => {
    if (
      event.sender !== window.webContents ||
      !event.senderFrame ||
      new URL(event.senderFrame.url).origin !== origin
    )
      throw new Error('Chat opening requires the local dashboard');
    if (typeof href !== 'string') throw new Error('Invalid chat link');
    const link = links.validate(href);
    if (!link.ok) throw new Error('Invalid chat link');
    await shell.openExternal(link.link);
  });
}
