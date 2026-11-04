// 应用设置：存在 userData/settings.json。素材库自身的数据存在素材库目录里，不在这里。
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  theme: 'system', // system | light | dark
  autoUpdate: true,
  lastLibrary: null,
  recentLibraries: [],
  window: { width: 1360, height: 860, maximized: false },
  view: { layout: 'masonry', size: 220, sort: 'btime', order: 'desc', showName: true, sidebarWidth: 232, inspector: true },
};

let data = null;
const file = () => path.join(app.getPath('userData'), 'settings.json');

function load() {
  if (data) return data;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    data = { ...DEFAULTS, ...raw, view: { ...DEFAULTS.view, ...(raw.view || {}) }, window: { ...DEFAULTS.window, ...(raw.window || {}) } };
  } catch {
    data = JSON.parse(JSON.stringify(DEFAULTS));
  }
  return data;
}

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 300);
}
function flush() {
  clearTimeout(timer);
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(data, null, 2));
  } catch {}
}

function get() {
  return load();
}
function set(patch) {
  load();
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && data[k] && typeof data[k] === 'object') data[k] = { ...data[k], ...v };
    else data[k] = v;
  }
  save();
  return data;
}

function addRecent(libPath) {
  load();
  data.recentLibraries = [libPath, ...data.recentLibraries.filter((p) => p !== libPath)].slice(0, 10);
  data.lastLibrary = libPath;
  save();
}

module.exports = { get, set, flush, addRecent };
