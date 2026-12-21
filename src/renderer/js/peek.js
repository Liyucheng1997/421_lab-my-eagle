// 悬停预览（和 Eagle 一样）：鼠标停在缩略图右下角的放大镜上，旁边弹出大图，不用点开；
// 视频、实况照片在预览里直接播放。另外管实况照片的“LIVE”角标：鼠标移上去就播放动态部分。
import { h, esc, kindOf, needsDecode, fullImageUrl } from './util.js';
import { icon } from './icons.js';
import { state } from './store.js';

const MARGIN = 16; // 离窗口边缘
const GAP = 14; // 离卡片
let pop = null;
let curId = null;
let timer = 0;
let seq = 0;

export const liveBadge = () => `<span class="live-badge" title="实况照片：鼠标移到这里播放">${icon('live')}LIVE</span>`;

export function initPeek(wrap) {
  wrap.addEventListener('mouseover', (e) => {
    const t = e.target;
    const peek = t.closest?.('.peek');
    if (peek) {
      const card = peek.closest('.card');
      if (!card || card.dataset.id === curId) return;
      clearTimeout(timer);
      timer = setTimeout(() => showPeek(card.dataset.id, card), 120);
      return;
    }
    const live = t.closest?.('.live-badge');
    if (live) {
      const it = state.items.get(live.closest('.card')?.dataset.id);
      if (it) playLiveIn(live.closest('.thumb'), it);
    }
  });
  wrap.addEventListener('mouseout', (e) => {
    const peek = e.target.closest?.('.peek');
    if (peek && !peek.contains(e.relatedTarget)) hidePeek();
    const live = e.target.closest?.('.live-badge');
    if (live && !live.contains(e.relatedTarget)) stopLiveIn(live.closest('.thumb'));
  });
  wrap.addEventListener('scroll', hidePeek, { passive: true });
  wrap.addEventListener('wheel', hidePeek, { passive: true });
  window.addEventListener('keydown', hidePeek, true);
  window.addEventListener('blur', hidePeek);
  window.addEventListener('resize', hidePeek);
}

export function hidePeek() {
  clearTimeout(timer);
  seq++;
  curId = null;
  if (!pop) return;
  const el = pop;
  pop = null;
  el.querySelectorAll('video').forEach((v) => v.pause());
  el.classList.add('out');
  setTimeout(() => el.remove(), 120);
}

// 预览框放在缩略图左右空间大的那一边；两边都太窄就放在窗口中间
function placeBox(thumb, w, hh) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const r = thumb.getBoundingClientRect();
  const left = r.left - GAP - MARGIN;
  const right = W - r.right - GAP - MARGIN;
  const side = Math.max(left, right) >= 320 ? (right >= left ? 'right' : 'left') : 'center';
  const maxW = side === 'center' ? W * 0.8 : Math.max(left, right);
  const maxH = H - MARGIN * 2 - 40; // 下面留一行标题
  const s = Math.min(maxW / w, maxH / hh, Math.max(1, 360 / Math.max(w, hh)));
  const bw = Math.round(w * s);
  const bh = Math.round(hh * s);
  let x;
  if (side === 'right') x = r.right + GAP;
  else if (side === 'left') x = r.left - GAP - bw;
  else x = (W - bw) / 2;
  const y = Math.min(Math.max(MARGIN, r.top + r.height / 2 - bh / 2), H - MARGIN - bh - 40);
  return { x, y, bw, bh };
}

function showPeek(id, card) {
  hidePeek();
  const it = state.items.get(id);
  if (!it || !card.isConnected) return;
  const k = kindOf(it.ext);
  const thumb = it.thumbUrl || (k === 'image' && !needsDecode(it) ? it.fileUrl : null);
  if (!thumb && k !== 'video') return;
  curId = id;
  const my = ++seq;
  const w = it.width || 800;
  const hh = it.height || 600;
  const { x, y, bw, bh } = placeBox(card.querySelector('.thumb'), w, hh);
  const checker = ['png', 'svg', 'gif', 'webp', 'ico', 'apng', 'avif'].includes(it.ext) && k === 'image';
  let media = '';
  if (k === 'video') media = `<video src="${esc(it.fileUrl)}" ${thumb ? `poster="${esc(thumb)}"` : ''} autoplay muted loop playsinline></video>`;
  else media = `<img src="${esc(thumb)}" alt="">${it.liveUrl ? `<video class="live" src="${esc(it.liveUrl)}" muted playsinline></video><span class="live-badge on">${icon('live')}LIVE</span>` : ''}`;
  pop = h(`<div class="peek-pop" style="left:${x}px;top:${y}px;width:${bw}px">
    <div class="peek-media ${checker ? 'checker' : ''}" style="height:${bh}px">${media}</div>
    <div class="peek-cap"><b>${esc(it.name)}</b><span>${esc((it.ext || '').toUpperCase())}${it.width ? ` · ${it.width} × ${it.height}` : ''}</span></div>
  </div>`);
  document.body.appendChild(pop);

  // 先显示缩略图，原图（HEIC 先解码）加载好再换上，大图不糊
  const img = pop.querySelector('img');
  if (img && k === 'image' && (it.thumbUrl || needsDecode(it))) {
    const want = Math.ceil(Math.max(bw, bh) * (window.devicePixelRatio || 1));
    fullImageUrl(it, needsDecode(it) ? Math.min(Math.max(want, 1200), 4096) : 0)
      .then((url) => {
        const full = new Image();
        full.onload = () => my === seq && (img.src = url);
        full.src = url;
      })
      .catch(() => {});
  }
  // 实况照片：照片出来后播放一遍动态部分，播完停在照片上
  const live = pop.querySelector('video.live');
  if (live) {
    live.onended = () => live.classList.remove('playing');
    setTimeout(() => {
      if (my !== seq) return;
      live.currentTime = 0;
      live.play().then(() => live.classList.add('playing')).catch(() => {});
    }, 250);
  }
}

// 不是素材库里的图（手机上的照片）：先显示 src，upgrade() 给出大图后换上
export function peekImage(thumb, key, { w, h: hh, src, name, info, upgrade }) {
  if (curId === key && pop) return;
  hidePeek();
  curId = key;
  const my = ++seq;
  const { x, y, bw, bh } = placeBox(thumb, w, hh);
  pop = h(`<div class="peek-pop" style="left:${x}px;top:${y}px;width:${bw}px">
    <div class="peek-media" style="height:${bh}px"><img alt=""></div>
    <div class="peek-cap"><b>${esc(name)}</b><span>${esc(info || '')}</span></div>
  </div>`);
  const img = pop.querySelector('img');
  if (src) img.src = src;
  document.body.appendChild(pop);
  upgrade?.().then((url) => my === seq && (img.src = url)).catch(() => {});
}

// 在一张缩略图上播放实况照片的动态部分（鼠标离开就停）
export function playLiveIn(box, it) {
  if (!box || !it.liveUrl) return;
  let v = box.querySelector('video.live');
  if (!v) {
    v = h(`<video class="live" src="${esc(it.liveUrl)}" muted playsinline></video>`);
    v.onended = () => v.classList.remove('playing');
    box.insertBefore(v, box.querySelector('.live-badge'));
  }
  v.currentTime = 0;
  v.play().then(() => v.classList.add('playing')).catch(() => {});
  box.querySelector('.live-badge')?.classList.add('on');
}

export function stopLiveIn(box) {
  if (!box) return;
  const v = box.querySelector('video.live');
  if (v) {
    v.pause();
    v.classList.remove('playing');
  }
  box.querySelector('.live-badge')?.classList.remove('on');
}
