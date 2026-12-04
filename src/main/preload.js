// The only bridge between the page and the main process.

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  library: {
    load: () => ipcRenderer.invoke('library:load'),
    addFolder: () => ipcRenderer.invoke('library:add-folder'),
    addFiles: () => ipcRenderer.invoke('library:add-files'),
    addPaths: (paths) => ipcRenderer.invoke('library:add-paths', paths),
    rescan: () => ipcRenderer.invoke('library:rescan'),
    cancelScan: () => ipcRenderer.send('library:cancel-scan'),
    remove: (ids) => ipcRenderer.invoke('library:remove', ids),
    updateTrack: (id, patch) => ipcRenderer.send('library:update-track', id, patch),
    showInFolder: (id) => ipcRenderer.send('library:show-in-folder', id),
    importCover: () => ipcRenderer.invoke('library:import-cover'),
    onScanProgress: (callback) => subscribe('library:scan-progress', callback),
  },
  state: {
    save: (state) => ipcRenderer.send('state:save', state),
    saveSync: (state) => ipcRenderer.sendSync('state:save-sync', state),
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
    close: () => ipcRenderer.send('win:close'),
    setMode: (mode) => ipcRenderer.invoke('win:set-mode', mode),
    reveal: () => ipcRenderer.send('win:reveal'),
    setMiniOnTop: (onTop) => ipcRenderer.send('win:set-mini-on-top', onTop),
    onMaximized: (callback) => subscribe('win:maximized', callback),
  },
  // Dropped File objects don't expose their path to the page; resolve it here.
  pathForFile: (file) => webUtils.getPathForFile(file),
});
