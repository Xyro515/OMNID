const { contextBridge, ipcRenderer } = require('electron');

// The main process separately checks the exact shell URL and frame on every command.
if (process.isMainFrame && location.protocol === 'file:') {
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
    onSettings: listener => { ipcRenderer.on('settings-open', () => listener()); },
    onOrganizer: listener => { ipcRenderer.on('organizer-open', () => listener()); },
    onResources: listener => { ipcRenderer.on('resources-open', () => listener()); },
    engineVersion: process.versions.chrome,
  });
}
