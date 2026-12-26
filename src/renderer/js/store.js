// 界面状态：素材数据、当前分区、搜索与筛选、排序、选中
import { bus, kindOf, rgbToLab, labDist } from './util.js';
import { takenOf, dayKey } from './moments.js';

export const state = {
  meta: null, // { root, name, folders, tagsGroups, starredTags, historyTags }
  items: new Map(),
  section: 'all',
  search: '',
  filters: { color: null, kinds: new Set(), tags: new Set(), rating: 0 },
  sort: 'btime',
  order: 'desc',
  layout: 'masonry',
  size: 220,
  showName: true,
  calendar: false, // 日历栏开着
  group: 'day', // 按拍摄日期排序时怎么分组：day / month / none
  fileDates: false, // 当前分区里，没有拍摄时间的素材用不用文件日期（见 usesFileDates）
  takenLeft: 0, // 还有多少个文件没读拍摄时间
  view: [],
  selection: new Set(),
  anchor: null,
  folderMap: new Map(),
  counts: { all: 0, uncategorized: 0, untagged: 0, trash: 0, folders: new Map(), tags: new Map() },
  randomOrder: new Map(),
  expanded: new Set(JSON.parse(localStorage.getItem('magpie-expanded') || '[]')),
};

export const SORTS = [
  { key: 'btime', label: '添加日期' },
  { key: 'mtime', label: '修改日期' },
  { key: 'taken', label: '拍摄日期' },
  { key: 'name', label: '名称' },
  { key: 'size', label: '文件大小' },
  { key: 'dims', label: '尺寸' },
  { key: 'star', label: '评分' },
  { key: 'ext', label: '类型' },
];

export const SECTION_TITLES = { all: '全部', uncategorized: '未分类', untagged: '未标签', random: '随机', tags: '标签管理', trash: '回收站' };

// ---------- 数据 ----------
function indexFolders() {
  state.folderMap = new Map();
  const walk = (list, parent, depth) => {
    for (const f of list || []) {
      state.folderMap.set(f.id, { folder: f, parent, depth });
      walk(f.children, f.id, depth + 1);
    }
  };
  walk(state.meta?.folders, null, 0);
}

export function setLibrary(snap) {
  state.meta = snap.meta;
  state.items = new Map(snap.items.map((i) => [i.id, i]));
  state.selection.clear();
  state.anchor = null;
  state.takenLeft = snap.takenLeft || 0;
  state.section = 'all';
  state.search = '';
  state.filters = { color: null, kinds: new Set(), tags: new Set(), rating: 0 };
  indexFolders();
  recompute(true);
  bus.emit('meta');
  bus.emit('section');
}

export function setMeta(meta) {
  state.meta = meta;
  indexFolders();
  if (state.section.startsWith('folder:') && !state.folderMap.has(state.section.slice(7))) state.section = 'all';
  scheduleRecompute();
  bus.emit('meta');
}

export function applyItems({ upsert = [], remove = [] }) {
  for (const it of upsert) state.items.set(it.id, it);
  for (const id of remove) {
    state.items.delete(id);
    state.selection.delete(id);
  }
  bus.emit('items:raw', { upsert, remove });
  scheduleRecompute();
}

// 主进程读出了一批拍摄时间
export function applyTaken({ items, left }) {
  const upsert = [];
  for (const [id, t] of items) {
    const it = state.items.get(id);
    if (it) upsert.push(Object.assign(it, { taken: t, _taken: undefined }));
  }
  state.takenLeft = left;
  bus.emit('items:raw', { upsert, remove: [] }); // 信息面板开着这一项时，补上拍摄日期
  if (timeline()) scheduleRecompute();
}

let recomputeTimer = null;
export function scheduleRecompute() {
  if (recomputeTimer) return;
  recomputeTimer = setTimeout(() => {
    recomputeTimer = null;
    recompute();
  }, 60);
}

// ---------- 统计 ----------
function computeCounts() {
  const c = { all: 0, uncategorized: 0, untagged: 0, trash: 0, folders: new Map(), tags: new Map(), size: 0 };
  // 文件夹数字递归计算：包含所有子文件夹里的素材，同一素材在父子文件夹里都有时只算一次
  const chain = new Map(); // 文件夹ID → [自己, 父, 祖父…]
  for (const id of state.folderMap.keys()) {
    const ids = [];
    for (let cur = id; cur && !ids.includes(cur); cur = state.folderMap.get(cur)?.parent) ids.push(cur);
    chain.set(id, ids);
  }
  const seen = new Set();
  for (const it of state.items.values()) {
    if (it.isDeleted) {
      c.trash++;
      continue;
    }
    c.all++;
    c.size += it.size || 0;
    const fs = it.folders.filter((f) => state.folderMap.has(f));
    if (!fs.length) c.uncategorized++;
    seen.clear();
    for (const f of fs) for (const a of chain.get(f)) seen.add(a);
    for (const f of seen) c.folders.set(f, (c.folders.get(f) || 0) + 1);
    if (!it.tags.length) c.untagged++;
    for (const t of it.tags) c.tags.set(t, (c.tags.get(t) || 0) + 1);
  }
  state.counts = c;
}

// ---------- 视图 ----------
function sectionFilter() {
  const s = state.section;
  if (s === 'phone' || s === 'usb') return () => false;
  if (s === 'trash') return (it) => it.isDeleted;
  const live = (fn) => (it) => !it.isDeleted && fn(it);
  if (s === 'uncategorized') return live((it) => !it.folders.some((f) => state.folderMap.has(f)));
  if (s === 'untagged') return live((it) => !it.tags.length);
  if (s.startsWith('folder:')) {
    // 父文件夹也显示所有子文件夹里的素材，和侧栏的递归数字一致
    const ids = folderSubtree(s.slice(7));
    return live((it) => it.folders.some((f) => ids.has(f)));
  }
  if (s.startsWith('tag:')) {
    const t = s.slice(4);
    return live((it) => it.tags.includes(t));
  }
  return live(() => true);
}

let colorLab = null;
function matches(it) {
  const f = state.filters;
  if (f.kinds.size && !f.kinds.has(kindOf(it.ext))) return false;
  if (f.rating && (it.star || 0) < f.rating) return false;
  if (f.tags.size) for (const t of f.tags) if (!it.tags.includes(t)) return false;
  if (f.color) {
    if (!it.palettes || !it.palettes.length) return false;
    let ok = false;
    for (const p of it.palettes) {
      if ((p.ratio || 0) < 6) continue;
      if (!p._lab) p._lab = rgbToLab(p.color);
      if (labDist(p._lab, colorLab) < 22) {
        ok = true;
        break;
      }
    }
    if (!ok) return false;
  }
  if (state.search) {
    const hay = `${it.name}\n${it.ext}\n${it.tags.join('\n')}\n${it.annotation || ''}\n${it.url || ''}`.toLowerCase();
    for (const w of state.search.toLowerCase().split(/\s+/).filter(Boolean)) if (!hay.includes(w)) return false;
  }
  return true;
}

// ---------- 时间线 ----------
export const canTimeline = () => !['random', 'trash', 'tags', 'phone', 'usb'].includes(state.section);
export const timeline = () => state.sort === 'taken' && canTimeline();
export const taken = (it) => (it._taken ??= takenOf(it)); // 素材更新时会换成新对象，不会留着旧的

// 没有拍摄时间的素材（AI 图、存下来的图），要不要按文件的修改日期排进日历。
// 每个分区各记各的；没选过时，几乎都没有拍摄时间的分区（比如 AI 图片）才用，
// 免得把导出、拷贝的日子当成拍摄日期混进生活照里。
const FILE_DATES = 'magpie-file-dates';
const fileDateChoices = () => JSON.parse(localStorage.getItem(FILE_DATES) || '{}');
function usesFileDates(inSection) {
  const choice = fileDateChoices()[state.section];
  if (choice !== undefined) return choice;
  if (state.takenLeft) return false; // 还没读完，说不准
  let n = 0;
  let dated = 0;
  for (const it of state.items.values()) if (inSection(it)) {
    n++;
    if (taken(it).t) dated++;
  }
  return dated < n * 0.05;
}

export function setFileDates(on) {
  localStorage.setItem(FILE_DATES, JSON.stringify({ ...fileDateChoices(), [state.section]: on }));
  recompute(true);
}

function dateItems(list, inSection) {
  state.fileDates = usesFileDates(inSection);
  const end = Date.now() + 86400000;
  for (const it of list) {
    it.t = taken(it).t || (state.fileDates && it.mtime < end ? it.mtime : 0);
    it.day = dayKey(it.t);
  }
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
function comparator() {
  const dir = state.order === 'asc' ? 1 : -1;
  const key = state.sort;
  const val = {
    btime: (i) => i.btime || 0,
    mtime: (i) => i.mtime || 0,
    size: (i) => i.size || 0,
    dims: (i) => (i.width || 0) * (i.height || 0),
    star: (i) => i.star || 0,
  }[key];
  if (key === 'taken') return (a, b) => !a.t - !b.t || dir * (a.t - b.t) || collator.compare(a.name, b.name); // 没有日期的总在最后
  if (key === 'name') return (a, b) => dir * collator.compare(a.name, b.name);
  if (key === 'ext') return (a, b) => dir * (a.ext.localeCompare(b.ext) || collator.compare(a.name, b.name));
  return (a, b) => dir * (val(a) - val(b)) || (b.btime || 0) - (a.btime || 0);
}

export function recompute(force) {
  computeCounts();
  colorLab = state.filters.color ? rgbToLab(state.filters.color) : null;
  const sf = sectionFilter();
  let list = [];
  if (state.section !== 'tags') for (const it of state.items.values()) if (sf(it) && matches(it)) list.push(it);
  if (state.section === 'random') {
    for (const it of list) if (!state.randomOrder.has(it.id)) state.randomOrder.set(it.id, Math.random());
    list.sort((a, b) => state.randomOrder.get(a.id) - state.randomOrder.get(b.id));
  } else if (state.section === 'trash') list.sort((a, b) => (b.deletedTime || 0) - (a.deletedTime || 0));
  else {
    if (timeline()) dateItems(list, sf);
    list.sort(comparator());
  }
  state.view = list;
  // 选中项不在当前视图里了就去掉
  if (state.selection.size) {
    const inView = new Set(list.map((i) => i.id));
    let changed = false;
    for (const id of state.selection) if (!inView.has(id)) {
      state.selection.delete(id);
      changed = true;
    }
    if (changed) bus.emit('selection');
  }
  bus.emit('view', { force });
  bus.emit('counts');
}

// ---------- 操作 ----------
export function setSection(s) {
  if (state.section === s) {
    if (s === 'random') reshuffle();
    return;
  }
  state.section = s;
  state.selection.clear();
  state.anchor = null;
  if (s === 'random') state.randomOrder.clear();
  recompute(true);
  bus.emit('section');
  bus.emit('selection');
}

export function reshuffle() {
  state.randomOrder.clear();
  recompute(true);
}

export function setSearch(q) {
  state.search = q.trim();
  recompute(true);
}

export function setFilter(patch) {
  Object.assign(state.filters, patch);
  recompute(true);
  bus.emit('filters');
}

export function clearFilters() {
  state.filters = { color: null, kinds: new Set(), tags: new Set(), rating: 0 };
  recompute(true);
  bus.emit('filters');
}

export const hasFilters = () => {
  const f = state.filters;
  return !!(f.color || f.kinds.size || f.tags.size || f.rating);
};

export function setSort(sort, order) {
  if (sort) {
    state.sort = sort;
    localStorage.removeItem('magpie-sort-before'); // 自己选的排序，关日历时不再换掉
  }
  if (order) state.order = order;
  if (state.sort !== 'taken') state.calendar = false; // 日历要靠时间线
  recompute(true);
  bus.emit('calendar');
  saveView();
}

// 日历占着最右边信息面板的位置。打开时换成按拍摄日期排，关掉时换回原来的排序；
// keepSort：只是把位置让给信息面板，时间线留着，人也停在原来那天
export function toggleCalendar(on = !state.calendar, { keepSort } = {}) {
  if (on === state.calendar) return;
  state.calendar = on;
  const before = localStorage.getItem('magpie-sort-before');
  let sorted = true;
  if (on && state.sort !== 'taken') {
    localStorage.setItem('magpie-sort-before', JSON.stringify([state.sort, state.order]));
    Object.assign(state, { sort: 'taken', order: 'desc' });
  } else if (!on && !keepSort && before) {
    [state.sort, state.order] = JSON.parse(before);
    localStorage.removeItem('magpie-sort-before');
  } else sorted = false;
  if (sorted) recompute(true);
  bus.emit('calendar');
  saveView();
}

export const calendarOpen = () => state.calendar && timeline();

export function setGroup(group) {
  state.group = group;
  bus.emit('group');
  bus.emit('calendar');
  saveView();
}

export function setLayout(patch) {
  Object.assign(state, patch);
  bus.emit('layout');
  saveView();
}

function saveView() {
  window.mag.settings.set({ view: { layout: state.layout, size: state.size, sort: state.sort, order: state.order, showName: state.showName, calendar: state.calendar, group: state.group } });
}

export function select(ids, { add = false, anchor } = {}) {
  if (!add) state.selection.clear();
  for (const id of ids) state.selection.add(id);
  if (anchor !== undefined) state.anchor = anchor;
  else if (ids.length) state.anchor = ids[ids.length - 1];
  bus.emit('selection');
}

export function toggleSelect(id) {
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  state.anchor = id;
  bus.emit('selection');
}

export function selectRange(id) {
  const ids = state.view.map((i) => i.id);
  const a = ids.indexOf(state.anchor ?? id);
  const b = ids.indexOf(id);
  if (a < 0 || b < 0) return select([id]);
  const [s, e] = a < b ? [a, b] : [b, a];
  state.selection.clear();
  for (let i = s; i <= e; i++) state.selection.add(ids[i]);
  bus.emit('selection');
}

export function clearSelection() {
  if (!state.selection.size) return;
  state.selection.clear();
  bus.emit('selection');
}

export const selectedItems = () => [...state.selection].map((id) => state.items.get(id)).filter(Boolean);

export function toggleExpanded(id, open) {
  if (open ?? !state.expanded.has(id)) state.expanded.add(id);
  else state.expanded.delete(id);
  localStorage.setItem('magpie-expanded', JSON.stringify([...state.expanded]));
  bus.emit('meta');
}

// 文件夹自己 + 所有子孙文件夹的 ID
export function folderSubtree(id) {
  const ids = new Set();
  const walk = (f) => {
    if (!f || ids.has(f.id)) return;
    ids.add(f.id);
    for (const c of f.children || []) walk(c);
  };
  walk(state.folderMap.get(id)?.folder);
  return ids;
}

export function folderPath(id) {
  const names = [];
  let cur = state.folderMap.get(id);
  while (cur) {
    names.unshift(cur.folder.name);
    cur = cur.parent ? state.folderMap.get(cur.parent) : null;
  }
  return names.join(' / ');
}

export function sectionTitle() {
  const s = state.section;
  if (s.startsWith('folder:')) return state.folderMap.get(s.slice(7))?.folder.name || '文件夹';
  if (s.startsWith('tag:')) return `# ${s.slice(4)}`;
  return SECTION_TITLES[s] || '全部';
}

export function allTags() {
  return [...state.counts.tags.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
}
