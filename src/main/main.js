const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, nativeTheme, net, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const settings = require('./settings');
const library = require('./library');
const updater = require('./update-service');
const ai = require('./ai');
const heic = require('./heic');
const mac = require('./mac');
const clipboard = require('./clipboard');

const isMac = process.platform === 'darwin';
const isDev = process.argv.includes('--dev');
// 测试用：MAGPIE_USER_DATA 指定一个独立的配置目录，不碰正在用的那份
if (process.env.MAGPIE_USER_DATA) app.setPath('userData', process.env.MAGPIE_USER_DATA);
require('./device-files').declare();
let win = null;
let forceClose = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Windows 标题栏与渲染层的 --bg、--text 和 --bar-h 保持一致。
const OVERLAY = {
  light: { color: '#f4f3f0', symbolColor: '#242321', height: 64 },
  dark: { color: '#1b1a19', symbolColor: '#f3f2ef', height: 64 },
};

function createWindow() {
  const s = settings.get();
  const { width, height, x, y, maximized } = s.window;
  // 上次的位置不在任何屏幕里时（拔了显示器），不用它
  const visible = x != null && screen.getAllDisplays().some((d) => {
    const b = d.workArea;
    return x >= b.x - 50 && y >= b.y - 50 && x < b.x + b.width && y < b.y + b.height;
  });
  nativeTheme.themeSource = s.theme || 'system';
  const overlay = nativeTheme.shouldUseDarkColors ? OVERLAY.dark : OVERLAY.light;
  win = new BrowserWindow({
    width,
    height,
    x: visible ? x : undefined,
    y: visible ? y : undefined,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Magpie',
    backgroundColor: overlay.color,
    icon: path.join(__dirname, '../../build/icon.png'),
    titleBarStyle: 'hidden',
    // Mac 用系统自己的三个圆按钮，放到 64px 高的顶栏中间
    ...(isMac ? { trafficLightPosition: { x: 20, y: 25 } } : { titleBarOverlay: overlay }),
    webPreferences: {
      preload: path.join(__dirname, '../preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      plugins: true, // 预览 PDF
    },
  });
  if (maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });

  // 外部链接用系统浏览器打开，不在窗口里跳转
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // 鼠标侧键（后退 / 前进）、键盘上的浏览器后退键：Windows 发的是 WM_APPCOMMAND，
  // Electron 不会替单页应用做任何事，要自己转给界面处理
  win.on('app-command', (_e, cmd) => {
    if (cmd === 'browser-backward') send('app:nav', 'back');
    else if (cmd === 'browser-forward') send('app:nav', 'forward');
  });

  win.on('swipe', (_e, dir) => { // Mac 触控板横扫
    if (dir === 'left') send('app:nav', 'back');
    else if (dir === 'right') send('app:nav', 'forward');
  });

  const saveBounds = () => {
    if (!win || win.isDestroyed() || win.isFullScreen()) return;
    const maximized = win.isMaximized();
    if (maximized || win.isMinimized()) return settings.set({ window: { maximized } });
    settings.set({ window: { ...win.getBounds(), maximized: false } });
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('maximize', saveBounds);
  win.on('unmaximize', saveBounds);
  win.on('close', async (e) => {
    if (forceClose) return;
    e.preventDefault();
    forceClose = true;
    ai.shutdown();
    await library.saveCache().catch(() => library.flush().catch(() => {}));
    settings.flush();
    win.close();
  });
  win.on('closed', () => (win = null));
}

function applyOverlay() {
  if (isMac || !win || win.isDestroyed()) return;
  try {
    win.setTitleBarOverlay(nativeTheme.shouldUseDarkColors ? OVERLAY.dark : OVERLAY.light);
  } catch {}
}
nativeTheme.on('updated', applyOverlay);

// ---------- 素材库 ----------
async function openLibrary(dir) {
  const snap = await library.open(dir, (done, total) => send('lib:loading', { done, total }));
  settings.addRecent(dir);
  return snap;
}

function defaultLibraryDir() {
  return path.join(app.getPath('pictures'), 'Magpie.library');
}

function recentList() {
  return settings.get().recentLibraries.filter((p) => library.isLibrary(p)).map((p) => ({ path: p, name: path.basename(p).replace(/\.library$/i, '') }));
}

// ---------- 网址下载 ----------
const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif',
  'image/bmp': 'bmp', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/tiff': 'tif', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'application/pdf': 'pdf',
};

async function download(url, opts = {}) {
  url = String(url).trim();
  let buf;
  let type = '';
  let fileName = '';
  if (url.startsWith('data:')) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new Error('无法识别的 data 地址');
    type = m[1] || '';
    buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
    fileName = '粘贴的图片';
  } else {
    if (!/^https?:\/\//i.test(url)) throw new Error('只支持 http / https 地址');
    const res = await net.fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Magpie/1.0', Referer: opts.referer || new URL(url).origin + '/' } });
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
    type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (type.startsWith('text/html')) throw new Error('这个网址是网页，不是图片或文件');
    buf = Buffer.from(await res.arrayBuffer());
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    try {
      fileName = m ? decodeURIComponent(m[1]) : decodeURIComponent(path.basename(new URL(url).pathname));
    } catch {
      fileName = '';
    }
  }
  let ext = path.extname(fileName).slice(1).toLowerCase();
  const typeExt = MIME_EXT[type];
  if (typeExt && (!ext || ext.length > 5 || !/^[a-z0-9]+$/.test(ext))) ext = typeExt;
  if (!ext) ext = typeExt || 'bin';
  let base = path.basename(fileName, path.extname(fileName)) || '网络图片';
  if (/^[\w-]{20,}$/.test(base) || base.length > 80) base = base.slice(0, 40);
  return library.importBuffer(buf, `${base}.${ext}`, { folders: opts.folderId ? [opts.folderId] : [], url: opts.source || (url.startsWith('data:') ? '' : url) });
}

// ---------- 剪贴板 ----------
async function importClipboard(folderId) {
  // 资源管理器里复制的文件
  const files = await readClipboardFiles();
  if (files.length) return library.importPaths(files, { folderId }, (d, t) => send('import:progress', { done: d, total: t }));
  const png = await clipboard.readImage();
  if (png) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    return [await library.importBuffer(png, `截图 ${stamp}.png`, { folders: folderId ? [folderId] : [] })];
  }
  const text = (await clipboard.readText()).trim();
  if (/^(https?:\/\/|data:image\/)/i.test(text)) return [await download(text, { folderId })];
  if (await clipboard.isEmpty()) throw new Error('剪贴板是空的');
  throw new Error('剪贴板里没有可导入的图片、文件或网址');
}

function readClipboardFiles() {
  if (isMac) return mac.readClipboardFiles();
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err) return resolve([]);
      resolve(stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && fs.existsSync(s)));
    });
  });
}

function copyFiles(paths) {
  if (isMac) return mac.copyFiles(paths);
  return new Promise((resolve, reject) => {
    const list = paths.map((p) => `'${p.replace(/'/g, "''")}'`).join(',');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Set-Clipboard -LiteralPath ${list}`], { windowsHide: true, timeout: 8000 }, (err) => (err ? reject(err) : resolve()));
  });
}

// ---------- IPC ----------
function register() {
  library.init({ emit: send, cacheDir: app.getPath('userData') });
  require('./phone').register({ app, ipcMain, safeStorage: require('electron').safeStorage, library, send });
  require('./usb').register({ app, ipcMain, library, send });
  updater.register(ipcMain);
  ai.init({ userDir: app.getPath('userData'), send, getSettings: settings.get });
  ai.register(ipcMain);

  ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, packaged: app.isPackaged, portable: !!process.env.PORTABLE_EXECUTABLE_DIR }));
  ipcMain.handle('app:pickFolder', async (_e, title, from) => {
    const r = await dialog.showOpenDialog(win, { title, defaultPath: from || undefined, properties: ['openDirectory', 'createDirectory'], buttonLabel: '保存到这里' });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => {
    const s = settings.set(patch);
    if (patch.theme) {
      nativeTheme.themeSource = patch.theme;
      applyOverlay();
    }
    return s;
  });
  ipcMain.handle('app:openExternal', (_e, url) => /^https?:/i.test(url) && shell.openExternal(url));
  ipcMain.on('app:overlay', (_e, dark) => {
    try {
      !isMac && win && win.setTitleBarOverlay(dark ? OVERLAY.dark : OVERLAY.light);
    } catch {}
  });

  // 素材库
  ipcMain.handle('lib:startup', async () => {
    const last = settings.get().lastLibrary;
    if (last && library.isLibrary(last)) {
      try {
        return { ok: true, ...(await openLibrary(last)) };
      } catch (e) {
        return { ok: false, error: e.message, recent: recentList(), defaultDir: defaultLibraryDir() };
      }
    }
    return { ok: false, recent: recentList(), defaultDir: defaultLibraryDir() };
  });
  ipcMain.handle('lib:recent', () => recentList());
  ipcMain.handle('lib:open', async (_e, dir) => {
    if (!dir) {
      // 装了 Eagle 的 Mac 会把 .library 当成一个文件，treatPackageAsDirectory 让它仍能当文件夹选中
      const r = await dialog.showOpenDialog(win, { title: '打开素材库', properties: ['openDirectory', 'treatPackageAsDirectory'], buttonLabel: '打开素材库' });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    return openLibrary(dir);
  });
  ipcMain.handle('lib:create', async (_e, opts = {}) => {
    let dir = opts.dir;
    if (!dir) {
      const r = await dialog.showSaveDialog(win, { title: '新建素材库', defaultPath: defaultLibraryDir(), buttonLabel: '创建', properties: ['createDirectory', 'showOverwriteConfirmation'] });
      if (r.canceled || !r.filePath) return null;
      dir = r.filePath;
    }
    if (!/\.library$/i.test(dir)) dir += '.library';
    if (fs.existsSync(dir) && fs.readdirSync(dir).length && !library.isLibrary(dir)) throw new Error('这个位置已经有同名文件夹了，请换个名字');
    if (!library.isLibrary(dir)) await library.create(dir);
    return openLibrary(dir);
  });
  ipcMain.handle('lib:reveal', () => {
    const dir = library.current();
    if (!dir) return;
    if (isMac) shell.showItemInFolder(dir); // 直接打开会被 Eagle 接管
    else return shell.openPath(dir);
  });
  ipcMain.handle('lib:snapshot', () => library.snapshot());

  // 导入
  const progress = (done, total) => send('import:progress', { done, total });
  ipcMain.handle('import:paths', (_e, paths, opts) => library.importPaths(paths, opts || {}, progress));
  ipcMain.handle('import:dialog', async (_e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, { title: opts.folder ? '导入文件夹' : '导入文件', properties: opts.folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'] });
    if (r.canceled || !r.filePaths.length) return [];
    return library.importPaths(r.filePaths, { folderId: opts.folderId }, progress);
  });
  ipcMain.handle('import:url', (_e, url, opts) => download(url, opts || {}));
  ipcMain.handle('import:clipboard', (_e, folderId) => importClipboard(folderId));
  ipcMain.handle('import:buffer', (_e, buf, name, opts) => library.importBuffer(Buffer.from(buf), name, opts || {}));

  // 素材
  ipcMain.handle('items:update', (_e, ids, patch) => library.update(ids, patch));
  ipcMain.handle('items:derived', (_e, id, d) => library.setDerived(id, d));
  ipcMain.handle('items:trash', (_e, ids) => library.trash(ids, true));
  ipcMain.handle('items:restore', (_e, ids) => library.trash(ids, false));
  ipcMain.handle('items:destroy', (_e, ids) => library.destroy(ids));
  ipcMain.handle('items:open', (_e, id) => {
    const p = library.filePathOf(id);
    return p ? shell.openPath(p) : '';
  });
  ipcMain.handle('items:reveal', (_e, id) => {
    const p = library.filePathOf(id);
    if (p) shell.showItemInFolder(p);
  });
  ipcMain.handle('items:export', async (_e, ids) => {
    const r = await dialog.showOpenDialog(win, { title: '导出到…', properties: ['openDirectory', 'createDirectory'], buttonLabel: '导出到这里' });
    if (r.canceled || !r.filePaths[0]) return 0;
    const n = await library.exportTo(ids, r.filePaths[0]);
    shell.openPath(r.filePaths[0]);
    return n;
  });
  ipcMain.handle('items:copyFiles', (_e, ids) => copyFiles(ids.map((id) => library.filePathOf(id)).filter(Boolean)));
  // HEIC 解码成 JPEG：max 是长边上限（0 = 原尺寸）
  ipcMain.handle('items:decode', async (_e, id, max) => {
    const p = library.filePathOf(id);
    if (!p) throw new Error('找不到素材');
    const r = await heic.decode(p, max || 0);
    return { width: r.width, height: r.height, jpeg: r.jpeg };
  });
  ipcMain.handle('items:mergeLive', (_e, imageId, videoId) => library.mergeLive(imageId, videoId));
  ipcMain.handle('items:splitLive', (_e, id) => library.splitLive(id));
  ipcMain.handle('items:copyImage', async (_e, id) => {
    const p = library.filePathOf(id);
    let img = p ? nativeImage.createFromPath(p) : null;
    if ((!img || img.isEmpty()) && p && /\.hei[cf]$/i.test(p)) img = nativeImage.createFromBuffer((await heic.decode(p, 0)).jpeg);
    if (!img || img.isEmpty()) throw new Error('这个格式不能作为图片复制，试试“复制文件”');
    await clipboard.writeImage(img);
  });
  ipcMain.on('items:startDrag', (e, ids) => {
    const files = ids.map((id) => library.filePathOf(id)).filter(Boolean);
    if (!files.length) return;
    const thumb = library.thumbPathOf(ids[0]) || files[0];
    let icon = nativeImage.createFromPath(thumb);
    if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.png'));
    else icon = icon.resize({ width: 96 });
    e.sender.startDrag({ files, file: files[0], icon });
  });

  // 文件夹与标签
  ipcMain.handle('folders:create', (_e, name, parentId) => library.createFolder(name, parentId));
  ipcMain.handle('folders:update', (_e, id, patch) => library.updateFolder(id, patch));
  ipcMain.handle('folders:delete', (_e, id) => library.deleteFolder(id));
  ipcMain.handle('folders:move', (_e, id, targetId, position) => library.moveFolder(id, targetId, position));
  ipcMain.handle('tags:rename', (_e, from, to) => library.renameTag(from, to));
  ipcMain.handle('tags:delete', (_e, tag) => library.deleteTag(tag));
  ipcMain.handle('tags:star', (_e, tag, on) => library.starTag(tag, on));
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(isMac ? mac.menu() : null);
  register();
  createWindow();
  updater.init({
    send,
    beforeInstall: () => {
      forceClose = true;
      library.flush().catch(() => {});
      settings.flush();
    },
  });
});

app.on('before-quit', () => {
  ai.shutdown();
  heic.shutdown();
  settings.flush();
});
app.on('window-all-closed', () => app.quit());
