const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('privateBrowsing', {
    command: (name, value) => ipcRenderer.invoke('private:command', name, value),
    onState: callback => { ipcRenderer.on('private:state', (_event, state) => callback(state)); },
    onFocusAddress: callback => { ipcRenderer.on('private:focus-address', () => callback()); },
  });
}
