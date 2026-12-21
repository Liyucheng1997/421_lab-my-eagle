// 苹果 HEIC / HEIF 照片：Chromium 不能直接显示，这里解码成 JPEG 给界面用（缩略图、预览、查看器）
const path = require('path');
const { Worker } = require('worker_threads');
const { nativeImage } = require('electron');

let worker = null;
let seq = 0;
const waiting = new Map();
let idleTimer = null;

function getWorker() {
  clearTimeout(idleTimer);
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, 'heic-worker.js'));
  worker.on('message', (m) => {
    const p = waiting.get(m.id);
    if (!p) return;
    waiting.delete(m.id);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m);
    if (!waiting.size) scheduleIdle();
  });
  const fail = (e) => {
    for (const p of waiting.values()) p.reject(e instanceof Error ? e : new Error('HEIC 解码线程退出了'));
    waiting.clear();
    worker = null;
  };
  worker.on('error', fail);
  worker.on('exit', () => fail());
  return worker;
}

// 一阵子不用就关掉线程，wasm 占的内存还给系统
function scheduleIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (worker && !waiting.size) worker.terminate();
  }, 60000);
}

function decodeRaw(file, buffer) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, file, buffer });
  });
}

// 查看器来回切换时同一张常被重复解码，留几张最近的
const cache = new Map();
const CACHE_MAX = 6;

// max：长边像素上限，0 = 原尺寸。返回 { width, height, jpeg }（width/height 是原图尺寸）
async function decode(file, max = 0) {
  const key = `${file}|${max}`;
  if (cache.has(key)) {
    const v = cache.get(key);
    cache.delete(key);
    cache.set(key, v);
    return v;
  }
  const { width, height, data } = await decodeRaw(file);
  let img = nativeImage.createFromBitmap(Buffer.from(data), { width, height });
  if (max && Math.max(width, height) > max) {
    const s = max / Math.max(width, height);
    img = img.resize({ width: Math.round(width * s), height: Math.round(height * s), quality: 'good' });
  }
  const out = { width, height, jpeg: img.toJPEG(max && max <= 1000 ? 88 : 92) };
  cache.set(key, out);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return out;
}

// Bytes not on disk (a photo still on the iPhone / iPad): decode to a JPEG no longer than max.
async function decodeBuffer(buffer, max) {
  const { width, height, data } = await decodeRaw(null, buffer);
  let img = nativeImage.createFromBitmap(Buffer.from(data), { width, height });
  if (max && Math.max(width, height) > max) {
    const s = max / Math.max(width, height);
    img = img.resize({ width: Math.round(width * s), height: Math.round(height * s), quality: 'good' });
  }
  return img.toJPEG(90);
}

function shutdown() {
  if (worker) worker.terminate();
}

module.exports = { decode, decodeBuffer, shutdown };
