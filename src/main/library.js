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
  const s = String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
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
  const original = files.find((f) => f !== 'metadata.json' && !f.endsWith('_thumbnail.png') && !f.endsWith('.tmp'));
  if (original && !files.includes(`${data.name}.${data.ext}`)) {
    const s = splitName(original);
    data.name = s.name;
    data.ext = s.ext;
  }
  data._thumb = files.includes(`${data.name}_thumbnail.png`);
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

function scheduleCache(delay = 5000) {
  if (!cacheDir) return;
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => saveCache().catch((e) => console.error('save cache', e.message)), delay);
}

async function open(dir, onProgress) {
  if (root) await saveCache().catch(() => {});
  if (!isLibrary(dir)) throw new Error('这个文件夹不是素材库（缺少 metadata.json 或 images 目录）');
  const readJson = (name) => fsp.readFile(path.join(dir, name), 'utf8').then(JSON.parse);
  const [m, t, mt, names, cache] = await Promise.all([
    readJson('metadata.json'),
    readJson('tags.json').catch(() => ({})),
    readJson('mtime.json').catch(() => ({})),
    fsp.readdir(path.join(dir, 'images')),
    loadCache(dir),
  ]);
  clearTimeout(cacheTimer);
  root = dir;
  meta = { folders: [], smartFolders: [], quickAccess: [], tagsGroups: [], ...m };
  tagsMeta = { historyTags: [], starredTags: [], ...t };
  items.clear();
  knownMt.clear();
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
  return snapshot();
}

function close() {
  clearTimeout(cacheTimer);
  root = null;
  meta = null;
  items.clear();
  knownMt.clear();
}

function snapshot() {
  return { meta: publicMeta(), items: [...items.values()].map(view) };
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
  for (const name of names) {
    const list = pid ? findFolder(pid)?.children || [] : meta.folders;
    let f = list.find((x) => x.name === name);
    if (!f) f = createFolderRaw(name, pid);
    pid = f.id;
  }
  return pid;
}

async function addFile(src, opts = {}) {
  const { name: base, ext } = splitName(opts.fileName || src);
  const id = genId();
  const name = safeName(opts.name || base);
  const dir = itemDir(id);
  await fsp.mkdir(dir, { recursive: true });
  const dest = path.join(dir, `${name}${ext ? '.' + ext : ''}`);
  if (opts.buffer) await fsp.writeFile(dest, opts.buffer);
  else await fsp.copyFile(src, dest);
  const st = await fsp.stat(dest);
  let srcStat = null;
  if (!opts.buffer) srcStat = await fsp.stat(src).catch(() => null);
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
      created.push(await addFile(job.file, { folders, tags: opts.tags }));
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
  emitItems(created);
  return created.map((i) => i.id);
}

async function importBuffer(buffer, fileName, opts = {}) {
  const it = await addFile(fileName, { ...opts, buffer, fileName });
  emitItems([it]);
  return it.id;
}

// ---------- 修改素材 ----------
function emitItems(list, removed = []) {
  if (list.length || removed.length) emit('lib:items', { upsert: list.map(view), remove: removed });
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
    let dest = path.join(destDir, `${it.name}.${it.ext}`);
    for (let k = 2; await exists(dest); k++) dest = path.join(destDir, `${it.name} (${k}).${it.ext}`);
    await fsp.copyFile(filePath(it), dest);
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
  filePathOf,
  thumbPathOf,
};
