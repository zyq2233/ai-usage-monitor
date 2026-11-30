const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('usage', {
  invoke: (name, input) => ipcRenderer.invoke('usage:invoke',name,input),
  subscribe: callback => {
    const listener = (_event,data) => callback(data);
    ipcRenderer.on('usage:event',listener);
    return () => ipcRenderer.removeListener('usage:event',listener);
  },
});
