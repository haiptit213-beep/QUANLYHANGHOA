// Chỉ trang cài đặt (file cục bộ) được dùng cầu nối này
const { contextBridge, ipcRenderer } = require('electron');
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('kho', {
    getConfig: () => ipcRenderer.invoke('kho:get-config'),
    saveConfig: url => ipcRenderer.invoke('kho:save-config', url),
  });
}
