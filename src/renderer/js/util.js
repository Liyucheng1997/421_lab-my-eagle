// 小工具：建元素、转义、格式化、事件总线
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? (n / 1024 ** i >= 100 ? 0 : 1) : 0)} ${u[i]}`;
}

export function fmtDate(t) {
  if (!t) return '—';
  const d = new Date(t);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtDuration(s) {
  s = Math.round(s || 0);
  const m = Math.floor(s / 60);
  const hh = Math.floor(m / 60);
  const p = (x) => String(x).padStart(2, '0');
  return hh ? `${hh}:${p(m % 60)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}

export const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function createBus() {
  const map = new Map();
  return {
    on(ev, fn) {
      if (!map.has(ev)) map.set(ev, new Set());
      map.get(ev).add(fn);
      return () => map.get(ev).delete(fn);
    },
    emit(ev, data) {
      for (const fn of map.get(ev) || []) fn(data);
    },
  };
}
export const bus = createBus();

// 文件类型
const TYPES = {
  image: ['jpg', 'jpeg', 'jfif', 'png', 'apng', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico', 'heic', 'heif'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', '3gp'],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus'],
  font: ['ttf', 'otf', 'woff', 'woff2'],
  doc: ['pdf', 'txt', 'md', 'markdown', 'json', 'csv', 'log', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'html', 'htm', 'css', 'js', 'ts', 'py', 'xml', 'yml', 'yaml'],
  design: ['psd', 'psb', 'ai', 'eps', 'sketch', 'fig', 'xd', 'cdr', 'afdesign', 'afphoto', 'blend', 'c4d', 'fbx', 'obj', 'dwg', 'tif', 'tiff', 'raw', 'cr2', 'nef', 'arw', 'dng'],
};
const EXT_KIND = {};
for (const [k, list] of Object.entries(TYPES)) for (const e of list) EXT_KIND[e] = k;
export const kindOf = (ext) => EXT_KIND[String(ext || '').toLowerCase()] || 'other';
export const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'log', 'html', 'htm', 'css', 'js', 'ts', 'py', 'xml', 'yml', 'yaml']);
// 苹果的 HEIC / HEIF：Chromium 不能直接显示，要让主进程解码成 JPEG
export const needsDecode = (it) => it.ext === 'heic' || it.ext === 'heif';

// 解码后的地址（blob:），同一张图同一尺寸只解一次；留最近几十张，旧的释放掉
const decoded = new Map();
export function decodedUrl(it, max = 0) {
  const key = `${it.id}|${max}|${it.modificationTime || 0}`;
  if (decoded.has(key)) {
    const p = decoded.get(key);
    decoded.delete(key);
    decoded.set(key, p);
    return p;
  }
  const p = window.mag.items.decode(it.id, max).then((r) => URL.createObjectURL(new Blob([r.jpeg], { type: 'image/jpeg' })));
  p.catch(() => decoded.delete(key));
  decoded.set(key, p);
  while (decoded.size > 40) {
    const [k, old] = decoded.entries().next().value;
    decoded.delete(k);
    old.then((u) => setTimeout(() => URL.revokeObjectURL(u), 30000)).catch(() => {});
  }
  return p;
}

// ---------- Windows / Mac 的差别 ----------
export const isMac = document.documentElement.dataset.os === 'mac';
export const FILE_MANAGER = isMac ? '访达' : '资源管理器';
export const SYSTEM_TRASH = isMac ? '废纸篓' : 'Windows 回收站';
// 主修饰键：Windows 用 Ctrl，Mac 用 ⌘（Mac 上 Ctrl + 点击是右键，不能当多选）
export const modKey = (e) => (isMac ? e.metaKey : e.ctrlKey || e.metaKey);
// 快捷键的写法：'Ctrl+O' 在 Mac 上显示成 '⌘O'
export const keyLabel = (s) => (isMac ? s.replace(/Ctrl\s*\+\s*/g, '⌘').replace(/Ctrl/g, '⌘') : s);

// 能直接放进 <img> 的原图地址
export const fullImageUrl = (it, max = 0) => (needsDecode(it) ? decodedUrl(it, max) : Promise.resolve(it.fileUrl));

export const KIND_LABEL ={ image: '图片', video: '视频', audio: '音频', font: '字体', doc: '文档', design: '设计源文件', other: '其他' };

// 颜色
export const hex = ([r, g, b]) => '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
export function parseHex(s) {
  const m = /^#?([0-9a-f]{6})$/i.exec(s || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToLab([r, g, b]) {
  const f = (c) => {
    c /= 255;
    return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
  };
  const R = f(r), G = f(g), B = f(b);
  let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  let y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  let z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const t = (v) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  x = t(x); y = t(y); z = t(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export function labDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
