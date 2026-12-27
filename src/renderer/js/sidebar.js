// 左侧栏：素材库切换、分区、文件夹树（可拖动排序 / 嵌套）、常用标签、导入进度与更新状态
import { h, esc, bus, fmtNum } from './util.js';
import { icon } from './icons.js';
import { state, setSection, toggleExpanded, allTags } from './store.js';
import { contextMenu, menu, toast, confirmBox, promptBox } from './ui.js';
import { droppedLibraryIds } from './dnd.js';

let root, listEl, foldersEl, tagsEl, footEl;
let editingId = null;

const SECTIONS = [
  { id: 'all', label: '全部', icon: 'images', count: () => state.counts.all },
  { id: 'uncategorized', label: '未分类', icon: 'inbox', count: () => state.counts.uncategorized },
  { id: 'untagged', label: '未标签', icon: 'tag', count: () => state.counts.untagged },
  { id: 'random', label: '随机', icon: 'shuffle' },
  { id: 'tags', label: '标签管理', icon: 'tags', count: () => state.counts.tags.size },
  { id: 'trash', label: '回收站', icon: 'trash', count: () => state.counts.trash },
];

export function initSidebar(container, actions) {
  root = h(`<aside class="sidebar">
    <div class="side-top drag"><button class="lib-switch no-drag" title="切换素材库"><span class="logo-mark">${icon('logo')}</span><span class="lib-name"><b></b><span>素材库</span></span>${icon('chevronDown')}</button></div>
    <div class="side-scroll">
      <div class="side-sections"></div>
      <div class="side-group">
        <div class="side-head">我的设备</div>
        <div class="nav-item phone-nav" role="button" tabindex="0">
          <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18h4"/></svg>
          <span class="label">手机互联</span><span class="count"></span>
        </div>
        <div class="nav-item usb-nav hidden" role="button" tabindex="0">
          <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="2" width="16" height="20" rx="2.5"/><path d="M10 18.5h4"/></svg>
          <span class="label">iPhone / iPad</span><span class="count"></span>
        </div>
      </div>
      <div class="side-group">
        <div class="side-head"><span>文件夹</span><button class="icon-btn" data-a="newFolder" title="新建文件夹">${icon('plus')}</button></div>
        <div class="side-folders"></div>
      </div>
      <div class="side-group side-tags-group">
        <div class="side-head"><span>常用标签</span></div>
        <div class="side-tags"></div>
      </div>
    </div>
    <div class="side-foot"></div>
    <div class="side-resizer"></div>
  </aside>`);
  container.appendChild(root);
  listEl = root.querySelector('.side-sections');
  foldersEl = root.querySelector('.side-folders');
  tagsEl = root.querySelector('.side-tags');
  footEl = root.querySelector('.side-foot');

  root.querySelector('.lib-switch').addEventListener('click', (e) => actions.libraryMenu(e.currentTarget));
  root.querySelector('[data-a=newFolder]').addEventListener('click', () => newFolder(null));
  foldersEl.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.nav-item')) return;
    contextMenu(e, [{ label: '新建文件夹', icon: 'folderPlus', action: () => newFolder(null) }]);
  });
  setupResizer(root.querySelector('.side-resizer'));
  setupFolderDnD();
  setupSectionDrop();

  bus.on('counts', renderAll);
  bus.on('meta', renderAll);
  bus.on('section', renderAll);
  renderAll();
}

function setupResizer(handle) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const app = document.getElementById('app');
    const move = (ev) => {
      const w = Math.max(190, Math.min(380, ev.clientX));
      app.style.setProperty('--side-w', `${w}px`);
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      const w = parseInt(getComputedStyle(app).getPropertyValue('--side-w'), 10);
      window.mag.settings.set({ view: { sidebarWidth: w } });
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}

function renderAll() {
  if (!state.meta) return;
  root.querySelector('.lib-name b').textContent = state.meta.name;
  root.querySelector('.lib-name span').textContent = `${fmtNum(state.counts.all)} 个素材`;
  renderSections();
  renderFolders();
  renderTags();
}

function navItem({ id, label, iconName, count, extra = '', depth = 0, twisty = null, attrs = '' }) {
  const active = state.section === id;
  return `<div class="nav-item ${active ? 'active' : ''}" data-sec="${esc(id)}" ${attrs} style="${depth ? `padding-left:${10 + depth * 16}px` : ''}">
    ${twisty !== null ? `<span class="twisty ${twisty === 'open' ? 'open' : ''} ${twisty === 'none' ? 'empty' : ''}">${icon('chevronRight')}</span>` : ''}
    ${extra || icon(iconName)}
    <span class="label">${esc(label)}</span>
    ${count != null && count !== '' ? `<span class="count">${fmtNum(count)}</span>` : ''}
  </div>`;
}

function renderSections() {
  listEl.innerHTML = SECTIONS.map((s) => navItem({ id: s.id, label: s.label, iconName: s.icon, count: s.count ? s.count() : null })).join('');
  listEl.querySelectorAll('.nav-item').forEach((el) => el.addEventListener('click', () => setSection(el.dataset.sec)));
  listEl.querySelector('[data-sec=trash]').addEventListener('contextmenu', (e) =>
    contextMenu(e, [{ label: '清空回收站', icon: 'trash', danger: true, disabled: !state.counts.trash, action: () => bus.emit('trash:empty') }])
  );
}

function renderFolders() {
  const rows = [];
  const walk = (list, depth) => {
    for (const f of list || []) {
      const hasKids = f.children && f.children.length;
      const open = state.expanded.has(f.id);
      if (editingId === f.id) {
        rows.push(`<div class="nav-item" data-fid="${f.id}" style="padding-left:${10 + depth * 16}px"><span class="twisty empty">${icon('chevronRight')}</span>${icon('folder')}<input class="nav-input" value="${esc(f.name)}"></div>`);
      } else {
        const color = f.iconColor && /^#[0-9a-f]{6}$/i.test(f.iconColor) ? `<svg class="ico" viewBox="0 0 24 24" width="18" height="18" fill="${f.iconColor}" stroke="${f.iconColor}" stroke-width="1.75" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>` : '';
        rows.push(navItem({ id: `folder:${f.id}`, label: f.name, iconName: 'folder', extra: color, count: state.counts.folders.get(f.id) || '', depth, twisty: hasKids ? (open ? 'open' : 'closed') : 'none', attrs: `data-fid="${f.id}" draggable="true"` }));
      }
      if (hasKids && open) walk(f.children, depth + 1);
    }
  };
  walk(state.meta.folders, 0);
  foldersEl.innerHTML = rows.length ? rows.join('') : `<div class="side-empty">还没有文件夹。点右上角的 + 新建，再把素材拖进来。</div>`;
  foldersEl.querySelectorAll('.nav-item[data-fid]').forEach((el) => {
    const id = el.dataset.fid;
    const input = el.querySelector('.nav-input');
    if (input) {
      setTimeout(() => {
        input.focus();
        input.select();
      });
      let done = false;
      const commit = async (save) => {
        if (done) return;
        done = true;
        editingId = null;
        const v = input.value.trim();
        if (save && v) await window.mag.folders.update(id, { name: v });
        renderFolders();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit(true);
        if (e.key === 'Escape') {
          e.stopPropagation();
          commit(false);
        }
      });
      input.addEventListener('blur', () => commit(true));
      return;
    }
    el.addEventListener('click', (e) => {
      if (e.target.closest('.twisty')) return toggleExpanded(id);
      setSection(`folder:${id}`);
    });
    el.addEventListener('dblclick', (e) => {
      if (!e.target.closest('.twisty')) startRename(id);
    });
    el.addEventListener('contextmenu', (e) => contextMenu(e, folderMenu(id)));
  });
}

export function folderMenu(id) {
  const f = state.folderMap.get(id)?.folder;
  if (!f) return [];
  const COLORS = [['', '默认'], ['#d70015', '红色'], ['#c93400', '橙色'], ['#b25000', '黄色'], ['#248a3d', '绿色'], ['#0071e3', '蓝色'], ['#8944ab', '紫色'], ['#6e6e73', '灰色']];
  return [
    { label: '新建子文件夹', icon: 'folderPlus', action: () => newFolder(id) },
    { label: '导入文件到这里…', icon: 'upload', action: () => bus.emit('import:dialog', { folderId: id }) },
    '-',
    { label: '重命名', icon: 'pencil', shortcut: 'F2', action: () => startRename(id) },
    { label: '图标颜色', icon: 'palette', children: COLORS.map(([c, n]) => ({ label: n, swatch: c || 'var(--text-3)', checked: (f.iconColor || '') === c, action: () => window.mag.folders.update(id, { iconColor: c }) })) },
    { label: '添加描述…', icon: 'pencil', action: async () => {
      const v = await promptBox({ title: '文件夹描述', value: f.description || '', placeholder: '这个文件夹放什么素材' });
      if (v != null) window.mag.folders.update(id, { description: v });
    } },
    '-',
    { label: '删除文件夹', icon: 'trash', danger: true, action: () => deleteFolder(id) },
  ];
}

export async function newFolder(parentId) {
  const id = await window.mag.folders.create('新建文件夹', parentId);
  if (parentId) toggleExpanded(parentId, true);
  editingId = id;
  renderFolders();
}

function startRename(id) {
  editingId = id;
  renderFolders();
}

async function deleteFolder(id) {
  const f = state.folderMap.get(id)?.folder;
  if (!f) return;
  const ok = await confirmBox({ title: `删除文件夹“${f.name}”？`, message: '只删除文件夹（包括子文件夹），里面的素材不会被删除，仍然可以在“全部”里找到。', okText: '删除', danger: true });
  if (!ok) return;
  await window.mag.folders.remove(id);
  toast('文件夹已删除', 'success');
}

function renderTags() {
  const starred = state.meta.starredTags || [];
  const top = starred.length ? starred.map((t) => [t, state.counts.tags.get(t) || 0]) : allTags().slice(0, 8);
  root.querySelector('.side-tags-group .side-head span').textContent = starred.length ? '星标标签' : '常用标签';
  root.querySelector('.side-tags-group').classList.toggle('hidden', !top.length);
  tagsEl.innerHTML = top.map(([t, n]) => navItem({ id: `tag:${t}`, label: t, iconName: 'hash', count: n })).join('');
  tagsEl.querySelectorAll('.nav-item').forEach((el) => {
    el.addEventListener('click', () => setSection(el.dataset.sec));
    el.addEventListener('contextmenu', (e) => bus.emit('tag:menu', { e, tag: el.dataset.sec.slice(4) }));
  });
}

// ---------- 拖放 ----------
// 文件夹之间：HTML5 拖放；素材 → 文件夹：系统文件拖放（素材是从网格用 startDrag 拖出来的）
function setupFolderDnD() {
  let dragFolder = null;
  const clear = () => foldersEl.querySelectorAll('.drop-inside,.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-inside', 'drop-before', 'drop-after'));
  const zone = (el, e) => {
    const r = el.getBoundingClientRect();
    const y = e.clientY - r.top;
    if (!dragFolder) return 'inside';
    if (y < r.height * 0.28) return 'before';
    if (y > r.height * 0.72) return 'after';
    return 'inside';
  };
  foldersEl.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.nav-item[data-fid]');
    if (!el) return;
    dragFolder = el.dataset.fid;
    e.dataTransfer.setData('application/x-magpie-folder', dragFolder);
    e.dataTransfer.effectAllowed = 'move';
    el.classList.add('dragging');
  });
  foldersEl.addEventListener('dragend', () => {
    dragFolder = null;
    clear();
    foldersEl.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging'));
  });
  foldersEl.addEventListener('dragover', (e) => {
    const el = e.target.closest('.nav-item[data-fid]');
    if (!el || el.dataset.fid === dragFolder) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = dragFolder ? 'move' : 'copy';
    clear();
    el.classList.add(`drop-${zone(el, e)}`);
  });
  foldersEl.addEventListener('dragleave', (e) => {
    if (!foldersEl.contains(e.relatedTarget)) clear();
  });
  foldersEl.addEventListener('drop', async (e) => {
    const el = e.target.closest('.nav-item[data-fid]');
    clear();
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const target = el.dataset.fid;
    if (dragFolder) {
      const pos = zone(el, e);
      await window.mag.folders.move(dragFolder, target, pos);
      if (pos === 'inside') toggleExpanded(target, true);
      dragFolder = null;
      return;
    }
    await dropItemsOnFolder(e.dataTransfer, target);
  });
}

async function dropItemsOnFolder(dt, folderId) {
  if (dt.types.includes('application/x-magpie-phone') || window.__magpiePhoneDrag) return bus.emit('phone:drop', folderId);
  const ids = droppedLibraryIds(dt);
  const name = state.folderMap.get(folderId)?.folder.name;
  if (ids.length) {
    await window.mag.items.update(ids, { addFolders: [folderId] });
    toast(`已把 ${ids.length} 个素材加入“${name}”`, 'success');
    return;
  }
  bus.emit('drop:import', { dt, folderId });
}

// 素材拖到“回收站”=删除，拖到“未分类”=移出所有文件夹
function setupSectionDrop() {
  listEl.addEventListener('dragover', (e) => {
    const el = e.target.closest('[data-sec=trash],[data-sec=uncategorized]');
    if (!el || !window.__magpieDrag) return;
    e.preventDefault();
    e.stopPropagation();
    listEl.querySelectorAll('.drop-inside').forEach((x) => x !== el && x.classList.remove('drop-inside'));
    el.classList.add('drop-inside');
  });
  listEl.addEventListener('dragleave', (e) => {
    if (!listEl.contains(e.relatedTarget)) listEl.querySelectorAll('.drop-inside').forEach((x) => x.classList.remove('drop-inside'));
  });
  listEl.addEventListener('drop', async (e) => {
    const el = e.target.closest('[data-sec=trash],[data-sec=uncategorized]');
    listEl.querySelectorAll('.drop-inside').forEach((x) => x.classList.remove('drop-inside'));
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = droppedLibraryIds(e.dataTransfer);
    if (!ids.length) return;
    if (el.dataset.sec === 'trash') bus.emit('items:trash', ids);
    else {
      await window.mag.items.update(ids, { folders: [] });
      toast(`已把 ${ids.length} 个素材移出文件夹`, 'success');
    }
  });
}

export const footer = () => footEl;
