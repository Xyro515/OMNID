const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  command: (name, arg) => ipcRenderer.invoke('command', name, arg),
  subscribe: listener => {
    ipcRenderer.on('state', (_event, state) => listener(state));
  },
  onFocusAddress: listener => {
    ipcRenderer.on('focus-address', () => listener());
  },
  onLibrary: listener => { ipcRenderer.on('library-open', (_event, section) => listener(section)); },
  onDownloads: listener => { ipcRenderer.on('downloads-changed', () => listener()); },
});
