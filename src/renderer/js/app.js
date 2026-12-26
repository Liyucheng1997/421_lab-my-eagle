// 入口：搭界面、连主进程、快捷键、拖放导入、右键菜单
import { h, esc, bus, fmtNum, modKey, keyLabel, FILE_MANAGER, SYSTEM_TRASH } from './util.js';
import { icon } from './icons.js';
import { state, setLibrary, setMeta, applyItems, setSection, select, selectedItems, clearSelection, setLayout, folderPath, folderSubtree, applyTaken, toggleCalendar, calendarOpen } from './store.js';
import { initSidebar, footer, folderMenu, newFolder } from './sidebar.js';
import { initToolbar, focusSearch, syncInspectorButton } from './toolbar.js';
import { initGrid, navigate, cardAt, relayout } from './grid.js';
import { initCalendar } from './libcal.js';
import { initInspector, folderPicker } from './inspector.js';
import { openViewer, isViewerOpen } from './viewer.js';
import { initTagsPage, showWelcome, openSettings, cleanErr } from './pages.js';
import { enqueue } from './thumbs.js';
import { initUpdate } from './update.js';
import { initAI, toggleAI, isAIOpen } from './ai.js';
import { toast, menu, contextMenu, confirmBox, promptBox, isModalOpen, closePopovers } from './ui.js';
import { droppedPaths, droppedLibraryIds, draggingOwn } from './dnd.js';
import { initNav } from './nav.js';
import { initPhone } from './phone.js';

const app = document.getElementById('app');
const mag = window.mag;

// ---------- 主题 ----------
const media = matchMedia('(prefers-color-scheme: dark)');
function applyTheme(theme) {
  try {
    localStorage.setItem('magpie-theme', theme);
  } catch {}
  const dark = theme === 'dark' || (theme === 'system' && media.matches);
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  mag.settings.set({ theme });
  mag.app.setOverlay(dark);
}
media.addEventListener('change', () => applyTheme(localStorage.getItem('magpie-theme') || 'system'));

// ---------- 操作 ----------
const currentFolder = () => (state.section.startsWith('folder:') ? state.section.slice(7) : null);

async function run(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'success');
    return r;
  } catch (e) {
    toast(cleanErr(e), 'error', 4000);
  }
}

const importedMsg = (ids) => (ids && ids.length ? `已导入 ${fmtNum(ids.length)} 个素材` : '没有导入任何文件');

function afterImport(ids) {
  if (!ids || !ids.length) return;
  // 导入后跳到能看到新素材的位置并选中
  const folder = currentFolder();
  if (!folder && !['all', 'uncategorized', 'untagged'].includes(state.section)) setSection('all');
  setTimeout(() => select(ids.filter((id) => state.items.has(id))), 150);
}

async function importDialog(opts = {}) {
  const ids = await run(() => mag.import.dialog({ folderId: opts.folderId ?? currentFolder(), folder: opts.folder }), importedMsg);
  afterImport(ids);
}

async function importClipboard() {
  const ids = await run(() => mag.import.clipboard(currentFolder()), importedMsg);
  afterImport(ids);
}

async function importUrl() {
  const url = await promptBox({ title: '从网址导入', message: '粘贴图片或文件的直链地址（右键图片 → 复制图片地址）。', placeholder: 'https://example.com/photo.jpg', okText: '导入' });
  if (!url) return;
  toast('正在下载…');
  const id = await run(() => mag.import.url(url, { folderId: currentFolder() }), '已导入 1 个素材');
  if (id) afterImport([id]);
}

function importMenu(anchor) {
  menu(
    [
      { label: '导入文件…', icon: 'file', shortcut: 'Ctrl+O', action: () => importDialog() },
      { label: '导入文件夹…', icon: 'folderOpen', action: () => importDialog({ folder: true }) },
      { label: '从剪贴板粘贴', icon: 'clipboard', shortcut: 'Ctrl+V', action: importClipboard },
      { label: '从网址导入…', icon: 'globe', action: importUrl },
    ],
    { anchor }
  );
}

async function deleteItems(ids) {
  if (!ids.length) return;
  const items = ids.map((id) => state.items.get(id)).filter(Boolean);
  if (items.every((i) => i.isDeleted)) {
    const ok = await confirmBox({ title: `彻底删除 ${items.length} 个素材？`, message: `文件会从素材库移到${SYSTEM_TRASH}，万一删错还能从那里找回。`, okText: '彻底删除', danger: true });
    if (ok) run(() => mag.items.destroy(ids), `已彻底删除 ${items.length} 个素材`);
    return;
  }
  await mag.items.trash(ids);
  toast(`已把 ${ids.length} 个素材移到回收站`, 'success');
}
bus.on('items:trash', deleteItems);

async function emptyTrash() {
  const ids = [...state.items.values()].filter((i) => i.isDeleted).map((i) => i.id);
  if (!ids.length) return toast('回收站是空的');
  const ok = await confirmBox({ title: '清空回收站？', message: `${ids.length} 个素材会移到${SYSTEM_TRASH}。`, okText: '清空', danger: true });
  if (ok) run(() => mag.items.destroy(ids), '回收站已清空');
}
bus.on('trash:empty', emptyTrash);
bus.on('settings:open', (o) => openSettings({ applyTheme, ...o }));

function exportItems(ids) {
  run(() => mag.items.exportTo(ids), (n) => (n ? `已导出 ${n} 个文件` : '已取消'));
}

function copyFiles(ids) {
  run(() => mag.items.copyFiles(ids), `已复制 ${ids.length} 个文件，可以粘贴到${FILE_MANAGER}或聊天窗口`);
}

function toggleInspector(on) {
  // AI 面板占着检查器的位置时，点“信息面板”就是切回检查器
  if (isAIOpen() && !document.querySelector('.viewer')) {
    toggleAI(false);
    on = true;
  }
  // 日历占着时也一样，时间线留着
  if (calendarOpen()) {
    toggleCalendar(false, { keepSort: true });
    on = true;
  }
  const show = on ?? app.classList.contains('no-insp');
  app.classList.toggle('no-insp', !show);
  mag.settings.set({ view: { inspector: show } });
  syncInspectorButton();
  setTimeout(relayout, 0);
}

// 最右边一栏同时只放一样：AI、日历或信息面板
function calendarButton() {
  const covered = isAIOpen() && calendarOpen(); // 被 AI 盖着：关掉 AI 就露出来了
  toggleAI(false);
  if (!covered) toggleCalendar();
}

function rename() {
  if (state.selection.size !== 1) return;
  if (app.classList.contains('no-insp') || calendarOpen()) toggleInspector(true);
  setTimeout(() => {
    const el = document.querySelector('.inspector .f-name');
    if (el && !el.disabled) {
      el.focus();
      el.select();
    }
  }, 30);
}

function setRating(n) {
  const ids = [...state.selection];
  if (!ids.length) return;
  mag.items.update(ids, { star: n });
}

// ---------- 右键菜单 ----------
function itemMenu(e, id) {
  const items = selectedItems();
  const ids = items.map((i) => i.id);
  if (!ids.length) return blankMenu(e);
  const one = items.length === 1 ? items[0] : null;
  if (items.every((i) => i.isDeleted)) {
    return contextMenu(e, [
      { label: `恢复${ids.length > 1 ? ` ${ids.length} 个素材` : ''}`, icon: 'restore', action: () => run(() => mag.items.restore(ids), '已恢复') },
      { label: '彻底删除', icon: 'trash', danger: true, shortcut: 'Delete', action: () => deleteItems(ids) },
    ]);
  }
  const folder = currentFolder();
  const isImage = one && ['jpg', 'jpeg', 'png', 'bmp', 'gif', 'webp', 'jfif', 'heic', 'heif'].includes(one.ext);
  // 选中一张照片 + 一个视频：可以手动合成实况照片（照片和 MOV 分开导入过的情况）
  const livePair = items.length === 2 && (() => {
    const img = items.find((i) => ['heic', 'heif', 'jpg', 'jpeg', 'png'].includes(i.ext) && !i.liveExt);
    const vid = items.find((i) => ['mov', 'mp4', 'm4v'].includes(i.ext));
    return img && vid ? { img, vid } : null;
  })();
  contextMenu(e, [
    one && { label: '预览', icon: 'eye', shortcut: '空格', action: () => openViewer(one.id) },
    one && { label: '用默认程序打开', icon: 'external', shortcut: 'Enter', action: () => mag.items.open(one.id) },
    one && { label: '在文件夹中显示', icon: 'folderOpen', action: () => mag.items.reveal(one.id) },
    one && { label: 'AI 分析', icon: 'sparkles', shortcut: 'A', action: () => toggleAI(true) },
    one && '-',
    { label: ids.length > 1 ? `复制 ${ids.length} 个文件` : '复制文件', icon: 'copy', shortcut: 'Ctrl+C', action: () => copyFiles(ids) },
    isImage && { label: '复制图片', icon: 'image', action: () => run(() => mag.items.copyImage(one.id), '图片已复制') },
    { label: '导出到…', icon: 'download', action: () => exportItems(ids) },
    '-',
    { label: '加入文件夹…', icon: 'folderPlus', action: () => folderPicker(null, ids, { x: e.clientX, y: e.clientY }) },
    // 父文件夹里显示的素材可能在子文件夹里，移除时连子文件夹一起移出，素材才会从当前列表消失
    folder && { label: `从“${state.folderMap.get(folder)?.folder.name}”中移除`, icon: 'x', action: () => mag.items.update(ids, { removeFolders: [...folderSubtree(folder)] }) },
    {
      label: '评分',
      icon: 'star',
      children: [5, 4, 3, 2, 1, 0].map((n) => ({ label: n ? '★'.repeat(n) : '清除评分', shortcut: String(n), action: () => mag.items.update(ids, { star: n }) })),
    },
    one && { label: '重命名', icon: 'pencil', shortcut: 'F2', action: rename },
    livePair && {
      label: '合成为实况照片',
      icon: 'live',
      action: async () => {
        const ok = await confirmBox({ title: '合成为实况照片？', message: `“${livePair.vid.name}.${livePair.vid.ext}”会并进“${livePair.img.name}.${livePair.img.ext}”，作为它的动态部分；视频原来的素材会被移除（文件移进照片里，不会丢）。`, okText: '合成' });
        if (ok) run(() => mag.items.mergeLive(livePair.img.id, livePair.vid.id), '已合成实况照片，鼠标移到 LIVE 上就能播放');
      },
    },
    one?.liveExt && { label: '拆分实况照片', icon: 'live', action: () => run(() => mag.items.splitLive(one.id), '已拆成一张照片和一个视频') },
    '-',
    { label: ids.length > 1 ? `删除 ${ids.length} 个素材` : '删除', icon: 'trash', danger: true, shortcut: 'Delete', action: () => deleteItems(ids) },
  ]);
}

function blankMenu(e) {
  if (state.section === 'trash') return contextMenu(e, [{ label: '清空回收站', icon: 'trash', danger: true, action: emptyTrash }]);
  const folder = currentFolder();
  contextMenu(e, [
    { label: '导入文件…', icon: 'file', action: () => importDialog() },
    { label: '导入文件夹…', icon: 'folderOpen', action: () => importDialog({ folder: true }) },
    { label: '从剪贴板粘贴', icon: 'clipboard', shortcut: 'Ctrl+V', action: importClipboard },
    { label: '从网址导入…', icon: 'globe', action: importUrl },
    '-',
    { label: '全选', shortcut: 'Ctrl+A', action: () => select(state.view.map((i) => i.id)) },
    folder && '-',
    ...(folder ? folderMenu(folder) : []),
  ]);
}

async function libraryMenu(anchor) {
  const recent = await mag.lib.recent();
  const openLib = (fn) => async () => {
    const snap = await run(fn);
    if (snap) loadLibrary(snap);
  };
  menu(
    [
      { header: '素材库' },
      ...recent.map((r) => ({ label: r.name, icon: 'library', checked: r.path === state.meta?.root, action: r.path === state.meta?.root ? null : openLib(() => mag.lib.open(r.path)) })),
      '-',
      { label: '打开素材库…（支持 Eagle）', icon: 'folderOpen', action: openLib(() => mag.lib.open()) },
      { label: '新建素材库…', icon: 'plus', action: openLib(() => mag.lib.create({})) },
      { label: `在${FILE_MANAGER}中显示`, icon: 'external', action: () => mag.lib.reveal() },
      '-',
      { label: '设置…', icon: 'settings', shortcut: 'Ctrl+,', action: () => openSettings({ applyTheme }) },
    ],
    { anchor }
  );
}

// ---------- 搭界面 ----------
let content;
function buildUI(settings) {
  app.innerHTML = '';
  const v = settings.view || {};
  state.layout = v.layout || 'masonry';
  state.size = v.size || 220;
  state.sort = v.sort || 'btime';
  state.order = v.order || 'desc';
  state.showName = v.showName !== false;
  state.calendar = !!v.calendar && state.sort === 'taken';
  state.group = v.group || 'day';
  if (v.sidebarWidth) app.style.setProperty('--side-w', `${v.sidebarWidth}px`);
  if (v.inspector === false) app.classList.add('no-insp');

  initSidebar(app, { libraryMenu });
  initPhone(app);
  initPhone(app, 'usb');
  content = h('<main class="content"></main>');
  initToolbar(app, content, { importMenu, toggleInspector, toggleCalendar: calendarButton, toggleAI: () => toggleAI() });
  app.appendChild(content);
  initGrid(content, { onOpen: (id) => openViewer(id), onContext: (e, id) => (id ? itemMenu(e, id) : blankMenu(e)) });
  initTagsPage(content);
  initCalendar(app);
  initInspector(app, { preview: openViewer, exportItems, deleteItems, openFolder: (id) => setSection(`folder:${id}`), ai: () => toggleAI(true) });
  initAI(app);
  bus.on('ai:toggle-request', () => toggleAI());

  // 侧栏底部：导入 / 缩略图进度、设置、主题、更新
  const foot = footer();
  const progress = h('<div class="progress-card hidden"><span class="t"></span><div class="bar"><i style="width:0"></i></div></div>');
  const row = h(`<div class="side-foot-row">
    <button class="icon-btn" data-a="settings" title="${keyLabel('设置（Ctrl + ,）')}">${icon('settings')}</button>
    <button class="icon-btn" data-a="theme" title="切换深浅色"></button>
    <span class="spacer"></span>
    <button class="update-chip"></button>
  </div>`);
  foot.append(progress, row);
  const themeBtn = row.querySelector('[data-a=theme]');
  const drawThemeBtn = () => (themeBtn.innerHTML = icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'));
  drawThemeBtn();
  themeBtn.onclick = () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    drawThemeBtn();
  };
  media.addEventListener('change', drawThemeBtn);
  row.querySelector('[data-a=settings]').onclick = () => openSettings({ applyTheme }).then(() => setTimeout(drawThemeBtn, 0));
  initUpdate(row.querySelector('.update-chip'));

  let importing = null;
  let thumbs = 0;
  const drawProgress = () => {
    if (importing && importing.done < importing.total) {
      progress.classList.remove('hidden');
      progress.querySelector('.t').textContent = `正在导入 ${fmtNum(importing.done)} / ${fmtNum(importing.total)}`;
      progress.querySelector('i').style.width = `${(importing.done / importing.total) * 100}%`;
    } else if (thumbs > 0) {
      progress.classList.remove('hidden');
      progress.querySelector('.t').textContent = `正在生成缩略图，还剩 ${fmtNum(thumbs)} 个`;
      progress.querySelector('.bar').classList.add('hidden');
    } else progress.classList.add('hidden');
    if (!(importing && importing.done < importing.total) && thumbs <= 0) progress.querySelector('.bar').classList.remove('hidden');
    else if (importing && importing.done < importing.total) progress.querySelector('.bar').classList.remove('hidden');
  };
  mag.import.onProgress((p) => {
    importing = p;
    drawProgress();
  });
  bus.on('thumbs:queue', (n) => {
    thumbs = n;
    drawProgress();
  });

  setupDrop();
}

function loadLibrary(snap) {
  setLibrary(snap);
  document.title = `${snap.meta.name} - Magpie`;
  enqueue(snap.items);
}

// ---------- 拖放导入 ----------
function setupDrop() {
  let mask = null;
  let depth = 0;
  const hideMask = () => {
    depth = 0;
    mask && mask.remove();
    mask = null;
  };
  const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].some((t) => t === 'Files' || t === 'text/uri-list' || t === 'text/html');
  content.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e) || draggingOwn() || !state.meta) return;
    depth++;
    if (!mask) {
      const folder = currentFolder();
      mask = h(`<div class="drop-mask">${icon('upload')}<span>松开导入到${folder ? `“${esc(state.folderMap.get(folder)?.folder.name)}”` : '素材库'}</span></div>`);
      content.appendChild(mask);
    }
  });
  content.addEventListener('dragleave', () => {
    if (--depth <= 0) hideMask();
  });
  content.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = draggingOwn() ? 'none' : 'copy';
  });
  content.addEventListener('drop', (e) => {
    e.preventDefault();
    hideMask();
    if (droppedLibraryIds(e.dataTransfer).length) return; // 自己的素材拖回来，不重复导入
    importDrop(e.dataTransfer, currentFolder());
  });
  bus.on('drop:import', ({ dt, folderId }) => importDrop(dt, folderId));
  // 窗口其他地方拖放不要让浏览器打开文件
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());
}

async function importDrop(dt, folderId) {
  if (!state.meta) return;
  const paths = droppedPaths(dt);
  const opts = { folderId };
  if (paths.length) {
    const ids = await run(() => mag.import.paths(paths, opts), importedMsg);
    return afterImport(ids);
  }
  // 从浏览器拖来的图片：有文件内容就直接用，否则按网址下载
  const files = [...(dt.files || [])];
  if (files.length) {
    const ids = [];
    for (const f of files) {
      const id = await run(async () => mag.import.buffer(await f.arrayBuffer(), f.name || 'image.png', { folders: folderId ? [folderId] : [] }));
      if (id) ids.push(id);
    }
    toast(importedMsg(ids), 'success');
    return afterImport(ids);
  }
  const html = dt.getData('text/html');
  const uri = (dt.getData('text/uri-list') || '').split('\n').find((l) => l && !l.startsWith('#'));
  let src = null;
  const m = html && /<img[^>]+src="([^"]+)"/i.exec(html);
  if (m) src = m[1].replace(/&amp;/g, '&');
  src = src || uri;
  if (!src) return;
  toast('正在下载…');
  const id = await run(() => mag.import.url(src, { folderId, source: uri && uri !== src ? uri : undefined }), '已导入 1 个素材');
  if (id) afterImport([id]);
}

// ---------- 快捷键 ----------
function setupKeys() {
  document.addEventListener('keydown', (e) => {
    if (!state.meta || isViewerOpen() || state.section === 'phone' || state.section === 'usb') return;
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    const ctrl = modKey(e);
    const k = e.key;
    if (ctrl && k.toLowerCase() === 'f') {
      e.preventDefault();
      return focusSearch();
    }
    if (ctrl && k === ',') {
      e.preventDefault();
      return openSettings({ applyTheme });
    }
    if (ctrl && k.toLowerCase() === 'i') {
      e.preventDefault();
      return toggleInspector();
    }
    if (ctrl && k.toLowerCase() === 'o') {
      e.preventDefault();
      return importDialog();
    }
    if (ctrl && e.shiftKey && k.toLowerCase() === 'n') {
      e.preventDefault();
      return newFolder(currentFolder());
    }
    if (ctrl && (k === '=' || k === '+' || k === '-')) {
      e.preventDefault();
      return bus.emit('size:step', k === '-' ? -1 : 1);
    }
    if (typing || isModalOpen()) return;
    const sel = [...state.selection];
    if (ctrl && k.toLowerCase() === 'a') {
      e.preventDefault();
      return select(state.view.map((i) => i.id), { anchor: state.anchor });
    }
    if (ctrl && k.toLowerCase() === 'v') {
      e.preventDefault();
      return importClipboard();
    }
    if (ctrl && k.toLowerCase() === 'c' && sel.length) {
      e.preventDefault();
      return copyFiles(sel);
    }
    if (k === 'Escape') return clearSelection();
    if (k === ' ' && sel.length) {
      e.preventDefault();
      return openViewer(state.anchor && state.selection.has(state.anchor) ? state.anchor : sel[0]);
    }
    if (k === 'Enter' && sel.length === 1) {
      e.preventDefault();
      return mag.items.open(sel[0]);
    }
    if ((k === 'Delete' || k === 'Backspace') && sel.length) {
      e.preventDefault();
      return deleteItems(sel);
    }
    if (k === 'F2') {
      e.preventDefault();
      return rename();
    }
    if (/^[0-5]$/.test(k) && !ctrl && sel.length) return setRating(+k);
    if ((k === 'a' || k === 'A') && !ctrl && !e.altKey) {
      e.preventDefault();
      return toggleAI();
    }
    const dirs = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    if (dirs[k] && state.section !== 'tags') {
      e.preventDefault();
      return navigate(dirs[k], e.shiftKey);
    }
  });
}

// ---------- 启动 ----------
async function boot() {
  const settings = await mag.settings.get();
  const theme = settings.theme || localStorage.getItem('magpie-theme') || 'system';
  applyTheme(theme);
  buildUI(settings);
  setupKeys();
  initNav();

  mag.lib.onItems((d) => {
    applyItems(d);
    enqueue(d.upsert);
  });
  mag.lib.onMeta(setMeta);
  mag.lib.onTaken(applyTaken);

  const loading = h(`<div class="welcome"><div class="drag-strip drag"></div><div class="loading-lib"><div class="spinner"></div><span>正在打开素材库…</span></div></div>`);
  document.body.appendChild(loading);
  mag.lib.onLoading(({ done, total }) => (loading.querySelector('span').textContent = `正在读取素材 ${fmtNum(done)} / ${fmtNum(total)}`));
  const res = await mag.lib.startup();
  loading.remove();
  if (res.ok) loadLibrary(res);
  else showWelcome({ recent: res.recent, defaultDir: res.defaultDir, error: res.error, onOpen: loadLibrary });
}

boot();
