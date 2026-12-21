import { dialog, ipcMain } from 'electron';

const TITLES = {
  project: 'Välj projektmapp',
  register: 'Välj mapp för beställningsregistret',
};

/** Exposes the native directory dialog only to the owning window on the verified local origin. */
export function registerFolderPicker(window, origin) {
  ipcMain.handle('command-central:choose-folder', async (event, purpose) => {
    if (
      event.sender !== window.webContents ||
      !event.senderFrame ||
      new URL(event.senderFrame.url).origin !== origin
    )
      throw new Error('Folder picker requires the local dashboard');
    const selected = await dialog.showOpenDialog(window, {
      title: TITLES[purpose] ?? TITLES.project,
      properties: ['openDirectory'],
    });
    return selected.canceled ? null : (selected.filePaths[0] ?? null);
  });
}
