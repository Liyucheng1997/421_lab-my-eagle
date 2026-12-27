// 拖放识别：拖进来的是素材库自己的素材（从网格拖出）还是外部文件 / 网页图片
import { state as S } from './store.js';
const state = () => S;

const INFO_RE = /[\\/]images[\\/]([A-Z0-9]+)\.info[\\/]/i;

export function droppedPaths(dt) {
  return [...(dt.files || [])].map((f) => window.mag.app.pathForFile(f)).filter(Boolean);
}

// 拖进来的文件如果在当前素材库的 images 目录里，就返回对应的素材 ID
export function droppedLibraryIds(dt) {
  const root = state().meta?.root;
  if (!root) return [];
  const norm = (p) => p.replace(/\//g, '\\').toLowerCase();
  const base = norm(root);
  const ids = [];
  for (const p of droppedPaths(dt)) {
    if (!norm(p).startsWith(base)) continue;
    const m = INFO_RE.exec(p);
    if (m && state().items.has(m[1])) ids.push(m[1]);
  }
  if (!ids.length && window.__magpieDrag && !dt.files?.length) return window.__magpieDrag.ids;
  return [...new Set(ids)];
}

// 系统拖放结束后窗口会重新收到鼠标移动，这时清掉“正在拖素材”的标记
window.addEventListener('mousemove', (e) => {
  if (window.__magpieDrag && Date.now() - window.__magpieDrag.time > 300) window.__magpieDrag = null;
  if (window.__magpiePhoneDrag && Date.now() - window.__magpiePhoneDrag > 300) window.__magpiePhoneDrag = null;
});

// dragover 时还拿不到文件路径，只能看是不是刚从网格拖出去的
export const draggingOwn = () => !!window.__magpieDrag;
