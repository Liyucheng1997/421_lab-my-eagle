// 全屏预览：图片可缩放拖动，视频 / 音频直接播放，字体看样张，PDF 和文本直接显示
import { h, esc, fmtSize, kindOf, TEXT_EXT, needsDecode, fullImageUrl, modKey } from './util.js';
import { icon, kindIcon } from './icons.js';
import { state, select } from './store.js';
import { bus } from './util.js';

let el = null;
let list = [];
let index = 0;
let view = { scale: 1, x: 0, y: 0, fit: true };
let img = null;
let live = null; // 实况照片的视频，叠在图片上、跟着一起缩放
let leaving = null; // 离开正在看的视频时，别让设备继续白读
let fontSeq = 0;
// Photos that are not library items (a phone's): { ids, item(id) → { id, name, ext, size, thumbUrl },
// full(id) → Promise<url>, video(id, percent) → Promise<url>, leave(id), copy(id) }. They have no file to open or analyse, and no place in navigation history.
let source = null;

export const isViewerOpen = () => !!el;
export const isGuestViewer = () => !!el && !!source; // 看的是手机照片，不在后退历史里

export function openViewer(id, from = null) {
  if (el && source !== from) closeViewer();
  source = from;
  list = from ? from.ids : state.view.map((i) => i.id);
  index = Math.max(0, list.indexOf(id));
  const fresh = !el;
  if (!el) build();
  show();
  if (fresh && !source) bus.emit('viewer:open');
}

export function closeViewer() {
  if (!el) return;
  leaving?.();
  leaving = null;
  el.querySelectorAll('video,audio').forEach((m) => m.pause());
  el.remove();
  el = null;
  // 移除节点后仍可能收到尺寸变化或原图加载回调。
  img = null;
  live = null;
  document.removeEventListener('keydown', onKey, true);
  const from = source;
  source = null;
  if (from) return from.onClose?.(list[index]);
  bus.emit('viewer:close');
  const id = list[index];
  if (id && state.items.has(id)) select([id]);
}

function build() {
  el = h(`<div class="viewer">
    <div class="viewer-bar drag">
      <button class="icon-btn no-drag" data-a="close" title="返回（Esc）">${icon('chevronLeft')}</button>
      <div class="title"><b></b><span></span></div>
      <div class="img-tools no-drag" style="display:flex;align-items:center;gap:2px">
        <button class="icon-btn" data-a="zoomOut" title="缩小（-）">${icon('zoomOut')}</button>
        <span class="zoom">100%</span>
        <button class="icon-btn" data-a="zoomIn" title="放大（+）">${icon('zoomIn')}</button>
        <button class="icon-btn" data-a="fit" title="适应窗口（0）">${icon('fit')}</button>
        <button class="btn btn-sm" data-a="actual" title="原始大小（1）">1:1</button>
      </div>
      <button class="tb-btn no-drag" data-a="ai" title="AI 助手（A）">${icon('sparkles')}AI 分析</button>
      <button class="icon-btn no-drag" data-a="open" title="用默认程序打开">${icon('external')}</button>
    </div>
    <div class="viewer-stage">
      <button class="viewer-nav prev" title="上一个（←）">${icon('chevronLeft')}</button>
      <button class="viewer-nav next" title="下一个（→）">${icon('chevronRight')}</button>
    </div>
  </div>`);
  document.body.appendChild(el);
  if (source) el.querySelectorAll('[data-a=ai],[data-a=open]').forEach((b) => b.classList.add('hidden'));
  const stage = el.querySelector('.viewer-stage');
  el.querySelector('[data-a=close]').onclick = closeViewer;
  el.querySelector('[data-a=open]').onclick = () => window.mag.items.open(list[index]);
  el.querySelector('[data-a=ai]').onclick = () => bus.emit('ai:toggle-request');
  el.querySelector('[data-a=zoomIn]').onclick = () => zoomBy(1.25);
  el.querySelector('[data-a=zoomOut]').onclick = () => zoomBy(0.8);
  el.querySelector('[data-a=fit]').onclick = () => fit();
  el.querySelector('[data-a=actual]').onclick = () => actual();
  el.querySelector('.prev').onclick = () => go(-1);
  el.querySelector('.next').onclick = () => go(1);
  document.addEventListener('keydown', onKey, true);

  stage.addEventListener(
    'wheel',
    (e) => {
      if (!img) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false }
  );
  stage.addEventListener('mousedown', (e) => {
    if (!img || e.button !== 0 || e.target.closest('.viewer-nav')) return;
    e.preventDefault();
    const sx = e.clientX - view.x;
    const sy = e.clientY - view.y;
    stage.classList.add('grabbing');
    const move = (ev) => {
      view.x = ev.clientX - sx;
      view.y = ev.clientY - sy;
      view.fit = false;
      apply();
    };
    const up = () => {
      stage.classList.remove('grabbing');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  stage.addEventListener('dblclick', (e) => {
    if (!img || e.target.closest('.viewer-nav')) return;
    if (view.fit) {
      const r = stage.getBoundingClientRect();
      zoomAt(1 / view.scale, e.clientX - r.left, e.clientY - r.top);
    } else fit();
  });
  new ResizeObserver(() => img && view.fit && fit()).observe(stage);
}

function onKey(e) {
  if (!el) return;
  if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  const k = e.key;
  const handled = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  if (k === 'Escape' || k === ' ') {
    // 视频里空格是播放 / 暂停
    const media = el.querySelector('video,audio');
    if (k === ' ' && media) {
      handled();
      return media.paused ? media.play() : media.pause();
    }
    handled();
    closeViewer();
  } else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') {
    handled();
    go(-1);
  } else if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown') {
    handled();
    go(1);
  } else if (k === '+' || k === '=') {
    handled();
    zoomBy(1.25);
  } else if (k === '-') {
    handled();
    zoomBy(0.8);
  } else if (k === '0') {
    handled();
    fit();
  } else if (k === '1') {
    handled();
    actual();
  } else if (modKey(e) && k.toLowerCase() === 'c' && source?.copy) {
    handled();
    source.copy(list[index]);
  } else if (k === 'Enter' && !source) {
    handled();
    window.mag.items.open(list[index]);
  } else if ((k === 'a' || k === 'A') && !source && !e.ctrlKey && !e.metaKey && !e.altKey) {
    handled();
    bus.emit('ai:toggle-request');
  } else if ((k === 'l' || k === 'L') && live && !e.ctrlKey && !e.metaKey && !e.altKey) {
    handled();
    playLive(true);
  }
}

// 设备上的视频要先读到本机，读多少报多少；读好了直接播放
function guestVideo(stage, it) {
  const from = source;
  const c = h(`<div class="viewer-center"><div class="viewer-other"><div class="tile">${it.thumbUrl ? `<img src="${esc(it.thumbUrl)}" style="width:100%;height:100%;object-fit:cover">` : ''}</div><div class="say">正在从设备读取视频…</div></div></div>`);
  stage.appendChild(c);
  const say = (text) => { const n = c.querySelector('.say'); if (n) n.textContent = text; };
  from.video(it.id, (percent) => say(`正在从设备读取视频… ${percent}%`)).then((url) => {
    if (!c.isConnected) return;
    const tile = c.firstChild;
    const v = h(`<video src="${esc(url)}" controls autoplay></video>`);
    v.onerror = () => {
      c.replaceChildren(tile);
      say('这段视频的编码在这台电脑上放不了。复制到素材库后，可以用默认程序打开');
    };
    c.replaceChildren(v);
  }).catch((e) => say(`读不出这段视频：${String(e.message || e).replace(/^.*Error: /, '')}`));
  leaving = () => from.leave(it.id);
}

function go(d) {
  if (!list.length) return;
  index = (index + d + list.length) % list.length;
  show();
}

function show() {
  const it = source ? source.item(list[index]) : state.items.get(list[index]);
  leaving?.();
  leaving = null;
  const stage = el.querySelector('.viewer-stage');
  stage.querySelectorAll(':scope > :not(.viewer-nav)').forEach((n) => n.remove());
  stage.classList.remove('grab', 'pixel');
  img = null;
  live = null;
  if (!it) return closeViewer();
  el.dataset.id = it.id;
  if (!source) bus.emit('viewer:item', it.id);
  el.querySelector('.title b').textContent = `${it.name}.${it.ext}`;
  el.querySelector('.title span').textContent = `${index + 1} / ${list.length} · ${it.width ? `${it.width} × ${it.height} · ` : ''}${fmtSize(it.size)}`;
  el.querySelectorAll('.viewer-nav').forEach((b) => b.classList.toggle('hidden', list.length < 2));
  const k = kindOf(it.ext);
  el.querySelector('.img-tools').classList.toggle('hidden', k !== 'image');
  if (k === 'image') {
    img = h(`<img class="main" draggable="false" alt="">`);
    // 先放缩略图，原图加载好再换，切换时不会白一下（HEIC 要先在主进程解码）
    const first = it.thumbUrl || (needsDecode(it) || source ? '' : it.fileUrl);
    if (first) img.src = first;
    stage.appendChild(img);
    stage.classList.add('grab');
    const mine = img;
    // Sharper and sharper: a phone photo comes as a quick large preview, then the original.
    const steps = source ? [source.large?.(it.id), source.full(it.id)] : [fullImageUrl(it)];
    let shown = -1;
    steps.forEach((step, rank) => step?.then((url) => {
      const full = new Image();
      full.onload = () => {
        if (img !== mine || rank < shown) return;
        shown = rank;
        const w = full.naturalWidth || it.width || 800;
        // Already zoomed in: keep the picture the same size on screen, just sharper.
        if (!view.fit) view.scale *= +img.dataset.w / w;
        img.src = url;
        img.dataset.w = w;
        img.dataset.h = full.naturalHeight || it.height || 600;
        stage.classList.toggle('pixel', Math.max(+img.dataset.w, +img.dataset.h) < 256);
        if (view.fit) fit();
        else apply();
      };
      full.src = url;
    }).catch(() => {}));
    img.dataset.w = it.width || 800;
    img.dataset.h = it.height || 600;
    if (it.liveUrl) setupLive(stage, it);
    view.fit = true;
    fit();
  } else if (k === 'video' && source) {
    guestVideo(stage, it);
  } else if (k === 'video') {
    const c = h(`<div class="viewer-center"><video src="${esc(it.fileUrl)}" controls autoplay></video></div>`);
    stage.appendChild(c);
  } else if (k === 'audio') {
    stage.appendChild(h(`<div class="viewer-center"><div class="viewer-audio"><div class="disc">${icon('music')}</div><audio src="${esc(it.fileUrl)}" controls autoplay></audio></div></div>`));
  } else if (k === 'font') {
    const family = `magpie-view-font-${++fontSeq}`;
    const face = new FontFace(family, `url("${it.fileUrl}")`);
    const c = h(`<div class="viewer-center"><div class="viewer-font" style="font-family:'${family}'"><div class="big">Aa 永字八法</div><p style="font-size:32px">The quick brown fox jumps over the lazy dog.</p><p style="font-size:24px">天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。</p><p style="font-size:18px">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !@#$%&amp;*()</p></div></div>`);
    stage.appendChild(c);
    face.load().then((f) => document.fonts.add(f)).catch(() => (c.querySelector('.viewer-font').innerHTML = '<p>这个字体文件无法加载</p>'));
  } else if (it.ext === 'pdf') {
    stage.appendChild(h(`<div class="viewer-center"><iframe src="${esc(it.fileUrl)}"></iframe></div>`));
  } else if (TEXT_EXT.has(it.ext) && it.size < 2 * 1024 * 1024) {
    const c = h('<div class="viewer-center"><pre>正在读取…</pre></div>');
    stage.appendChild(c);
    fetch(it.fileUrl)
      .then((r) => r.text())
      .then((t) => (c.querySelector('pre').textContent = t))
      .catch(() => (c.querySelector('pre').textContent = '无法读取这个文件'));
  } else {
    const thumb = it.thumbUrl ? `<img src="${esc(it.thumbUrl)}" style="width:100%;height:100%;object-fit:cover">` : `<div class="ext-tile">${icon(kindIcon[k])}<b>${esc((it.ext || '?').toUpperCase())}</b></div>`;
    const c = h(`<div class="viewer-center"><div class="viewer-other"><div class="tile">${thumb}</div><div>这个格式不能在 Magpie 里预览</div><button class="btn btn-primary">${icon('external')}用默认程序打开</button></div></div>`);
    c.querySelector('button').onclick = () => window.mag.items.open(it.id);
    stage.appendChild(c);
  }
}

// ---------- 缩放 ----------
function stageSize() {
  const s = el.querySelector('.viewer-stage');
  return { w: s.clientWidth, h: s.clientHeight };
}

// 实况照片：打开时自动播放一遍（静音），之后鼠标移到左上角 LIVE 上再播放（有声音）
function setupLive(stage, it) {
  live = h(`<video class="live-main" src="${esc(it.liveUrl)}" muted playsinline preload="auto"></video>`);
  const badge = h(`<span class="live-badge" title="实况照片：鼠标移到这里播放（L）">${icon('live')}LIVE</span>`);
  stage.append(live, badge);
  const v = live;
  v.onended = () => {
    v.classList.remove('playing');
    badge.classList.remove('on');
  };
  badge.addEventListener('mouseenter', () => playLive(true));
  badge.addEventListener('mouseleave', stopLive);
  badge.addEventListener('mousedown', (e) => e.stopPropagation());
  setTimeout(() => live === v && playLive(false), 350);
}

function playLive(sound) {
  if (!live) return;
  const badge = el.querySelector('.viewer-stage .live-badge');
  live.muted = !sound;
  live.currentTime = 0;
  live.play().then(() => {
    live?.classList.add('playing');
    badge?.classList.add('on');
  }).catch(() => {
    // 浏览器不让有声自动播放时退回静音
    if (sound && live) {
      live.muted = true;
      live.play().then(() => live?.classList.add('playing')).catch(() => {});
    }
  });
}

function stopLive() {
  if (!live) return;
  live.pause();
  live.classList.remove('playing');
  el.querySelector('.viewer-stage .live-badge')?.classList.remove('on');
}

function apply() {
  if (!img) return;
  img.style.width = `${img.dataset.w}px`;
  img.style.height = `${img.dataset.h}px`;
  img.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  if (live) {
    live.style.width = img.style.width;
    live.style.height = img.style.height;
    live.style.transform = img.style.transform;
  }
  el.querySelector('.zoom').textContent = `${Math.round(view.scale * 100)}%`;
}

function fit() {
  if (!img) return;
  const { w, h: hh } = stageSize();
  const iw = +img.dataset.w, ih = +img.dataset.h;
  const pad = 32;
  view.scale = Math.min(1, (w - pad * 2) / iw, (hh - pad * 2) / ih);
  if (!isFinite(view.scale) || view.scale <= 0) view.scale = 1;
  view.x = (w - iw * view.scale) / 2;
  view.y = (hh - ih * view.scale) / 2;
  view.fit = true;
  apply();
}

function actual() {
  const { w, h: hh } = stageSize();
  zoomAt(1 / view.scale, w / 2, hh / 2);
}

function zoomBy(f) {
  const { w, h: hh } = stageSize();
  zoomAt(f, w / 2, hh / 2);
}

function zoomAt(f, cx, cy) {
  if (!img) return;
  const next = Math.min(40, Math.max(0.02, view.scale * f));
  const k = next / view.scale;
  view.x = cx - (cx - view.x) * k;
  view.y = cy - (cy - view.y) * k;
  view.scale = next;
  view.fit = false;
  apply();
}
