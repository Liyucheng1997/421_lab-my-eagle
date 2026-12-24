// 后退 / 前进（像浏览器一样）：鼠标侧键、键盘上的“浏览器后退/前进”键、Alt + ← / →。
//
// 为什么以前侧键没反应：浏览器里侧键能后退，是因为浏览器自己有一份网页历史；Electron 应用是单页应用，
// 整个界面只有一个页面，没有历史可退，侧键事件发进来了也没人处理。所以这里自己记一份“去过哪里”的历史：
// 切换的分区 / 文件夹 / 标签，以及打开的查看器。
//
// 侧键会从三条路进来，都接上，并在极短时间内去重：
//   1. 网页里的 mouseup，button 3 = 后退、4 = 前进（大多数鼠标）
//   2. 主进程的 app-command（Windows 的 WM_APPCOMMAND，鼠标驱动 / 宏把侧键映射成“浏览器后退”时走这里）
//   3. 键盘事件 BrowserBack / BrowserForward / Alt + 方向键（宏模拟按键时走这里）
// Mac 上按习惯用 ⌘[ / ⌘]，Option + 方向键留给输入框按词移动；触控板横扫由主进程的 swipe 事件送来。
import { bus, isMac } from './util.js';
import { state, setSection } from './store.js';
import { isViewerOpen, isGuestViewer, openViewer, closeViewer } from './viewer.js';
import { isRecallOpen, closeRecall } from './recall.js';
import { isModalOpen, closePopovers } from './ui.js';

let hist = [];
let pos = -1;
let moving = false;
let root = null;
let viewerId = null;

const cur = () => hist[pos];

function push(entry) {
  hist = hist.slice(0, pos + 1);
  hist.push(entry);
  if (hist.length > 100) hist.shift();
  pos = hist.length - 1;
}

function valid(entry) {
  const s = entry.section;
  if (s.startsWith('folder:')) return state.folderMap.has(s.slice(7));
  if (s.startsWith('tag:')) return (state.counts.tags.get(s.slice(4)) || 0) > 0;
  return true;
}

function apply(entry) {
  moving = true;
  try {
    if (isViewerOpen() && !entry.viewer) closeViewer();
    if (state.section !== entry.section) setSection(entry.section);
    if (entry.viewer && state.items.has(entry.viewer)) openViewer(entry.viewer);
  } finally {
    moving = false;
  }
}

function go(step) {
  // 菜单 / 弹窗开着时，侧键后退先把它关掉
  if (step < 0 && document.querySelector('.popover')) return closePopovers();
  if (isModalOpen()) return;
  // 手机照片的预览、回顾和抽卡盖在页面上：后退先关掉最上面那层，前进不穿过去
  if (isGuestViewer()) return void (step < 0 && closeViewer());
  if (isRecallOpen()) return void (step < 0 && closeRecall());
  let i = pos + step;
  while (i >= 0 && i < hist.length && !valid(hist[i])) i += step; // 删掉的文件夹 / 标签跳过
  if (i < 0 || i >= hist.length) return;
  pos = i;
  apply(hist[i]);
}

export const goBack = () => go(-1);
export const goForward = () => go(1);

let lastAt = 0;
let lastDir = '';
function trigger(dir) {
  const now = performance.now();
  if (dir === lastDir && now - lastAt < 150) return; // 同一次按键从多条路进来，只算一次
  lastAt = now;
  lastDir = dir;
  if (dir === 'back') goBack();
  else goForward();
}

export function initNav() {
  bus.on('section', () => {
    if (state.meta?.root !== root) {
      // 换了素材库：历史从头记
      root = state.meta?.root || null;
      hist = [{ section: state.section, viewer: null }];
      pos = 0;
      return;
    }
    if (moving || cur()?.section === state.section) return;
    push({ section: state.section, viewer: null });
  });
  bus.on('viewer:item', (id) => {
    viewerId = id;
    if (!moving && cur()?.viewer) cur().viewer = id; // 查看器里左右翻，只更新当前这条
  });
  bus.on('viewer:open', () => {
    if (!moving) push({ section: state.section, viewer: viewerId });
  });
  bus.on('viewer:close', () => {
    // 按 Esc / 返回按钮关掉查看器 = 后退一步，之后侧键“前进”还能回到这张图
    if (!moving && cur()?.viewer && pos > 0) pos--;
  });

  const isSide = (e) => e.button === 3 || e.button === 4;
  document.addEventListener('mousedown', (e) => isSide(e) && e.preventDefault(), true);
  document.addEventListener(
    'mouseup',
    (e) => {
      if (!isSide(e)) return;
      e.preventDefault();
      e.stopPropagation();
      trigger(e.button === 3 ? 'back' : 'forward');
    },
    true
  );
  document.addEventListener(
    'keydown',
    (e) => {
      let dir = null;
      if (isMac) {
        if (e.metaKey && !e.shiftKey && e.key === '[') dir = 'back';
        else if (e.metaKey && !e.shiftKey && e.key === ']') dir = 'forward';
      } else if (e.key === 'BrowserBack' || (e.altKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft')) dir = 'back';
      else if (e.key === 'BrowserForward' || (e.altKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight')) dir = 'forward';
      if (!dir) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      trigger(dir);
    },
    true
  );
  window.mag.app.onNav(trigger);
}
