// Ứng dụng desktop: mở web app quản lý kho (đã triển khai trên Cloudflare) trong cửa sổ riêng.
// Địa chỉ máy chủ lưu ở config.json trong thư mục dữ liệu người dùng; đổi qua menu "Hệ thống > Đổi địa chỉ máy chủ".
const { app, BrowserWindow, Menu, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const configFile = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch { return {}; }
}
function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2));
}
function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !local) return null; // chỉ cho http với máy chạy thử
    return u.origin;
  } catch { return null; }
}

let win;
function serverUrl() {
  return normalizeUrl(process.env.KHO_URL) || normalizeUrl(readConfig().serverUrl);
}

function openSetup() {
  win.loadFile(path.join(__dirname, 'setup.html'));
}

function openApp() {
  const url = serverUrl();
  if (!url) return openSetup();
  win.loadURL(url).catch(() => {});
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: 'Quản lý kho hàng',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Liên kết ra ngoài máy chủ thì mở bằng trình duyệt mặc định
  win.webContents.setWindowOpenHandler(({ url }) => {
    const base = serverUrl();
    if (base && url.startsWith(base)) return { action: 'allow' };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const base = serverUrl();
    if (url.startsWith('file:') || (base && url.startsWith(base))) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3: bị hủy do chuyển trang
    dialog.showMessageBox(win, {
      type: 'error',
      title: 'Không kết nối được',
      message: `Không mở được ${url}\n(${desc})`,
      buttons: ['Thử lại', 'Đổi địa chỉ máy chủ'],
    }).then(r => (r.response === 0 ? openApp() : openSetup()));
  });

  openApp();
}

ipcMain.handle('kho:get-config', () => ({ serverUrl: serverUrl() || '' }));
ipcMain.handle('kho:save-config', (_e, raw) => {
  const url = normalizeUrl(raw);
  if (!url) return { ok: false, error: 'Địa chỉ không hợp lệ (cần https://...)' };
  writeConfig({ ...readConfig(), serverUrl: url });
  openApp();
  return { ok: true };
});

const menu = Menu.buildFromTemplate([
  {
    label: 'Hệ thống',
    submenu: [
      { label: 'Trang chủ', accelerator: 'CmdOrCtrl+H', click: () => openApp() },
      { label: 'Đổi địa chỉ máy chủ…', click: () => openSetup() },
      { type: 'separator' },
      { label: 'In trang', accelerator: 'CmdOrCtrl+P', click: () => win.webContents.print() },
      { type: 'separator' },
      { role: 'quit', label: 'Thoát' },
    ],
  },
  {
    label: 'Xem',
    submenu: [
      { role: 'back', label: 'Quay lại', accelerator: 'Alt+Left', click: () => win.webContents.navigationHistory.goBack() },
      { role: 'reload', label: 'Tải lại' },
      { type: 'separator' },
      { role: 'zoomIn', label: 'Phóng to' },
      { role: 'zoomOut', label: 'Thu nhỏ' },
      { role: 'resetZoom', label: 'Cỡ chữ mặc định' },
      { role: 'togglefullscreen', label: 'Toàn màn hình' },
      { role: 'toggleDevTools', label: 'Công cụ nhà phát triển' },
    ],
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(menu);
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
