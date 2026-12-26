// 顶栏（标题、搜索、筛选、排序、布局、缩略图大小、导入）和筛选条
import { h, esc, bus, fmtNum, hex, parseHex, KIND_LABEL, keyLabel } from './util.js';
import { icon, kindIcon } from './icons.js';
import { state, setSearch, setFilter, clearFilters, hasFilters, setSort, setLayout, SORTS, sectionTitle, allTags, reshuffle, setGroup, canTimeline, calendarOpen } from './store.js';
import { menu, popover } from './ui.js';

let bar, filterbar, searchInput;
let filterOpen = false;
let actions = {};

const COLORS = ['#e53935', '#fb8c00', '#fdd835', '#7cb342', '#43a047', '#00acc1', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60', '#6d4c41', '#fafafa', '#9e9e9e', '#424242', '#000000', '#f8bbd0', '#ffe0b2', '#c5e1a5'];

export function initToolbar(container, contentEl, acts) {
  actions = acts;
  bar = h(`<header class="toolbar drag">
    <div class="tb-title"><h1></h1><span></span></div>
    <button class="tb-btn no-drag hidden" data-a="shuffle" title="换一批">${icon('refresh')}</button>
    <div class="tb-spacer"></div>
    <div class="search no-drag">${icon('search')}<input placeholder="搜索名称、标签、注释" spellcheck="false"><button class="icon-btn clear hidden" title="清除">${icon('x')}</button></div>
    <button class="tb-btn no-drag" data-a="filter" title="筛选">${icon('filter')}</button>
    <button class="tb-btn no-drag" data-a="sort" title="排序">${icon('sort')}</button>
    <button class="tb-btn no-drag" data-a="calendar" title="日历：按拍摄日期浏览">${icon('calendar')}</button>
    <div class="seg no-drag" data-a="layout">
      <button data-l="masonry" title="瀑布流">${icon('masonry')}</button>
      <button data-l="justified" title="自适应">${icon('justified')}</button>
      <button data-l="grid" title="网格">${icon('grid')}</button>
    </div>
    <input type="range" class="size-slider no-drag" min="100" max="480" step="10" title="${keyLabel('缩略图大小（Ctrl + 滚轮）')}">
    <button class="tb-btn no-drag" data-a="ai" title="AI 助手（A）">${icon('sparkles')}</button>
    <button class="tb-btn no-drag" data-a="inspector" title="${keyLabel('显示 / 隐藏信息面板（Ctrl + I）')}">${icon('panelRight')}</button>
    <button class="btn btn-primary btn-sm no-drag" data-a="import" title="导入" aria-label="导入">${icon('plus')}导入</button>
  </header>`);
  container.appendChild(bar);
  filterbar = h('<div class="filterbar hidden"></div>');
  contentEl.prepend(filterbar);

  searchInput = bar.querySelector('.search input');
  const clearBtn = bar.querySelector('.search .clear');
  let t;
  searchInput.addEventListener('input', () => {
    clearBtn.classList.toggle('hidden', !searchInput.value);
    clearTimeout(t);
    t = setTimeout(() => setSearch(searchInput.value), 150);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (searchInput.value) {
        searchInput.value = '';
        setSearch('');
        clearBtn.classList.add('hidden');
      } else searchInput.blur();
      e.stopPropagation();
    }
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      document.querySelector('.grid-wrap')?.focus();
    }
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    setSearch('');
    clearBtn.classList.add('hidden');
  });
  bus.on('search:clear', () => {
    searchInput.value = '';
    clearBtn.classList.add('hidden');
    state.search = '';
  });

  bar.querySelector('[data-a=filter]').addEventListener('click', () => {
    filterOpen = !filterOpen;
    renderFilters();
  });
  bar.querySelector('[data-a=sort]').addEventListener('click', (e) => sortMenu(e.currentTarget));
  bar.querySelector('[data-a=calendar]').addEventListener('click', () => actions.toggleCalendar());
  bus.on('calendar', renderControls);
  bar.querySelector('[data-a=shuffle]').addEventListener('click', reshuffle);
  bar.querySelectorAll('[data-a=layout] button').forEach((b) => b.addEventListener('click', () => setLayout({ layout: b.dataset.l })));
  const slider = bar.querySelector('.size-slider');
  slider.addEventListener('input', () => setLayout({ size: +slider.value }));
  bus.on('size:step', (d) => {
    setLayout({ size: Math.max(100, Math.min(480, state.size + d * 20)) });
  });
  bar.querySelector('[data-a=inspector]').addEventListener('click', () => actions.toggleInspector());
  bar.querySelector('[data-a=ai]').addEventListener('click', () => actions.toggleAI());
  bus.on('ai:toggle', renderControls);
  bar.querySelector('[data-a=import]').addEventListener('click', (e) => actions.importMenu(e.currentTarget));

  bus.on('view', renderTitle);
  bus.on('section', () => {
    renderTitle();
    renderFilters();
    renderControls(); // 有的分区没有日历，右边露出的是信息面板
  });
  bus.on('layout', renderControls);
  bus.on('filters', renderFilters);
  bus.on('counts', () => filterOpen && renderFilters());
  renderTitle();
  renderControls();
}

export const focusSearch = () => {
  searchInput.focus();
  searchInput.select();
};

function renderTitle() {
  bar.querySelector('.tb-title h1').textContent = sectionTitle();
  const n = state.view.length;
  bar.querySelector('.tb-title span').textContent = state.section === 'tags' ? `${fmtNum(state.counts.tags.size)} 个标签` : `${fmtNum(n)} 个素材`;
  bar.querySelector('[data-a=shuffle]').classList.toggle('hidden', state.section !== 'random');
  const tagsPage = state.section === 'tags';
  for (const sel of ['[data-a=filter]', '[data-a=sort]', '[data-a=layout]', '.size-slider']) bar.querySelector(sel).classList.toggle('hidden', tagsPage);
  bar.querySelector('[data-a=calendar]').classList.toggle('hidden', !canTimeline());
}

function renderControls() {
  bar.querySelectorAll('[data-a=layout] button').forEach((b) => b.classList.toggle('active', b.dataset.l === state.layout));
  bar.querySelector('.size-slider').value = state.size;
  const appEl = document.getElementById('app');
  const ai = appEl.classList.contains('ai-open');
  bar.querySelector('[data-a=calendar]').classList.toggle('on', calendarOpen() && !ai);
  bar.querySelector('[data-a=inspector]').classList.toggle('on', !appEl.classList.contains('no-insp') && !calendarOpen() && !ai);
  bar.querySelector('[data-a=ai]').classList.toggle('on', ai);
}

export const syncInspectorButton = renderControls;

function sortMenu(anchor) {
  menu(
    [
      { header: '排序方式' },
      ...SORTS.map((s) => ({ label: s.label, checked: state.sort === s.key, action: () => setSort(s.key) })),
      '-',
      { label: '升序', checked: state.order === 'asc', action: () => setSort(null, 'asc') },
      { label: '降序', checked: state.order === 'desc', action: () => setSort(null, 'desc') },
      ...(state.sort === 'taken' ? ['-', ...[['day', '按天分组'], ['month', '按月分组'], ['none', '不分组']].map(([k, label]) => ({ label, checked: state.group === k, action: () => setGroup(k) }))] : []),
      '-',
      { label: '显示文件名', checked: state.showName, action: () => setLayout({ showName: !state.showName }) },
    ],
    { anchor }
  );
}

// ---------- 筛选条 ----------
function renderFilters() {
  const active = hasFilters();
  bar.querySelector('[data-a=filter]').classList.toggle('on', filterOpen || active);
  bar.querySelector('[data-a=filter]').innerHTML = icon('filter') + (active && !filterOpen ? '<i class="dot"></i>' : '');
  const show = (filterOpen || active) && state.section !== 'tags';
  filterbar.classList.toggle('hidden', !show);
  if (!show) return;
  const f = state.filters;
  const chip = (key, label, on, extra = '') => `<button class="fchip ${on ? 'active' : ''}" data-f="${key}">${extra}${esc(label)}${on ? `<span class="x" data-x="${key}">${icon('x')}</span>` : icon('chevronDown')}</button>`;
  const kinds = [...f.kinds].map((k) => KIND_LABEL[k]).join('、');
  const tags = [...f.tags].join('、');
  filterbar.innerHTML = [
    chip('color', f.color ? hex(f.color) : '颜色', !!f.color, f.color ? `<span class="sw" style="background:${hex(f.color)}"></span>` : icon('palette')),
    chip('kind', kinds || '类型', f.kinds.size > 0, icon('image')),
    chip('tags', tags ? (tags.length > 16 ? tags.slice(0, 16) + '…' : tags) : '标签', f.tags.size > 0, icon('hash')),
    chip('rating', f.rating ? `${f.rating} 星及以上` : '评分', !!f.rating, icon('star')),
    active ? '<button class="btn btn-sm btn-ghost" data-f="clear">清除筛选</button>' : '',
  ].join('');
  filterbar.querySelectorAll('[data-x]').forEach((x) =>
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      const k = x.dataset.x;
      if (k === 'color') setFilter({ color: null });
      if (k === 'kind') setFilter({ kinds: new Set() });
      if (k === 'tags') setFilter({ tags: new Set() });
      if (k === 'rating') setFilter({ rating: 0 });
    })
  );
  filterbar.querySelectorAll('[data-f]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.f;
      if (k === 'clear') return clearFilters();
      if (k === 'color') colorPop(b);
      if (k === 'kind') kindPop(b);
      if (k === 'tags') tagPop(b);
      if (k === 'rating') ratingPop(b);
    })
  );
}

function colorPop(anchor) {
  const cur = state.filters.color ? hex(state.filters.color) : '';
  const el = h(`<div class="pop-pad"><div class="pop-title">按主色筛选</div><div class="color-grid">${COLORS.map((c) => `<button style="background:${c}" data-c="${c}" class="${c === cur ? 'on' : ''}" title="${c}"></button>`).join('')}</div>
    <div class="pop-row"><input type="color" value="${cur || '#1e88e5'}"><span class="muted">自定义颜色</span></div></div>`);
  const p = popover(el, { anchor });
  if (!p) return;
  el.querySelectorAll('[data-c]').forEach((b) =>
    b.addEventListener('click', () => {
      setFilter({ color: parseHex(b.dataset.c) });
      p.close();
    })
  );
  el.querySelector('input[type=color]').addEventListener('change', (e) => {
    setFilter({ color: parseHex(e.target.value) });
    p.close();
  });
}

function checkList(anchor, rows, onToggle, opts = {}) {
  const el = h(`<div class="pop-pad" style="width:240px">${opts.search ? '<input class="input pop-search" placeholder="搜索标签">' : ''}<div class="pop-list"></div></div>`);
  const listEl = el.querySelector('.pop-list');
  const draw = (q = '') => {
    const shown = rows().filter((r) => !q || r.label.toLowerCase().includes(q.toLowerCase()));
    listEl.innerHTML = shown.length ? shown.map((r) => `<div class="check-row ${r.on ? 'on' : ''}" data-k="${esc(r.key)}"><span class="box">${r.on ? icon('check') : ''}</span>${r.icon ? icon(r.icon) : ''}<span class="label">${esc(r.label)}</span><span class="n">${r.n ?? ''}</span></div>`).join('') : '<div class="side-empty">没有可选的标签</div>';
    listEl.querySelectorAll('.check-row').forEach((row) =>
      row.addEventListener('click', () => {
        onToggle(row.dataset.k);
        draw(el.querySelector('.pop-search')?.value || '');
      })
    );
  };
  draw();
  const p = popover(el, { anchor });
  const s = el.querySelector('.pop-search');
  if (s) {
    s.addEventListener('input', () => draw(s.value));
    s.addEventListener('keydown', (e) => e.stopPropagation());
    setTimeout(() => s.focus());
  }
  return p;
}

function kindPop(anchor) {
  const counts = {};
  for (const it of state.items.values()) if (!it.isDeleted) {
    const k = kindOfExt(it.ext);
    counts[k] = (counts[k] || 0) + 1;
  }
  checkList(
    anchor,
    () => Object.keys(KIND_LABEL).filter((k) => counts[k]).map((k) => ({ key: k, label: KIND_LABEL[k], on: state.filters.kinds.has(k), n: counts[k], icon: kindIcon[k] })),
    (k) => {
      const s = new Set(state.filters.kinds);
      s.has(k) ? s.delete(k) : s.add(k);
      setFilter({ kinds: s });
    }
  );
}

import { kindOf as kindOfExt } from './util.js';

function tagPop(anchor) {
  checkList(
    anchor,
    () => allTags().map(([t, n]) => ({ key: t, label: t, n, on: state.filters.tags.has(t) })),
    (t) => {
      const s = new Set(state.filters.tags);
      s.has(t) ? s.delete(t) : s.add(t);
      setFilter({ tags: s });
    },
    { search: true }
  );
}

function ratingPop(anchor) {
  menu(
    [
      { label: '不限', checked: !state.filters.rating, action: () => setFilter({ rating: 0 }) },
      ...[5, 4, 3, 2, 1].map((n) => ({ label: `${'★'.repeat(n)}${n < 5 ? ' 及以上' : ''}`, checked: state.filters.rating === n, action: () => setFilter({ rating: n }) })),
    ],
    { anchor }
  );
}
