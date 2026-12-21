// The sandbox exposes only the native folder picker and validated provider navigation.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('commandCentral', {
  chooseFolder: (purpose) =>
    ipcRenderer.invoke(
      'command-central:choose-folder',
      purpose === 'register' ? 'register' : 'project',
    ),
  openChat: (href) => ipcRenderer.invoke('command-central:open-chat', href),
});
