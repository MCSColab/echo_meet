const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('companionApi', {
  getState: () => ipcRenderer.invoke('companion:get-state'),
  triggerPrompt: () => ipcRenderer.invoke('companion:trigger-prompt'),
  allowRecording: (options) => ipcRenderer.invoke('prompt:allow', options),
  denyRecording: () => ipcRenderer.invoke('prompt:deny'),
  stopRecording: () => ipcRenderer.invoke('companion:stop-recording'),
  openDashboard: () => ipcRenderer.invoke('companion:open-dashboard'),
  onStateChange: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('companion:state-updated', listener);
    return () => ipcRenderer.removeListener('companion:state-updated', listener);
  },
  onStartCapture: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('recorder:start-capture', listener);
    return () => ipcRenderer.removeListener('recorder:start-capture', listener);
  },
  onStopCapture: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('recorder:stop-capture', listener);
    return () => ipcRenderer.removeListener('recorder:stop-capture', listener);
  },
});
