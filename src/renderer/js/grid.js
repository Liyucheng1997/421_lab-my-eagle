// 素材网格：瀑布流 / 自适应 / 网格三种布局，只渲染可见区域，支持框选、多选、拖出到其他软件
import { h, esc, bus, fmtNum, kindOf, fmtDuration, needsDecode, isMac, modKey, keyLabel } from './util.js';
import { icon, kindIcon } from './icons.js';
import { state, select, toggleSelect, selectRange, clearSelection, hasFilters, clearFilters, timeline } from './store.js';
import { sections, dayLabel, monthLabel } from './moments.js';
import { enqueue, needsDerive } from './thumbs.js';
import { initPeek, hidePeek, liveBadge } from './peek.js';

const GAP = 16;
const PAD_TOP = 4;
const PAD_BOTTOM = 32;
const HEAD = 44; // 时间线里日期标题的高度
let wrap, canvas, emptyEl, sticky;
let rects = [];
let blocks = []; // 时间线：一天 / 一个月一段 { key, start, count, top }；不分组时是空的
const heads = new Map(); // key -> 日期标题
let held = -1; // 从日历跳过来停在的位置：最后几天滚不到顶，别让“看得见的第一天”把日历又带走
let width = 0;
const nodes = new Map(); // id -> { el, sig }
let opts = {};

export const capH = () => (state.showName && state.layout !== 'justified' ? 44 : state.showName ? 40 : 0);

function aspect(it) {
  if (it.width && it.height) return it.height / it.width;
  return 1;
}

// 把 list 里 [from, to) 这一段从 top 往下排，位置写进 out，返回这一段的底
function layoutPart(list, from, to, top, out) {
  const W = width;
  const cap = capH();
  if (state.layout === 'grid') {
    const cols = Math.max(1, Math.floor((W + GAP) / (state.size + GAP)));
    const cell = (W - GAP * (cols - 1)) / cols;
    for (let i = from; i < to; i++) {
      const c = (i - from) % cols;
      const r = Math.floor((i - from) / cols);
      out[i] = { x: c * (cell + GAP), y: top + r * (cell + cap + GAP), w: cell, h: cell + cap, th: cell };
    }
    return top + Math.ceil((to - from) / cols) * (cell + cap + GAP);
  }
  if (state.layout === 'justified') {
    const rowH = state.size * 0.8;
    let y = top;
    let row = [];
    let sum = 0;
    const flush = (last) => {
      const avail = W - GAP * (row.length - 1);
      const scale = last ? Math.min(1, avail / sum) : avail / sum;
      const hh = rowH * scale;
      let x = 0;
      for (const { i, a } of row) {
        const w = a * hh;
        out[i] = { x, y, w, h: hh + cap, th: hh };
        x += w + GAP;
      }
      y += hh + cap + GAP;
      row = [];
      sum = 0;
    };
    for (let i = from; i < to; i++) {
      const a = Math.min(5, Math.max(0.25, 1 / aspect(list[i])));
      row.push({ i, a });
      sum += a * rowH;
      if (sum + GAP * (row.length - 1) >= W) flush(false);
    }
    if (row.length) flush(true);
    return y;
  }
  const cols = Math.max(1, Math.round((W + GAP) / (state.size + GAP)));
  const colW = (W - GAP * (cols - 1)) / cols;
  const colH = new Array(cols).fill(top);
  for (let i = from; i < to; i++) {
    let c = 0;
    for (let k = 1; k < cols; k++) if (colH[k] < colH[c] - 1) c = k;
    const th = colW * Math.min(3, Math.max(0.3, aspect(list[i])));
    out[i] = { x: c * (colW + GAP), y: colH[c], w: colW, h: th + cap, th };
    colH[c] += th + cap + GAP;
  }
  return Math.max(...colH);
}

function computeLayout() {
  const list = state.view;
  const out = new Array(list.length);
  blocks = [];
  if (!width || !list.length) return { rects: out, height: 0 };
  if (!timeline() || state.group === 'none') return { rects: out, height: layoutPart(list, 0, list.length, PAD_TOP, out) };
  blocks = sections(list, state.group);
  let y = 0;
  for (const b of blocks) {
    b.top = y;
    y = Math.ceil(layoutPart(list, b.start, b.start + b.count, y + HEAD, out)); // 取整：滚动位置存不下小数，跳过来会差一点，露出前一天的标题
  }
  return { rects: out, height: y };
}

// ---------- 时间线 ----------
function header(b) {
  const node = h('<div class="tl-day"><b></b><span></span><button class="btn btn-sm">选择</button></div>');
  node.querySelector('b').textContent = state.group === 'month' ? monthLabel(b.key) : dayLabel(b.key);
  node.querySelector('span').textContent = `${fmtNum(b.count)} 项`;
  node.querySelector('button').onclick = () => select(state.view.slice(b.start, b.start + b.count).map((it) => it.id));
  return node;
}

function paintHeads(top, bottom) {
  const from = wrap.scrollTop;
  const seen = new Set();
  let now = null;
  for (const b of blocks) {
    if (b.top <= from) now = b;
    if (b.top + HEAD < top) continue;
    if (b.top > bottom) break;
    seen.add(b.key);
    let node = heads.get(b.key);
    if (node?.block !== b) { // 重新排过版，张数可能变了
      node?.remove();
      node = canvas.appendChild(header(b));
      node.block = b;
      node.style.top = `${b.top}px`;
      heads.set(b.key, node);
    }
  }
  for (const [key, node] of heads) if (!seen.has(key)) {
    node.remove();
    heads.delete(key);
  }
  // 吸顶：标题滚出去之后，顶上仍看得到现在是哪天
  if (!now || from <= now.top) sticky.replaceChildren();
  else if (sticky.firstChild?.block !== now) {
    const node = header(now);
    node.block = now;
    sticky.replaceChildren(node);
  }
}

export function jumpToDay(day) {
  const i = state.view.findIndex((it) => it.day === day);
  const r = rects[i];
  if (!r) return;
  const b = blocks.find((x) => i < x.start + x.count);
  wrap.scrollTop = !b ? r.y - PAD_TOP : i === b.start ? b.top : r.y - HEAD;
  held = wrap.scrollTop;
  paint();
  canvas.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
}

// ---------- 卡片 ----------
function sigOf(it, r) {
  return `${it.thumbUrl}|${it.name}|${it.star || 0}|${it.width}|${it.noThumbnail ? 1 : 0}|${it.liveUrl || ''}|${state.showName}|${Math.round(r.th)}|${state.layout}`;
}

function thumbHtml(it) {
  const k = kindOf(it.ext);
  let src = it.thumbUrl;
  if (!src && k === 'image' && !needsDerive(it) && !needsDecode(it)) src = it.fileUrl;
  let inner;
  if (src) inner = `<img src="${esc(src)}" loading="lazy" decoding="async" draggable="false" alt="">`;
  else if (needsDerive(it)) inner = '<div class="pending"></div>';
  else inner = `<div class="ext-tile">${icon(kindIcon[k])}<b>${esc((it.ext || '?').toUpperCase())}</b></div>`;
  let badge = '';
  if (k === 'video') badge = `<span class="badge">${icon('play')}${it.duration ? fmtDuration(it.duration) : (it.ext || '').toUpperCase()}</span>`;
  else if (src && ['gif', 'svg', 'apng'].includes(it.ext)) badge = `<span class="badge">${esc(it.ext.toUpperCase())}</span>`;
  else if (src && k !== 'image') badge = `<span class="badge">${esc((it.ext || '').toUpperCase())}</span>`;
  if (it.liveUrl) badge = liveBadge();
  const stars = it.star ? `<span class="stars has">${Array.from({ length: it.star }, () => icon('star')).join('')}</span>` : '';
  // 右下角放大镜：鼠标停在上面就弹出大图预览，不用点开
  const peek = src || k === 'video' ? `<span class="peek" title="悬停预览，点击打开">${icon('zoomIn')}</span>` : '';
  return inner + badge + stars + peek;
}

function renderCard(node, it, r) {
  const sig = sigOf(it, r);
  if (node.sig === sig) return;
  node.sig = sig;
  const transparent = ['png', 'svg', 'gif', 'webp', 'ico', 'apng', 'avif'].includes(it.ext) && kindOf(it.ext) === 'image';
  const sub = it.width ? `${it.width} × ${it.height}` : (it.ext || '').toUpperCase();
  node.el.innerHTML = `<div class="thumb ${transparent ? 'checker' : ''}" style="height:${r.th}px">${thumbHtml(it)}</div>${
    state.showName ? `<div class="cap"><div class="nm">${esc(it.name)}</div>${state.layout !== 'justified' ? `<div class="sub">${esc(sub)}</div>` : ''}</div>` : ''
  }`;
}

function place(node, r) {
  const el = node.el;
  const key = `${r.x}|${r.y}|${r.w}|${r.h}`;
  if (node.pos === key) return;
  node.pos = key;
  el.style.transform = `translate(${r.x}px, ${r.y}px)`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}

let raf = 0;
function schedule() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    paint();
  });
}

function paint() {
  const top = wrap.scrollTop - 600;
  const bottom = wrap.scrollTop + wrap.clientHeight + 900;
  const visible = new Set();
  const pending = [];
  const list = state.view;
  const eye = wrap.scrollTop + (blocks.length ? HEAD : PAD_TOP) + 8;
  let first = null; // 看得见的第一个
  for (let i = 0; i < list.length; i++) {
    const r = rects[i];
    if (!r || r.y + r.h < top || r.y > bottom) continue;
    const it = list[i];
    if (!first && r.y + r.th > eye) first = it;
    visible.add(it.id);
    let node = nodes.get(it.id);
    if (!node) {
      node = { el: h(`<div class="card" data-id="${it.id}" draggable="true"></div>`), sig: null, pos: null };
      nodes.set(it.id, node);
      canvas.appendChild(node.el);
    }
    renderCard(node, it, r);
    place(node, r);
    node.el.classList.toggle('selected', state.selection.has(it.id));
    if (needsDerive(it)) pending.push(it);
  }
  for (const [id, node] of nodes) {
    if (!visible.has(id)) {
      node.el.remove();
      nodes.delete(id);
    }
  }
  paintHeads(top, bottom);
  if (pending.length) enqueue(pending, true);
  if (first?.day && held < 0 && timeline()) bus.emit('timeline:at', first.day);
}

export function relayout(keepScroll = true) {
  if (!wrap) return;
  width = canvas.clientWidth;
  const anchor = keepScroll ? null : 0;
  const res = computeLayout();
  rects = res.rects;
  canvas.style.height = `${res.height + PAD_BOTTOM}px`;
  canvas.parentElement.classList.toggle('layout-grid', state.layout === 'grid');
  if (anchor === 0) wrap.scrollTop = 0;
  renderEmpty();
  paint();
}

function renderEmpty() {
  emptyEl.innerHTML = '';
  emptyEl.classList.toggle('hidden', state.view.length > 0 || state.section === 'tags');
  if (state.view.length || state.section === 'tags') return;
  let html;
  const anyLive = state.counts.all > 0;
  if (state.search || hasFilters()) html = `${icon('search')}<div class="t">没有符合条件的素材</div><div class="s">换个关键词，或者清除筛选条件试试</div><div class="btns"><button class="btn" data-a="clear">清除搜索和筛选</button></div>`;
  else if (state.section === 'trash') html = `${icon('trash')}<div class="t">回收站是空的</div><div class="s">删除的素材会先放在这里，可以随时恢复</div>`;
  else if (!anyLive) html = `${icon('images')}<div class="t">把图片、视频、设计文件拖到这里</div><div class="s">也可以按 <span class="kbd">${keyLabel('Ctrl')}</span> + <span class="kbd">V</span> 粘贴截图、复制的文件或图片网址<br>支持 JPG、PNG、GIF、WebP、SVG、MP4、字体、PSD 等任意文件</div><div class="btns"><button class="btn btn-primary" data-a="import">导入文件</button><button class="btn" data-a="importDir">导入文件夹</button></div>`;
  else if (state.section.startsWith('folder:')) html = `${icon('folder')}<div class="t">这个文件夹还是空的</div><div class="s">把素材拖到左侧的文件夹上，或者直接把文件拖进来</div>`;
  else html = `${icon('check')}<div class="t">这里没有素材</div><div class="s">${state.section === 'uncategorized' ? '所有素材都已经放进文件夹了' : state.section === 'untagged' ? '所有素材都已经打上标签了' : ''}</div>`;
  emptyEl.innerHTML = html;
  emptyEl.querySelector('[data-a=clear]')?.addEventListener('click', () => {
    bus.emit('search:clear');
    clearFilters();
  });
  emptyEl.querySelector('[data-a=import]')?.addEventListener('click', () => bus.emit('import:dialog', {}));
  emptyEl.querySelector('[data-a=importDir]')?.addEventListener('click', () => bus.emit('import:dialog', { folder: true }));
}

export function refreshSelection() {
  for (const [id, node] of nodes) node.el.classList.toggle('selected', state.selection.has(id));
}

export function scrollToId(id) {
  const i = state.view.findIndex((x) => x.id === id);
  const r = rects[i];
  if (!r) return;
  const top = wrap.scrollTop;
  const bottom = top + wrap.clientHeight;
  const lead = 8 + (blocks.length ? HEAD : 0); // 让开吸顶的日期
  if (r.y < top + lead) wrap.scrollTop = r.y - lead;
  else if (r.y + r.h > bottom - 8) wrap.scrollTop = r.y + r.h - wrap.clientHeight + 8;
}

// 方向键：在布局里找那个方向上最近的卡片
export function navigate(dir, extend) {
  const list = state.view;
  if (!list.length) return;
  const curId = state.anchor && state.selection.has(state.anchor) ? state.anchor : null;
  let next;
  if (!curId) next = 0;
  else {
    const i = list.findIndex((x) => x.id === curId);
    const a = rects[i];
    if (dir === 'left' || dir === 'right') {
      // 左右按顺序走，跟阅读顺序一致
      next = Math.max(0, Math.min(list.length - 1, i + (dir === 'left' ? -1 : 1)));
      if (state.layout === 'masonry') {
        let best = -1, bd = Infinity;
        const cy = a.y + a.h / 2;
        rects.forEach((b, k) => {
          if (k === i) return;
          const dx = dir === 'left' ? a.x - b.x : b.x - a.x;
          if (dx <= 1) return;
          const d = dx + Math.abs(b.y + b.h / 2 - cy) * 2;
          if (d < bd) {
            bd = d;
            best = k;
          }
        });
        if (best >= 0) next = best;
      }
    } else {
      let best = -1, bd = Infinity;
      const cx = a.x + a.w / 2;
      rects.forEach((b, k) => {
        if (k === i) return;
        const dy = dir === 'up' ? a.y - b.y : b.y - a.y;
        if (dy <= 1) return;
        const d = dy + Math.abs(b.x + b.w / 2 - cx) * 3;
        if (d < bd) {
          bd = d;
          best = k;
        }
      });
      next = best >= 0 ? best : i;
    }
  }
  const id = list[next].id;
  if (extend) {
    state.selection.add(id);
    state.anchor = id;
    bus.emit('selection');
  } else select([id]);
  scrollToId(id);
}

export const cardAt = (el) => el?.closest?.('.card')?.dataset.id || null;

// ---------- 交互 ----------
function setupPointer() {
  let band = null;
  let pressId = null;
  let moved = false;

  wrap.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || (isMac && e.ctrlKey)) return; // Mac 的 Ctrl + 点击是右键菜单
    wrap.focus({ preventScroll: true });
    if (e.target.closest('.peek')) return; // 放大镜：点击打开查看器，不改选中
    const id = cardAt(e.target);
    moved = false;
    if (id) {
      pressId = null;
      if (modKey(e)) toggleSelect(id);
      else if (e.shiftKey) selectRange(id);
      else if (!state.selection.has(id)) select([id]);
      else pressId = id; // 已选中：松开时如果没拖动，再只选它
      return;
    }
    if (e.target.closest('.empty .btns, .tl-day button')) return;
    // 空白处：框选
    const cr = canvas.getBoundingClientRect();
    const base = modKey(e) || e.shiftKey ? new Set(state.selection) : new Set();
    band = { x0: e.clientX - cr.left, y0: e.clientY - cr.top, base, el: null };
    const onMove = (ev) => {
      const r = canvas.getBoundingClientRect();
      const x1 = ev.clientX - r.left;
      const y1 = ev.clientY - r.top;
      if (!band.el && Math.hypot(x1 - band.x0, y1 - band.y0) < 4) return;
      moved = true;
      if (!band.el) {
        band.el = h('<div class="rubber"></div>');
        canvas.appendChild(band.el);
      }
      const L = Math.min(band.x0, x1), T = Math.min(band.y0, y1), R = Math.max(band.x0, x1), B = Math.max(band.y0, y1);
      Object.assign(band.el.style, { left: `${L}px`, top: `${T}px`, width: `${R - L}px`, height: `${B - T}px` });
      const sel = new Set(band.base);
      rects.forEach((rc, i) => {
        if (rc && rc.x < R && rc.x + rc.w > L && rc.y < B && rc.y + rc.th > T) sel.add(state.view[i].id);
      });
      state.selection = sel;
      bus.emit('selection');
      // 拖到边缘自动滚动
      const wr = wrap.getBoundingClientRect();
      if (ev.clientY > wr.bottom - 30) wrap.scrollTop += 18;
      else if (ev.clientY < wr.top + 30) wrap.scrollTop -= 18;
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (band.el) band.el.remove();
      if (!moved && !band.base.size) clearSelection();
      band = null;
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  wrap.addEventListener('mouseup', (e) => {
    const id = cardAt(e.target);
    if (pressId && id === pressId && !moved && state.selection.size > 1) select([id]);
    pressId = null;
  });

  wrap.addEventListener('dblclick', (e) => {
    if (e.target.closest('.peek')) return;
    const id = cardAt(e.target);
    if (id) opts.onOpen && opts.onOpen(id);
  });

  wrap.addEventListener('click', (e) => {
    if (!e.target.closest('.peek')) return;
    const id = cardAt(e.target);
    if (!id) return;
    hidePeek();
    select([id]);
    opts.onOpen && opts.onOpen(id);
  });

  wrap.addEventListener('contextmenu', (e) => {
    const id = cardAt(e.target);
    if (id && !state.selection.has(id)) select([id]);
    opts.onContext && opts.onContext(e, id);
  });

  // 拖出：交给系统拖放，可以直接拖进 PS、Figma、聊天软件、资源管理器；拖到左侧文件夹 = 加入文件夹
  wrap.addEventListener('dragstart', (e) => {
    const id = cardAt(e.target);
    if (!id) return;
    e.preventDefault();
    moved = true;
    pressId = null;
    const ids = state.selection.has(id) ? [...state.selection] : [id];
    window.__magpieDrag = { ids, time: Date.now() };
    window.mag.items.startDrag(ids);
  });
}

export function initGrid(container, options) {
  opts = options || {};
  wrap = h('<div class="grid-wrap" tabindex="0"><div class="tl-sticky"></div><div class="grid-canvas"></div><div class="empty hidden"></div></div>');
  container.appendChild(wrap);
  canvas = wrap.querySelector('.grid-canvas');
  emptyEl = wrap.querySelector('.empty');
  sticky = wrap.querySelector('.tl-sticky');
  wrap.addEventListener('scroll', () => {
    if (held >= 0 && Math.abs(wrap.scrollTop - held) > 2) held = -1;
    schedule();
  }, { passive: true });
  new ResizeObserver(() => {
    if (canvas.clientWidth !== width) relayout();
  }).observe(wrap);
  setupPointer();
  initPeek(wrap);
  // Ctrl（Mac 用 ⌘）+ 滚轮调整缩略图大小。Mac 触控板双指捏合会变成一串带 ctrlKey 的小幅滚动，攒够一格才算一步
  let pinch = 0;
  wrap.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !(isMac && e.metaKey)) return;
      e.preventDefault();
      if (isMac) {
        pinch += e.deltaY;
        if (Math.abs(pinch) < 12) return;
        pinch = 0;
      }
      bus.emit('size:step', e.deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );
  bus.on('view', ({ force } = {}) => {
    if (force) {
      wrap.scrollTop = 0;
      held = -1;
    }
    relayout();
  });
  bus.on('layout', () => relayout());
  bus.on('group', () => relayout());
  bus.on('selection', refreshSelection);
  return wrap;
}

export const gridEl = () => wrap;
export const show = (on) => wrap && wrap.classList.toggle('hidden', !on);
