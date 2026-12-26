// 素材库：目录结构与 Eagle 素材库保持一致，Magpie 可以直接打开 Eagle 的 .library，反过来也一样。
//
//   <名称>.library/
//     metadata.json            文件夹树、智能文件夹、标签组
//     tags.json                最近使用的标签、星标标签
//     mtime.json               { 素材ID: 修改时间 }
//     images/<ID>.info/
//       metadata.json          单个素材的信息（名称、标签、文件夹、注释、评分、色板…）
//       <名称>.<扩展名>         原文件
//       <名称>_thumbnail.png   缩略图（小图片没有，直接用原图）
//       <名称>_live.mov        苹果实况照片的动态部分（只有实况照片有，metadata 里 liveExt 记扩展名）
//
// 启动快的关键（和 Eagle 一样）：
//   逐个读 images/*.info/metadata.json 要几万次小文件读取，素材库在 OneDrive / 机械盘上时非常慢。
//   所以在本机 userData/library-caches/ 里给每个素材库存一份全量缓存（一行一个素材，NDJSON），
//   每个素材记下它当时在 mtime.json 里的值。下次打开只读 缓存 + mtime.json + images 目录列表，
//   mtime.json 的值没变的直接用缓存，变了的（被 Eagle 或别处改过）和新增的才去读 metadata.json。
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { shell } = require('electron');
const { readTaken, canRead } = require('./taken');

const IGNORE = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);
const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const CACHE_VERSION = 1;

let root = null;
let meta = null;
let tagsMeta = { historyTags: [], starredTags: [] };
const items = new Map();
const knownMt = new Map(); // 素材ID → 磁盘上 mtime.json 里它当前的值
let emit = () => {};
let cacheDir = null;
let cacheTimer = null;

// ---------- 工具 ----------
let lastIdTime = 0;
let idSeq = 0;
function genId() {
  // 13 位大写字母数字，前段带时间，便于排序且不重复
  const now = Date.now();
  idSeq = now === lastIdTime ? idSeq + 1 : 0;
  lastIdTime = now;
  let s = (now * 100 + idSeq).toString(36).toUpperCase();
  while (s.length < 13) s += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return s.slice(-13).padStart(13, 'M');
}

function safeName(name) {
  const s = String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  return (s || '未命名').slice(0, 120);
}

function splitName(file) {
  const ext = path.extname(file);
  return { name: path.basename(file, ext), ext: ext.slice(1).toLowerCase() };
}

async function writeText(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text);
  await fsp.rename(tmp, file);
}

const writeJson = (file, obj) => writeText(file, JSON.stringify(obj));

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function pool(list, limit, fn) {
  const out = new Array(list.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      out[k] = await fn(list[k], k);
    }
  });
  await Promise.all(workers);
  return out;
}

const itemDir = (id) => path.join(root, 'images', `${id}.info`);
const filePath = (it) => path.join(itemDir(it.id), `${it.name}.${it.ext}`);
const thumbPath = (it) => path.join(itemDir(it.id), `${it.name}_thumbnail.png`);
const liveName = (it, name = it.name) => `${name}_live.${it.liveExt}`;
const livePath = (it) => path.join(itemDir(it.id), liveName(it));

// 发给界面的素材：metadata 原样 + 文件 / 缩略图的地址
// （几万个素材逐个 pathToFileURL 太慢，素材目录的 URL 前缀只算一次）
let urlBase = { root: null, href: '' };
function itemUrl(it, file) {
  if (urlBase.root !== root) urlBase = { root, href: pathToFileURL(path.join(root, 'images')).href + '/' };
  return `${urlBase.href}${encodeURIComponent(`${it.id}.info`)}/${encodeURIComponent(file)}`;
}

function view(it) {
  const v = it.modificationTime || 0;
  return {
    ...it,
    filePath: filePath(it),
    fileUrl: itemUrl(it, `${it.name}.${it.ext}`),
    thumbUrl: it._thumb ? `${itemUrl(it, `${it.name}_thumbnail.png`)}?v=${v}` : null,
    taken: taken.get(it.id)?.[1],
    liveUrl: it.liveExt ? itemUrl(it, liveName(it)) : null,
    _thumb: undefined,
  };
}

function publicMeta() {
  return { root, name: path.basename(root).replace(/\.library$/i, ''), folders: meta.folders || [], tagsGroups: meta.tagsGroups || [], smartFolders: meta.smartFolders || [], quickAccess: meta.quickAccess || [], starredTags: tagsMeta.starredTags || [], historyTags: tagsMeta.historyTags || [] };
}

// ---------- 写盘（合并、延迟） ----------
const dirty = new Set();
let metaDirty = false;
let flushTimer = null;
function schedule() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, 250);
}
function markItem(id) {
  dirty.add(id);
  schedule();
}
function markMeta() {
  metaDirty = true;
  schedule();
}

async function flush() {
  clearTimeout(flushTimer);
  if (!root) return;
  const ids = [...dirty];
  dirty.clear();
  await pool(ids, 16, async (id) => {
    const it = items.get(id);
    if (!it) return;
    const { _thumb, ...data } = it;
    try {
      await writeJson(path.join(itemDir(id), 'metadata.json'), data);
    } catch (e) {
      console.error('write item', id, e.message);
    }
  });
  if (ids.length) {
    const mt = {};
    for (const it of items.values()) mt[it.id] = it.modificationTime || it.mtime || 0;
    try {
      await writeJson(path.join(root, 'mtime.json'), mt);
      knownMt.clear();
      for (const id in mt) knownMt.set(id, mt[id]);
    } catch {}
    scheduleCache();
  }
  if (metaDirty) {
    metaDirty = false;
    meta.modificationTime = Date.now();
    await writeJson(path.join(root, 'metadata.json'), meta).catch((e) => console.error('write meta', e.message));
    await writeJson(path.join(root, 'tags.json'), tagsMeta).catch(() => {});
  }
}

// ---------- 打开 / 新建 ----------
function isLibrary(dir) {
  return fs.existsSync(path.join(dir, 'metadata.json')) && fs.existsSync(path.join(dir, 'images'));
}

async function create(dir) {
  await fsp.mkdir(path.join(dir, 'images'), { recursive: true });
  const m = { folders: [], smartFolders: [], quickAccess: [], tagsGroups: [], modificationTime: Date.now(), applicationVersion: 'magpie-1' };
  await writeJson(path.join(dir, 'metadata.json'), m);
  await writeJson(path.join(dir, 'tags.json'), { historyTags: [], starredTags: [] });
  await writeJson(path.join(dir, 'mtime.json'), {});
  return dir;
}

async function loadItem(id) {
  const dir = itemDir(id);
  let data;
  try {
    data = JSON.parse(await fsp.readFile(path.join(dir, 'metadata.json'), 'utf8'));
  } catch {
    return null;
  }
  const files = await fsp.readdir(dir).catch(() => []);
  data.id = id;
  data.tags = Array.isArray(data.tags) ? data.tags : [];
  data.folders = Array.isArray(data.folders) ? data.folders : [];
  // 文件名和 metadata 不一致时（外部改过），以实际文件为准
  const original = files.find((f) => f !== 'metadata.json' && !f.endsWith('_thumbnail.png') && !f.endsWith('.tmp') && !/_live\.\w+$/.test(f));
  if (original && !files.includes(`${data.name}.${data.ext}`)) {
    const s = splitName(original);
    data.name = s.name;
    data.ext = s.ext;
  }
  data._thumb = files.includes(`${data.name}_thumbnail.png`);
  // 实况照片的视频：以目录里实际有没有 <名称>_live.* 为准
  const live = files.find((f) => f.startsWith(`${data.name}_live.`));
  if (live) data.liveExt = path.extname(live).slice(1).toLowerCase();
  else delete data.liveExt;
  return data;
}

// ---------- 本机缓存 ----------
function cacheFile(dir) {
  const key = crypto.createHash('sha1').update(path.resolve(dir).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(cacheDir, 'library-caches', `${key}.ndjson`);
}

async function loadCache(dir) {
  if (!cacheDir) return null;
  try {
    const lines = (await fsp.readFile(cacheFile(dir), 'utf8')).split('\n');
    const head = JSON.parse(lines[0]);
    if (head.v !== CACHE_VERSION || path.resolve(head.root).toLowerCase() !== path.resolve(dir).toLowerCase()) return null;
    const map = new Map();
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const it = JSON.parse(lines[i]);
      map.set(it.id, it);
    }
    return map;
  } catch {
    return null;
  }
}

// 先把改动写回素材库，再整体写一份缓存（缓存永远不会比素材库新）
async function saveCache() {
  if (!root || !cacheDir) return;
  await flush();
  clearTimeout(cacheTimer);
  const dir = root;
  let text = JSON.stringify({ v: CACHE_VERSION, root: dir, savedAt: Date.now() });
  for (const it of items.values()) text += '\n' + JSON.stringify({ ...it, _mt: knownMt.get(it.id) });
  const file = cacheFile(dir);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await writeText(file, text);
}

// ---------- 拍摄时间 ----------
// 从原文件里读出来的拍摄时间（见 taken.js），日历和“拍摄日期”排序用。只存在本机、和上面的缓存放在一起，
// 不写进素材库：几万个 metadata.json 一起变，OneDrive 会重新同步一遍，Eagle 也会当成都改过。
const taken = new Map(); // 素材ID → [文件大小, 时间文字]；大小变了说明文件换过，重新读
const takenQueue = new Set();
const takenSkip = new Set(); // 这次打开期间读不了的（文件还在网盘上、打不开）
let takenRun = null;

const takenFile = (dir) => cacheFile(dir).replace(/ndjson$/, 'taken.json');

async function loadTaken(dir) {
  try {
    const d = JSON.parse(await fsp.readFile(takenFile(dir), 'utf8'));
    if (d.v === 1) return Object.entries(d.items);
  } catch {}
  return [];
}

async function saveTaken(dir) {
  if (!cacheDir || dir !== root) return;
  const out = {};
  for (const [id, v] of taken) if (items.has(id)) out[id] = v;
  await fsp.mkdir(path.dirname(takenFile(dir)), { recursive: true });
  await writeText(takenFile(dir), JSON.stringify({ v: 1, items: out }));
}

function queueTaken(list) {
  for (const it of list) if (canRead(it.ext) && taken.get(it.id)?.[0] !== it.size && !takenSkip.has(it.id)) takenQueue.add(it.id);
  if (takenQueue.size && !takenRun) takenRun = runTaken(root).catch((e) => console.error('read taken', e.message)).finally(() => {
    takenRun = null;
    if (root && takenQueue.size) queueTaken([]);
  });
}

async function runTaken(dir) {
  await new Promise((r) => setTimeout(r, 400)); // 先让界面出来；连着导入的也凑成一批
  let found = [];
  let sent = Date.now();
  const send = () => {
    if (dir === root) emit('lib:taken', { items: found, left: takenQueue.size });
    found = [];
    sent = Date.now();
  };
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (dir === root && takenQueue.size) {
      const id = takenQueue.values().next().value;
      takenQueue.delete(id);
      const it = items.get(id);
      if (!it) continue;
      const { size } = it;
      const t = await readTaken(filePath(it), it.ext).catch(() => null);
      if (dir !== root) return;
      if (t === null) takenSkip.add(id);
      else {
        taken.set(id, [size, t]);
        if (t) found.push([id, t]);
      }
      if (Date.now() - sent > 1500) send();
    }
  }));
  if (dir !== root) return;
  send();
  await saveTaken(dir);
}

function scheduleCache(delay = 5000) {
  if (!cacheDir) return;
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => saveCache().catch((e) => console.error('save cache', e.message)), delay);
}

async function open(dir, onProgress) {
  if (root) await saveCache().catch(() => {});
  if (!isLibrary(dir)) throw new Error('这个文件夹不是素材库（缺少 metadata.json 或 images 目录）');
  const readJson = (name) => fsp.readFile(path.join(dir, name), 'utf8').then(JSON.parse);
  const [m, t, mt, names, cache, times] = await Promise.all([
    readJson('metadata.json'),
    readJson('tags.json').catch(() => ({})),
    readJson('mtime.json').catch(() => ({})),
    fsp.readdir(path.join(dir, 'images')),
    loadCache(dir),
    loadTaken(dir),
  ]);
  clearTimeout(cacheTimer);
  root = dir;
  meta = { folders: [], smartFolders: [], quickAccess: [], tagsGroups: [], ...m };
  tagsMeta = { historyTags: [], starredTags: [], ...t };
  items.clear();
  knownMt.clear();
  clearTaken();
  for (const [id, v] of times) taken.set(id, v);
  const ids = names.filter((n) => n.endsWith('.info')).map((n) => n.slice(0, -5));

  // mtime.json 里的值和缓存时一样 → 直接用缓存；否则读这一个素材的 metadata.json
  const found = new Map();
  const stale = [];
  for (const id of ids) {
    const c = cache && cache.get(id);
    if (c && c._mt === mt[id]) {
      delete c._mt;
      found.set(id, c);
    } else stale.push(id);
  }
  let done = 0;
  let reloaded = 0;
  await pool(stale, 48, async (id) => {
    const it = await loadItem(id);
    if (it) found.set(id, it), reloaded++;
    if (++done % 500 === 0 && onProgress) onProgress(done, stale.length);
  });
  for (const id of ids) {
    const it = found.get(id);
    if (!it) continue;
    items.set(id, it);
    if (mt[id] !== undefined) knownMt.set(id, mt[id]);
  }
  // 有新读的、或缓存里有已不存在的素材，就把缓存更新一下
  if (!cache || reloaded || cache.size !== ids.length - stale.length) scheduleCache(3000);
  queueTaken(items.values());
  return snapshot();
}

function clearTaken() {
  taken.clear();
  takenQueue.clear();
  takenSkip.clear();
}

function close() {
  clearTimeout(cacheTimer);
  root = null;
  meta = null;
  items.clear();
  knownMt.clear();
  clearTaken();
}

function snapshot() {
  return { meta: publicMeta(), items: [...items.values()].map(view), takenLeft: takenQueue.size };
}

function current() {
  return root;
}

// ---------- 导入 ----------
async function walk(dir, rel, out) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (IGNORE.has(e.name.toLowerCase()) || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, [...rel, e.name], out);
    else if (e.isFile()) out.push({ file: p, rel });
  }
}

// 按相对路径在 parentId 下找或建文件夹
function ensureFolderPath(parentId, names) {
  let pid = parentId;
  for (const raw of names) {
    const name = raw.normalize('NFC'); // Mac 上的文件名可能是拆开的写法（é = e + ´），统一后两边才对得上
    const list = pid ? findFolder(pid)?.children || [] : meta.folders;
    let f = list.find((x) => x.name === name);
    if (!f) f = createFolderRaw(name, pid);
    pid = f.id;
  }
  return pid;
}

async function addFile(src, opts = {}) {
  const destinationRoot = root;
  const { name: base, ext } = splitName(opts.fileName || src);
  const id = genId();
  const name = safeName(opts.name || base);
  const dir = itemDir(id);
  await fsp.mkdir(dir, { recursive: true });
  const dest = path.join(dir, `${name}${ext ? '.' + ext : ''}`);
  if (opts.write) {
    // 由别人直接写进素材目录（设备上的大视频）；写完才改成正式的名字，失败就把目录清掉
    try {
      await opts.write(`${dest}.tmp`);
      if (destinationRoot !== root) throw Error('素材库已切换');
      await fsp.rename(`${dest}.tmp`, dest);
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  } else if (opts.buffer) await fsp.writeFile(dest, opts.buffer);
  else await fsp.copyFile(src, dest);
  let liveExt;
  if (opts.liveBuffer) {
    liveExt = 'mov';
    await fsp.writeFile(path.join(dir, `${name}_live.mov`), opts.liveBuffer);
  } else if (opts.live) {
    liveExt = splitName(opts.live).ext || 'mov';
    await fsp.copyFile(opts.live, path.join(dir, `${name}_live.${liveExt}`));
  }
  const st = await fsp.stat(dest);
  let srcStat = null;
  if (!opts.buffer && !opts.write) srcStat = await fsp.stat(src).catch(() => null);
  const now = Date.now();
  const it = {
    id,
    name,
    size: st.size,
    btime: now,
    mtime: srcStat ? Math.round(srcStat.mtimeMs) : now,
    ext,
    tags: [...new Set(opts.tags || [])],
    folders: opts.folders ? [...new Set(opts.folders.filter(Boolean))] : [],
    isDeleted: false,
    url: opts.url || '',
    annotation: opts.annotation || '',
    modificationTime: now,
    lastModified: now,
    palettes: [],
    width: 0,
    height: 0,
    _thumb: false,
  };
  if (opts.star) it.star = opts.star;
  if (liveExt) it.liveExt = liveExt;
  if (destinationRoot !== root) throw Error('素材库已切换');
  if (opts.verify) {
    const { _thumb, ...data } = it;
    await writeJson(path.join(dir, 'metadata.json'), data);
    if (destinationRoot !== root) throw Error('素材库已切换');
  }
  items.set(id, it);
  markItem(id);
  return it;
}

// 导入本地文件 / 文件夹。文件夹会在素材库里建同名文件夹（保持层级）
async function importPaths(paths, opts = {}, onProgress) {
  const jobs = [];
  for (const p of paths) {
    const st = await fsp.stat(p).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      const files = [];
      await walk(p, [path.basename(p)], files);
      jobs.push(...files);
    } else jobs.push({ file: p, rel: [] });
  }
  // 苹果实况照片：同一目录下同名的 HEIC/JPG + MOV 合成一个素材
  const attached = await pairLivePhotos(jobs);
  let metaChanged = false;
  const created = [];
  let done = 0;
  for (const job of jobs) {
    let folders = opts.folderId ? [opts.folderId] : [];
    if (job.rel.length) {
      folders = [ensureFolderPath(opts.folderId || null, job.rel)];
      metaChanged = true;
    }
    try {
      created.push(await addFile(job.file, { folders, tags: opts.tags, live: job.live }));
    } catch (e) {
      console.error('import', job.file, e.message);
    }
    done++;
    if (onProgress && (done % 10 === 0 || done === jobs.length)) onProgress(done, jobs.length);
  }
  if (metaChanged) {
    markMeta();
    emit('lib:meta', publicMeta());
  }
  const all = [...created, ...attached];
  emitItems(all);
  return all.map((i) => i.id);
}

// ---------- 苹果实况照片 ----------
// 实况照片从 iPhone 导出后是两个文件：IMG_1234.HEIC（照片）+ IMG_1234.MOV（约 3 秒的视频），
// 两边都写着同一个“内容标识符”（ContentIdentifier）：照片在苹果 MakerNote 里，视频在
// com.apple.quicktime.content.identifier 里。能读到就按它配对，读不到再按“同名 + 视频不大”来认。
const LIVE_IMAGE_EXT = new Set(['heic', 'heif', 'jpg', 'jpeg']);
const LIVE_VIDEO_EXT = new Set(['mov']);
const UUID_RE = /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/;
const LIVE_GUESS_MAX = 30 * 1024 * 1024; // 没有标识符时，超过这个大小的 MOV 不当实况视频

async function readHeadTail(file, size) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size: total } = await fh.stat();
    if (total <= size * 2) {
      const all = Buffer.alloc(total);
      await fh.read(all, 0, total, 0);
      return all;
    }
    const buf = Buffer.alloc(size * 2);
    await fh.read(buf, 0, size, 0);
    await fh.read(buf, size, size, total - size);
    return buf;
  } finally {
    await fh.close();
  }
}

async function liveContentId(file, kind) {
  try {
    const buf = await readHeadTail(file, kind === 'video' ? 2 * 1024 * 1024 : 1024 * 1024);
    const marker = kind === 'video' ? 'com.apple.quicktime.content.identifier' : 'Apple iOS';
    for (let k = buf.indexOf(marker); k >= 0; k = buf.indexOf(marker, k + 1)) {
      const m = UUID_RE.exec(buf.toString('latin1', k, k + 16384));
      if (m) return m[0];
    }
  } catch {}
  return null;
}

// strict：必须两边都读到标识符且一致（用于和库里已有的照片配对，防止 IMG_1234 这种重名配错）
async function isLivePair(imageFile, videoFile, strict) {
  const [a, b] = await Promise.all([liveContentId(imageFile, 'image'), liveContentId(videoFile, 'video')]);
  if (a && b) return a === b;
  if (strict) return false;
  const st = await fsp.stat(videoFile).catch(() => null);
  return !!st && st.size <= LIVE_GUESS_MAX;
}

// 把导入列表里成对的 MOV 挂到照片上（job.live），并从列表里拿掉；
// 剩下单独的 MOV 如果和库里已有的照片是一对（标识符一致），直接补进那个素材。返回补过的素材。
async function pairLivePhotos(jobs) {
  const groups = new Map();
  jobs.forEach((job, i) => {
    const { name, ext } = splitName(job.file);
    const key = `${path.dirname(job.file).toLowerCase()}|${name.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { img: [], vid: [] });
    if (LIVE_IMAGE_EXT.has(ext)) groups.get(key).img.push(i);
    else if (LIVE_VIDEO_EXT.has(ext)) groups.get(key).vid.push(i);
  });
  const drop = new Set();
  const lone = [];
  const isHeif = (i) => /^hei[cf]$/.test(splitName(jobs[i].file).ext);
  for (const g of groups.values()) {
    if (g.vid.length !== 1) continue;
    const v = g.vid[0];
    if (!g.img.length) {
      lone.push(v);
      continue;
    }
    // 同名的 HEIC 和 JPG 都在时优先 HEIC（原片）
    const imgs = [...g.img].sort((a, b) => isHeif(b) - isHeif(a));
    for (const i of imgs) {
      if (await isLivePair(jobs[i].file, jobs[v].file, false)) {
        jobs[i].live = jobs[v].file;
        drop.add(v);
        break;
      }
    }
  }
  const attached = [];
  for (const v of lone) {
    const { name, ext } = splitName(jobs[v].file);
    const lower = name.toLowerCase();
    for (const it of items.values()) {
      if (it.isDeleted || it.liveExt || it.name.toLowerCase() !== lower || !LIVE_IMAGE_EXT.has(it.ext)) continue;
      if (!(await isLivePair(filePath(it), jobs[v].file, true))) continue;
      try {
        await fsp.copyFile(jobs[v].file, path.join(itemDir(it.id), `${it.name}_live.${ext}`));
        it.liveExt = ext;
        it.modificationTime = Date.now();
        markItem(it.id);
        attached.push(it);
        drop.add(v);
      } catch (e) {
        console.error('attach live', e.message);
      }
      break;
    }
  }
  for (const i of [...drop].sort((a, b) => b - a)) jobs.splice(i, 1);
  return attached;
}

// 手动合成：把一个视频素材并进一张照片，成为实况照片；视频原来的素材目录移到系统回收站
async function mergeLive(imageId, videoId) {
  const img = items.get(imageId);
  const vid = items.get(videoId);
  if (!img || !vid) throw new Error('找不到素材');
  if (img.liveExt) throw new Error('这张照片已经是实况照片了');
  if (!['mov', 'mp4', 'm4v'].includes(vid.ext)) throw new Error('只能用 MOV / MP4 视频合成实况照片');
  const src = filePath(vid);
  const dest = path.join(itemDir(img.id), `${img.name}_live.${vid.ext}`);
  try {
    await fsp.rename(src, dest);
  } catch {
    await fsp.copyFile(src, dest);
  }
  img.liveExt = vid.ext;
  img.tags = [...new Set([...img.tags, ...vid.tags])];
  img.folders = [...new Set([...img.folders, ...vid.folders])];
  if (!img.annotation && vid.annotation) img.annotation = vid.annotation;
  img.modificationTime = Date.now();
  markItem(img.id);
  items.delete(vid.id);
  dirty.delete(vid.id);
  await flush();
  try {
    await shell.trashItem(itemDir(vid.id));
  } catch {
    await fsp.rm(itemDir(vid.id), { recursive: true, force: true }).catch(() => {});
  }
  emitItems([img], [vid.id]);
}

// 拆开：实况视频变回一个单独的视频素材，照片变回普通照片
async function splitLive(id) {
  const it = items.get(id);
  if (!it || !it.liveExt) return null;
  const src = livePath(it);
  const vid = await addFile(src, { name: it.name, fileName: `${it.name}.${it.liveExt}`, folders: it.folders, tags: it.tags });
  await fsp.rm(src, { force: true }).catch(() => {});
  delete it.liveExt;
  it.modificationTime = Date.now();
  markItem(it.id);
  emitItems([it, vid]);
  return vid.id;
}

async function importBuffer(buffer, fileName, opts = {}) {
  const it = await addFile(fileName, { ...opts, buffer, fileName });
  emitItems([it]);
  return it.id;
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}

async function verifySaved(id, expected) {
  const it = items.get(id);
  if (!it || it.isDeleted) throw Error('已导入的素材发生变化');
  const file = filePath(it);
  const saved = JSON.parse(await fsp.readFile(path.join(itemDir(id), 'metadata.json'), 'utf8'));
  if (saved.id !== id || saved.isDeleted || saved.name !== it.name ||
      (await hashFile(file)) !== expected ||
      items.get(id) !== it || it.isDeleted) throw Error('电脑上的原图或素材信息校验失败');
}

// live: the Live Photo's MOV bytes (iPhone / iPad by cable), saved next to the photo like an imported pair.
async function importVerified(buffer, name, folder, expected, live) {
  const it = await addFile(name, { buffer, fileName: name, folders: folder ? [folder] : [], verify: true, liveBuffer: live || null });
  await verifySaved(it.id, expected);
  emitItems([it]);
  return it.id;
}

// 从手机存进来的：手机相册记着拍摄时间，文件里不一定有（截图、存下来的图），记进这个素材自己的信息里
function stamp(id, time) {
  const it = items.get(id);
  if (!it || !(time > 0)) return;
  it.takenAt = Math.round(time);
  markItem(id);
  emitItems([it]);
}

// 视频可能有几个 GB：write(file) 直接把内容写到素材目录里，返回应有的 SHA-256
async function importStreamed(name, folder, write) {
  let expected;
  const it = await addFile(name, { fileName: name, folders: folder ? [folder] : [], verify: true, write: async (file) => (expected = await write(file)) });
  await verifySaved(it.id, expected);
  emitItems([it]);
  return it.id;
}

// ---------- 修改素材 ----------
function emitItems(list, removed = []) {
  if (list.length || removed.length) emit('lib:items', { upsert: list.map(view), remove: removed });
  queueTaken(list);
}

function rememberTags(tags) {
  if (!tags.length) return;
  tagsMeta.historyTags = [...new Set([...tags, ...(tagsMeta.historyTags || [])])].slice(0, 60);
  markMeta();
}

async function renameFiles(it, newName) {
  newName = safeName(newName);
  if (newName === it.name) return;
  const oldFile = filePath(it);
  const oldThumb = thumbPath(it);
  const newFile = path.join(itemDir(it.id), `${newName}.${it.ext}`);
  await fsp.rename(oldFile, newFile);
  if (it._thumb) await fsp.rename(oldThumb, path.join(itemDir(it.id), `${newName}_thumbnail.png`)).catch(() => {});
  if (it.liveExt) await fsp.rename(livePath(it), path.join(itemDir(it.id), liveName(it, newName))).catch(() => {});
  it.name = newName;
}

// patch 支持：name annotation url star tags folders addTags removeTags addFolders removeFolders
async function update(ids, patch) {
  const changed = [];
  const now = Date.now();
  for (const id of ids) {
    const it = items.get(id);
    if (!it) continue;
    if (patch.name != null && ids.length === 1) {
      try {
        await renameFiles(it, patch.name);
      } catch (e) {
        throw new Error(`重命名失败：${e.message}`);
      }
    }
    if (patch.annotation != null) it.annotation = String(patch.annotation);
    if (patch.url != null) it.url = String(patch.url);
    if (patch.star != null) {
      if (patch.star > 0) it.star = Math.max(0, Math.min(5, patch.star | 0));
      else delete it.star;
    }
    if (patch.tags) it.tags = [...new Set(patch.tags.map((t) => String(t).trim()).filter(Boolean))];
    if (patch.addTags) it.tags = [...new Set([...it.tags, ...patch.addTags.map((t) => String(t).trim()).filter(Boolean)])];
    if (patch.removeTags) it.tags = it.tags.filter((t) => !patch.removeTags.includes(t));
    if (patch.folders) it.folders = [...new Set(patch.folders)];
    if (patch.addFolders) it.folders = [...new Set([...it.folders, ...patch.addFolders])];
    if (patch.removeFolders) it.folders = it.folders.filter((f) => !patch.removeFolders.includes(f));
    it.modificationTime = now;
    it.lastModified = now;
    markItem(id);
    changed.push(it);
  }
  rememberTags([...(patch.tags || []), ...(patch.addTags || [])]);
  emitItems(changed);
}

// 界面生成好缩略图、尺寸、色板后回写
async function setDerived(id, d) {
  const it = items.get(id);
  if (!it) return;
  if (d.png) {
    await fsp.writeFile(thumbPath(it), Buffer.from(d.png));
    it._thumb = true;
  }
  if (d.width) it.width = d.width;
  if (d.height) it.height = d.height;
  if (d.palettes) it.palettes = d.palettes;
  if (d.duration) it.duration = d.duration;
  it.noThumbnail = !!d.noThumbnail || undefined;
  if (!it.noThumbnail) delete it.noThumbnail;
  it.modificationTime = Date.now();
  markItem(id);
  emitItems([it]);
}

function trash(ids, flag = true) {
  const changed = [];
  for (const id of ids) {
    const it = items.get(id);
    if (!it) continue;
    it.isDeleted = flag;
    if (flag) it.deletedTime = Date.now();
    else delete it.deletedTime;
    it.modificationTime = Date.now();
    markItem(id);
    changed.push(it);
  }
  emitItems(changed);
}

// 彻底删除：把素材目录移到系统回收站，万一删错还能从回收站找回
async function destroy(ids) {
  const removed = [];
  await flush();
  for (const id of ids) {
    if (!items.has(id)) continue;
    try {
      await shell.trashItem(itemDir(id));
    } catch {
      await fsp.rm(itemDir(id), { recursive: true, force: true }).catch(() => {});
    }
    items.delete(id);
    dirty.delete(id);
    removed.push(id);
  }
  emitItems([], removed);
  if (removed.length) markItem('__mtime__');
}

function get(id) {
  const it = items.get(id);
  return it ? view(it) : null;
}

// ---------- 文件夹 ----------
function walkFolders(list, fn, parent = null) {
  for (let i = 0; i < list.length; i++) {
    if (fn(list[i], list, i, parent) === false) return false;
    if (list[i].children && walkFolders(list[i].children, fn, list[i]) === false) return false;
  }
}

function findFolder(id) {
  let found = null;
  walkFolders(meta.folders, (f) => {
    if (f.id === id) {
      found = f;
      return false;
    }
  });
  return found;
}

function locateFolder(id) {
  let found = null;
  walkFolders(meta.folders, (f, list, index, parent) => {
    if (f.id === id) {
      found = { folder: f, list, index, parent };
      return false;
    }
  });
  return found;
}

function createFolderRaw(name, parentId) {
  const f = { id: genId(), name: String(name || '新建文件夹').trim() || '新建文件夹', description: '', children: [], modificationTime: Date.now(), tags: [], iconColor: '', password: '', passwordTips: '' };
  const parent = parentId ? findFolder(parentId) : null;
  if (parent) (parent.children = parent.children || []).push(f);
  else meta.folders.push(f);
  return f;
}

function folderChanged() {
  markMeta();
  emit('lib:meta', publicMeta());
}

function createFolder(name, parentId) {
  const f = createFolderRaw(name, parentId);
  folderChanged();
  return f.id;
}

function updateFolder(id, patch) {
  const f = findFolder(id);
  if (!f) return;
  for (const k of ['name', 'description', 'iconColor']) if (patch[k] != null) f[k] = String(patch[k]);
  f.modificationTime = Date.now();
  folderChanged();
}

function deleteFolder(id) {
  const loc = locateFolder(id);
  if (!loc) return;
  const gone = new Set();
  walkFolders([loc.folder], (f) => {
    gone.add(f.id);
  });
  loc.list.splice(loc.index, 1);
  const changed = [];
  for (const it of items.values()) {
    if (it.folders.some((f) => gone.has(f))) {
      it.folders = it.folders.filter((f) => !gone.has(f));
      markItem(it.id);
      changed.push(it);
    }
  }
  folderChanged();
  emitItems(changed);
}

// 移动文件夹：放到 targetId 里面（position = 'inside'）或它的前后（'before' / 'after'）；targetId 为空则放到根末尾
function moveFolder(id, targetId, position = 'inside') {
  if (id === targetId) return;
  const loc = locateFolder(id);
  if (!loc) return;
  // 不能放进自己的子孙里
  let bad = false;
  if (targetId) walkFolders([loc.folder], (f) => {
    if (f.id === targetId) bad = true;
  });
  if (bad) return;
  loc.list.splice(loc.index, 1);
  if (!targetId) meta.folders.push(loc.folder);
  else if (position === 'inside') {
    const t = findFolder(targetId);
    (t.children = t.children || []).push(loc.folder);
  } else {
    const t = locateFolder(targetId);
    t.list.splice(position === 'before' ? t.index : t.index + 1, 0, loc.folder);
  }
  folderChanged();
}

// ---------- 标签 ----------
function renameTag(from, to) {
  to = String(to || '').trim();
  if (!to || from === to) return;
  const changed = [];
  for (const it of items.values()) {
    if (it.tags.includes(from)) {
      it.tags = [...new Set(it.tags.map((t) => (t === from ? to : t)))];
      markItem(it.id);
      changed.push(it);
    }
  }
  for (const g of meta.tagsGroups || []) g.tags = [...new Set((g.tags || []).map((t) => (t === from ? to : t)))];
  tagsMeta.starredTags = (tagsMeta.starredTags || []).map((t) => (t === from ? to : t));
  tagsMeta.historyTags = (tagsMeta.historyTags || []).map((t) => (t === from ? to : t));
  folderChanged();
  emitItems(changed);
}

function deleteTag(tag) {
  const changed = [];
  for (const it of items.values()) {
    if (it.tags.includes(tag)) {
      it.tags = it.tags.filter((t) => t !== tag);
      markItem(it.id);
      changed.push(it);
    }
  }
  for (const g of meta.tagsGroups || []) g.tags = (g.tags || []).filter((t) => t !== tag);
  tagsMeta.starredTags = (tagsMeta.starredTags || []).filter((t) => t !== tag);
  tagsMeta.historyTags = (tagsMeta.historyTags || []).filter((t) => t !== tag);
  folderChanged();
  emitItems(changed);
}

function starTag(tag, on) {
  const s = new Set(tagsMeta.starredTags || []);
  if (on) s.add(tag);
  else s.delete(tag);
  tagsMeta.starredTags = [...s];
  folderChanged();
}

// ---------- 导出 ----------
async function exportTo(ids, destDir) {
  let n = 0;
  for (const id of ids) {
    const it = items.get(id);
    if (!it) continue;
    let base = it.name;
    const taken = async (b) => (await exists(path.join(destDir, `${b}.${it.ext}`))) || (!!it.liveExt && (await exists(path.join(destDir, `${b}.${it.liveExt}`))));
    for (let k = 2; await taken(base); k++) base = `${it.name} (${k})`;
    await fsp.copyFile(filePath(it), path.join(destDir, `${base}.${it.ext}`));
    // 实况照片导出成苹果的标准形式：同名的照片 + MOV，导回相册软件还能认出来
    if (it.liveExt) await fsp.copyFile(livePath(it), path.join(destDir, `${base}.${it.liveExt}`)).catch(() => {});
    n++;
  }
  return n;
}

function filePathOf(id) {
  const it = items.get(id);
  return it ? filePath(it) : null;
}

function thumbPathOf(id) {
  const it = items.get(id);
  return it && it._thumb ? thumbPath(it) : null;
}

module.exports = {
  init: (opts) => {
    emit = opts.emit;
    cacheDir = opts.cacheDir || null;
  },
  create,
  open,
  close,
  flush,
  saveCache,
  current,
  isLibrary,
  snapshot,
  importPaths,
  importBuffer,
  importVerified,
  importStreamed,
  stamp,
  verifySaved,
  hasFolder: id => !!findFolder(id),
  update,
  setDerived,
  trash,
  destroy,
  get,
  createFolder,
  updateFolder,
  deleteFolder,
  moveFolder,
  renameTag,
  deleteTag,
  starTag,
  exportTo,
  mergeLive,
  splitLive,
  filePathOf,
  thumbPathOf,
};
