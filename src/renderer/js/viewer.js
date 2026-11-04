// 全屏预览：图片可缩放拖动，视频 / 音频直接播放，字体看样张，PDF 和文本直接显示
import { h, esc, fmtSize, kindOf, TEXT_EXT } from './util.js';
import { icon, kindIcon } from './icons.js';
import { state, select } from './store.js';
import { bus } from './util.js';

let el = null;
let list = [];
let index = 0;
let view = { scale: 1, x: 0, y: 0, fit: true };
let img = null;
let fontSeq = 0;

export const isViewerOpen = () => !!el;

export function openViewer(id) {
  list = state.view.map((i) => i.id);
  index = Math.max(0, list.indexOf(id));
  const fresh = !el;
  if (!el) build();
  show();
  if (fresh) bus.emit('viewer:open');
}

export function closeViewer() {
  if (!el) return;
  el.querySelectorAll('video,audio').forEach((m) => m.pause());
  el.remove();
  el = null;
  document.removeEventListener('keydown', onKey, true);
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
  } else if (k === 'Enter') {
    handled();
    window.mag.items.open(list[index]);
  } else if ((k === 'a' || k === 'A') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    handled();
    bus.emit('ai:toggle-request');
  }
}

function go(d) {
  if (!list.length) return;
  index = (index + d + list.length) % list.length;
  show();
}

function show() {
  const it = state.items.get(list[index]);
  const stage = el.querySelector('.viewer-stage');
  stage.querySelectorAll(':scope > :not(.viewer-nav)').forEach((n) => n.remove());
  stage.classList.remove('grab', 'pixel');
  img = null;
  if (!it) return closeViewer();
  el.dataset.id = it.id;
  bus.emit('viewer:item', it.id);
  el.querySelector('.title b').textContent = `${it.name}.${it.ext}`;
  el.querySelector('.title span').textContent = `${index + 1} / ${list.length} · ${it.width ? `${it.width} × ${it.height} · ` : ''}${fmtSize(it.size)}`;
  el.querySelectorAll('.viewer-nav').forEach((b) => b.classList.toggle('hidden', list.length < 2));
  const k = kindOf(it.ext);
  el.querySelector('.img-tools').classList.toggle('hidden', k !== 'image');
  if (k === 'image') {
    img = h(`<img class="main" draggable="false" alt="">`);
    // 先放缩略图，原图加载好再换，切换时不会白一下
    img.src = it.thumbUrl || it.fileUrl;
    stage.appendChild(img);
    stage.classList.add('grab');
    const full = new Image();
    full.onload = () => {
      if (!img || state.items.get(list[index]) !== it) return;
      img.src = it.fileUrl;
      img.dataset.w = full.naturalWidth || it.width || 800;
      img.dataset.h = full.naturalHeight || it.height || 600;
      stage.classList.toggle('pixel', Math.max(+img.dataset.w, +img.dataset.h) < 256);
      if (view.fit) fit();
    };
    full.src = it.fileUrl;
    img.dataset.w = it.width || 800;
    img.dataset.h = it.height || 600;
    view.fit = true;
    fit();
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

function apply() {
  if (!img) return;
  img.style.width = `${img.dataset.w}px`;
  img.style.height = `${img.dataset.h}px`;
  img.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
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
