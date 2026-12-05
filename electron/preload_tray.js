'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 托盘弹出菜单只暴露这几条：读状态、发动作、报高度、关自己
contextBridge.exposeInMainWorld('__trayAPI', {
  getState: () => ipcRenderer.invoke('tray_state'),
  action: (name) => ipcRenderer.send('tray_action', String(name || '')),
  ready: (height) => ipcRenderer.send('tray_ready', height),
  hide: () => ipcRenderer.send('tray_hide'),

  onState: (callback) => {
    const handler = (_e, state) => callback(state);
    ipcRenderer.on('tray:state', handler);
    return () => ipcRenderer.removeListener('tray:state', handler);
  },

  onShown: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('tray:shown', handler);
    return () => ipcRenderer.removeListener('tray:shown', handler);
  },
});
