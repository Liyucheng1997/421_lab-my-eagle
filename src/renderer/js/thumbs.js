// 缩略图、尺寸、色板：交给 Chromium 解码（图片、SVG、视频首帧、字体样张），生成后回写主进程
import { kindOf, bus, needsDecode } from './util.js';
import { state } from './store.js';

const THUMB = 600; // 缩略图长边
const queue = [];
const queued = new Set();
let running = 0;
const MAX = 3;

export function needsDerive(it) {
  if (it.noThumbnail || it.isDeleted) return false;
  if (it.width && it.height) return false;
  const k = kindOf(it.ext);
  return k === 'image' || k === 'video' || k === 'font';
}

export function enqueue(items, front = false) {
  const list = items.filter((it) => needsDerive(it) && !queued.has(it.id));
  for (const it of list) queued.add(it.id);
  if (front) queue.unshift(...list.map((i) => i.id));
  else queue.push(...list.map((i) => i.id));
  pump();
  bus.emit('thumbs:queue', queue.length + running);
}

function pump() {
  while (running < MAX && queue.length) {
    const id = queue.shift();
    const it = state.items.get(id);
    if (!it) {
      queued.delete(id);
      continue;
    }
    running++;
    derive(it)
      .then((d) => window.mag.items.derived(id, d))
      .catch(() => window.mag.items.derived(id, { noThumbnail: true }))
      .finally(() => {
        running--;
        queued.delete(id);
        bus.emit('thumbs:queue', queue.length + running);
        pump();
      });
  }
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function derive(it) {
  const k = kindOf(it.ext);
  if (k === 'image') return withTimeout(fromImage(it), 30000);
  if (k === 'video') return withTimeout(fromVideo(it), 20000);
  if (k === 'font') return withTimeout(fromFont(it), 15000);
  return { noThumbnail: true };
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode'));
    img.src = url;
  });
}

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function toPng(canvas) {
  return new Promise((resolve) => canvas.toBlob((b) => b.arrayBuffer().then(resolve), 'image/png'));
}

async function fromImage(it) {
  if (needsDecode(it)) return fromHeic(it);
  const img = await loadImage(it.fileUrl);
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (!w || !h) {
    // 没有固有尺寸的 SVG
    w = 512;
    h = 512;
  }
  const out = { width: w, height: h };
  const scale = Math.min(1, THUMB / Math.max(w, h));
  const c = canvasOf(w * scale, h * scale);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  out.palettes = palette(c);
  // 小图（且不是动图 / 矢量图）直接用原图当缩略图，和 Eagle 一样
  const animated = it.ext === 'gif' || it.ext === 'apng';
  if ((scale < 1 || it.size > 400 * 1024) && !animated && it.ext !== 'svg') out.png = await toPng(c);
  return out;
}

// HEIC：主进程解码成缩略图大小的 JPEG，尺寸用原图的；缩略图一定要生成（列表里没法直接显示原图）
async function fromHeic(it) {
  const r = await window.mag.items.decode(it.id, THUMB);
  const url = URL.createObjectURL(new Blob([r.jpeg], { type: 'image/jpeg' }));
  try {
    const img = await loadImage(url);
    const c = canvasOf(img.naturalWidth, img.naturalHeight);
    c.getContext('2d').drawImage(img, 0, 0);
    return { width: r.width, height: r.height, palettes: palette(c), png: await toPng(c) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fromVideo(it) {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.src = it.fileUrl;
  await new Promise((resolve, reject) => {
    v.onloadedmetadata = resolve;
    v.onerror = () => reject(new Error('video'));
  });
  const duration = v.duration || 0;
  v.currentTime = Math.min(Math.max(duration * 0.1, 0.5), Math.max(duration - 0.1, 0));
  await new Promise((resolve, reject) => {
    v.onseeked = resolve;
    v.onerror = () => reject(new Error('seek'));
  });
  const w = v.videoWidth;
  const h = v.videoHeight;
  if (!w || !h) return { noThumbnail: true, duration };
  const scale = Math.min(1, THUMB / Math.max(w, h));
  const c = canvasOf(w * scale, h * scale);
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  v.removeAttribute('src');
  v.load();
  return { width: w, height: h, duration, palettes: palette(c), png: await toPng(c) };
}

let fontSeq = 0;
async function fromFont(it) {
  const family = `magpie-font-${++fontSeq}`;
  const face = new FontFace(family, `url("${it.fileUrl}")`);
  await face.load();
  document.fonts.add(face);
  const c = canvasOf(THUMB, THUMB * 0.75);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#1d1d1f';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `150px "${family}"`;
  ctx.fillText('Aa', c.width / 2, c.height * 0.42);
  ctx.font = `44px "${family}"`;
  ctx.fillText('永字八法 Abc', c.width / 2, c.height * 0.8);
  document.fonts.delete(face);
  return { width: c.width, height: c.height, png: await toPng(c), palettes: [] };
}

// 主色提取：缩到 64px 内，按 4 位量化分桶，再把相近的桶合并
export function palette(src) {
  const scale = Math.min(1, 64 / Math.max(src.width, src.height));
  const c = canvasOf(src.width * scale, src.height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, c.width, c.height);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  const bins = new Map();
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    let bin = bins.get(key);
    if (!bin) bins.set(key, (bin = { n: 0, r: 0, g: 0, b: 0 }));
    bin.n++;
    bin.r += r;
    bin.g += g;
    bin.b += b;
    total++;
  }
  if (!total) return [];
  const sorted = [...bins.values()].map((b) => ({ n: b.n, c: [b.r / b.n, b.g / b.n, b.b / b.n] })).sort((a, b) => b.n - a.n);
  const merged = [];
  for (const b of sorted) {
    const near = merged.find((m) => Math.hypot(m.c[0] - b.c[0], m.c[1] - b.c[1], m.c[2] - b.c[2]) < 42);
    if (near) {
      const n = near.n + b.n;
      near.c = near.c.map((v, i) => (v * near.n + b.c[i] * b.n) / n);
      near.n = n;
    } else merged.push({ ...b });
  }
  return merged
    .sort((a, b) => b.n - a.n)
    .slice(0, 8)
    .filter((m) => m.n / total > 0.01)
    .map((m) => ({ color: m.c.map(Math.round), ratio: Math.round((m.n / total) * 1000) / 10 }));
}
