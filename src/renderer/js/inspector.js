// 右侧检查器：单个素材的预览、色板、名称、注释、网址、标签、文件夹、评分、信息；多选时批量编辑
import { h, esc, bus, fmtSize, fmtDate, fmtDuration, fmtNum, hex, kindOf, needsDecode, isMac, keyLabel } from './util.js';
import { icon, kindIcon } from './icons.js';
import { state, selectedItems, setFilter, folderPath, allTags, taken } from './store.js';
import { popover, toast } from './ui.js';
import { liveBadge, playLiveIn, stopLiveIn } from './peek.js';

let root;
let actions = {};
let renderedKey = '';

export function initInspector(container, acts) {
  actions = acts;
  root = h('<aside class="inspector"></div>');
  container.appendChild(root);
  bus.on('selection', () => render());
  bus.on('items:raw', ({ upsert, remove }) => {
    if ([...upsert.map((i) => i.id), ...remove].some((id) => state.selection.has(id))) render(true);
  });
  bus.on('counts', () => !state.selection.size && render(true));
  bus.on('meta', () => render(true));
  render();
}

function render(soft) {
  if (!root) return;
  const sel = selectedItems();
  const key = sel.map((i) => i.id).join(',');
  // 正在输入名称 / 注释 / 网址时，数据回流不要打断输入，只刷新评分、标签、文件夹
  const ae = document.activeElement;
  const typing = soft && key === renderedKey && root.contains(ae) && /INPUT|TEXTAREA/.test(ae.tagName);
  if (typing && !ae.closest('.tag-box')) return refreshPassive(sel);
  const refocusTag = typing && ae.closest('.tag-box');
  renderedKey = key;
  root.innerHTML = '';
  const body = h('<div class="insp-body"></div>');
  root.appendChild(body);
  if (!sel.length) renderOverview(body);
  else if (sel.length === 1) renderSingle(body, sel[0]);
  else renderMulti(body, sel);
  if (refocusTag) root.querySelector('.tag-box input')?.focus();
}

// 输入框之外的部分（评分、标签、文件夹）在输入期间也要跟着变
function refreshPassive(sel) {
  if (!sel.length) return;
  const stars = new Set(sel.map((i) => i.star || 0));
  const star = stars.size === 1 ? [...stars][0] : 0;
  root.querySelector('.rating')?.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i < star));
  const tb = root.querySelector('.tag-box');
  if (tb) tagEditor(tb, sel);
  const fc = root.querySelector('.folder-chips');
  if (fc) folderChips(fc, sel);
}

function previewHtml(it) {
  const k = kindOf(it.ext);
  const src = it.thumbUrl || (k === 'image' && !needsDecode(it) ? it.fileUrl : null);
  if (src) return `<img src="${esc(src)}" alt="">${it.liveUrl ? liveBadge() : ''}`;
  return `<div class="ext-tile">${icon(kindIcon[k])}<b>${esc((it.ext || '?').toUpperCase())}</b></div>`;
}

function renderSingle(body, it) {
  const trash = it.isDeleted;
  body.innerHTML = `
    <div class="insp-preview" title="双击或按空格预览">${previewHtml(it)}</div>
    ${it.palettes && it.palettes.length ? `<div class="palette">${it.palettes.map((p) => `<button style="background:${hex(p.color)};flex-grow:${Math.max(p.ratio, 4)}" title="${hex(p.color)} · ${p.ratio}%（点击按这个颜色筛选）" data-c="${p.color.join(',')}"></button>`).join('')}</div>` : ''}
    <div>
      <input class="f-name" value="${esc(it.name)}" spellcheck="false" ${trash ? 'disabled' : ''}>
      <div class="f-sub">${esc((it.ext || '').toUpperCase())} · ${fmtSize(it.size)}${it.width ? ` · ${it.width} × ${it.height}` : ''}</div>
    </div>
    ${trash ? '' : `<button class="btn btn-sm ai-entry" data-a="ai" title="AI 助手（A）">${icon('sparkles')}AI 分析这张图</button>`}
    <div class="insp-sec"><div class="insp-label">评分</div><div class="rating">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" class="${n <= (it.star || 0) ? 'on' : ''}" title="${n} 星（键盘 ${n}）">${icon('star')}</button>`).join('')}</div></div>
    <div class="insp-sec"><div class="insp-label">标签</div><div class="tag-box"></div></div>
    <div class="insp-sec"><div class="insp-label">文件夹</div><div class="folder-chips"></div></div>
    <div class="insp-sec"><div class="insp-label">注释</div><textarea class="f-area" placeholder="写点备注，搜索时也能搜到">${esc(it.annotation || '')}</textarea></div>
    <div class="insp-sec"><div class="insp-label">来源网址</div><div class="url-row"><input class="f-url" placeholder="https://" value="${esc(it.url || '')}" spellcheck="false"><button class="icon-btn" title="在浏览器中打开">${icon('external')}</button></div></div>
    <div class="insp-sec"><div class="insp-label">信息</div><div class="info-rows">
      ${it.width ? row('尺寸', `${it.width} × ${it.height}`) : ''}
      ${it.duration ? row('时长', fmtDuration(it.duration)) : ''}
      ${row('文件大小', fmtSize(it.size))}
      ${row('格式', (it.ext || '—').toUpperCase())}
      ${it.liveUrl ? row('实况照片', `含 ${esc(it.liveExt.toUpperCase())} 动态视频`) : ''}
      ${taken(it).t ? row('拍摄日期', fmtDate(taken(it).t) + (taken(it).from === 'name' ? '（文件名）' : '')) : ''}
      ${row('添加日期', fmtDate(it.btime))}
      ${row('修改日期', fmtDate(it.mtime))}
      ${trash ? row('删除日期', fmtDate(it.deletedTime)) : ''}
    </div></div>
    <div class="insp-actions">
      ${trash ? `<button class="btn btn-sm" data-a="restore">${icon('restore')}恢复</button>` : `<button class="btn btn-sm" data-a="open">${icon('external')}默认程序打开</button>`}
      <button class="btn btn-sm" data-a="reveal">${icon('folderOpen')}在文件夹中显示</button>
    </div>`;

  body.querySelector('.insp-preview').addEventListener('dblclick', () => actions.preview(it.id));
  body.querySelector('.insp-preview').addEventListener('click', () => actions.preview(it.id));
  // 实况照片：鼠标移到预览上就播放动态部分
  if (it.liveUrl) {
    const pv = body.querySelector('.insp-preview');
    pv.addEventListener('mouseenter', () => playLiveIn(pv, it));
    pv.addEventListener('mouseleave', () => stopLiveIn(pv));
  }
  body.querySelectorAll('.palette button').forEach((b) => b.addEventListener('click', () => setFilter({ color: b.dataset.c.split(',').map(Number) })));

  const name = body.querySelector('.f-name');
  const commitName = async () => {
    const v = name.value.trim();
    if (!v || v === it.name) return (name.value = it.name);
    try {
      await window.mag.items.update([it.id], { name: v });
    } catch (e) {
      toast(String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error');
      name.value = it.name;
    }
  };
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') name.blur();
    if (e.key === 'Escape') {
      name.value = it.name;
      name.blur();
    }
    e.stopPropagation();
  });
  name.addEventListener('blur', commitName);

  body.querySelectorAll('.rating button').forEach((b) =>
    b.addEventListener('click', () => {
      const n = +b.dataset.n;
      window.mag.items.update([it.id], { star: n === it.star ? 0 : n });
    })
  );

  const area = body.querySelector('.f-area');
  area.addEventListener('keydown', (e) => e.stopPropagation());
  area.addEventListener('blur', () => area.value !== (it.annotation || '') && window.mag.items.update([it.id], { annotation: area.value }));
  const url = body.querySelector('.f-url');
  url.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') url.blur();
    e.stopPropagation();
  });
  url.addEventListener('blur', () => url.value.trim() !== (it.url || '') && window.mag.items.update([it.id], { url: url.value.trim() }));
  body.querySelector('.url-row .icon-btn').addEventListener('click', () => {
    const u = url.value.trim();
    if (/^https?:\/\//i.test(u)) window.mag.app.openExternal(u);
    else toast('请先填写以 http 开头的网址');
  });

  tagEditor(body.querySelector('.tag-box'), [it]);
  folderChips(body.querySelector('.folder-chips'), [it]);
  body.querySelector('[data-a=open]')?.addEventListener('click', () => window.mag.items.open(it.id));
  body.querySelector('[data-a=restore]')?.addEventListener('click', () => window.mag.items.restore([it.id]));
  body.querySelector('[data-a=reveal]').addEventListener('click', () => window.mag.items.reveal(it.id));
  body.querySelector('[data-a=ai]')?.addEventListener('click', () => actions.ai());
}

const row = (k, v) => `<div class="info-row"><span>${esc(k)}</span><span title="${esc(v)}">${esc(v)}</span></div>`;

function renderMulti(body, list) {
  const total = list.reduce((s, i) => s + (i.size || 0), 0);
  const stars = new Set(list.map((i) => i.star || 0));
  const star = stars.size === 1 ? [...stars][0] : 0;
  const shown = list.slice(0, 3);
  body.innerHTML = `
    <div class="insp-stack">${shown
      .map((it, i) => {
        const rot = [-8, 6, 0][i] ?? 0;
        const src = it.thumbUrl || (kindOf(it.ext) === 'image' && !needsDecode(it) ? it.fileUrl : null);
        const style = `transform:translate(-50%,-50%) rotate(${shown.length === 1 ? 0 : rot}deg) translate(${(i - 1) * 14}px,0)`;
        return src ? `<img src="${esc(src)}" style="${style}">` : `<div class="st-tile" style="${style}"><div class="ext-tile">${icon(kindIcon[kindOf(it.ext)])}<b>${esc(it.ext.toUpperCase())}</b></div></div>`;
      })
      .join('')}</div>
    <div><div class="f-name" style="pointer-events:none">已选择 ${fmtNum(list.length)} 个素材</div><div class="f-sub">共 ${fmtSize(total)}</div></div>
    <div class="insp-sec"><div class="insp-label">评分</div><div class="rating">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" class="${n <= star ? 'on' : ''}">${icon('star')}</button>`).join('')}</div></div>
    <div class="insp-sec"><div class="insp-label">标签<span class="muted" style="font-weight:400">虚线 = 部分素材有</span></div><div class="tag-box"></div></div>
    <div class="insp-sec"><div class="insp-label">文件夹</div><div class="folder-chips"></div></div>
    <div class="insp-actions">
      ${list[0].isDeleted ? `<button class="btn btn-sm" data-a="restore">${icon('restore')}全部恢复</button>` : `<button class="btn btn-sm" data-a="export">${icon('download')}导出到…</button>`}
      <button class="btn btn-sm btn-danger" data-a="delete">${icon('trash')}${list[0].isDeleted ? '彻底删除' : '删除'}</button>
    </div>`;
  const ids = list.map((i) => i.id);
  body.querySelectorAll('.rating button').forEach((b) => b.addEventListener('click', () => window.mag.items.update(ids, { star: +b.dataset.n === star ? 0 : +b.dataset.n })));
  tagEditor(body.querySelector('.tag-box'), list);
  folderChips(body.querySelector('.folder-chips'), list);
  body.querySelector('[data-a=export]')?.addEventListener('click', () => actions.exportItems(ids));
  body.querySelector('[data-a=restore]')?.addEventListener('click', () => window.mag.items.restore(ids));
  body.querySelector('[data-a=delete]').addEventListener('click', () => actions.deleteItems(ids));
}

function renderOverview(body) {
  const c = state.counts;
  body.innerHTML = `
    <div><div class="f-name" style="pointer-events:none">${esc(state.meta?.name || '素材库')}</div><div class="f-sub" title="${esc(state.meta?.root || '')}">${esc(state.meta?.root || '')}</div></div>
    <div class="stat-grid">
      <div class="stat"><div class="k">素材</div><div class="v">${fmtNum(c.all)}</div></div>
      <div class="stat"><div class="k">占用空间</div><div class="v">${fmtSize(c.size)}</div></div>
      <div class="stat"><div class="k">文件夹</div><div class="v">${fmtNum(state.folderMap.size)}</div></div>
      <div class="stat"><div class="k">标签</div><div class="v">${fmtNum(c.tags.size)}</div></div>
    </div>
    <div class="insp-sec"><div class="insp-label">小技巧</div><div class="tips">
      把文件、文件夹或网页图片拖进窗口即可导入<br>
      <kbd>${keyLabel('Ctrl')}</kbd> <kbd>V</kbd> 粘贴截图 / 文件 / 图片网址<br>
      <kbd>空格</kbd> 预览，<kbd>←</kbd> <kbd>→</kbd> 切换<br>
      <kbd>1</kbd>–<kbd>5</kbd> 评分，<kbd>0</kbd> 清除评分<br>
      <kbd>Delete</kbd> 删除，<kbd>F2</kbd> 重命名<br>
      ${isMac ? '双指捏合或 ' : ''}<kbd>${keyLabel('Ctrl')}</kbd> + 滚轮 调整缩略图大小<br>
      把素材拖到左侧文件夹 = 加入文件夹<br>
      把素材拖出窗口 = 拖进 PS、Figma、聊天软件
    </div></div>`;
}

// ---------- 标签编辑 ----------
function tagEditor(box, list) {
  const ids = list.map((i) => i.id);
  const counts = new Map();
  for (const it of list) for (const t of it.tags) counts.set(t, (counts.get(t) || 0) + 1);
  const tags = [...counts.keys()];
  box.innerHTML = `${tags.map((t) => `<span class="tag-chip ${counts.get(t) < list.length ? 'partial' : ''}" data-t="${esc(t)}"><span>${esc(t)}</span><button title="移除">${icon('x')}</button></span>`).join('')}<input placeholder="${tags.length ? '' : '添加标签，回车确认'}" ${list[0].isDeleted ? 'disabled' : ''}>`;
  const input = box.querySelector('input');
  box.onmousedown = (e) => {
    if (e.target === box) {
      e.preventDefault();
      input.focus();
    }
  };
  box.querySelectorAll('.tag-chip').forEach((chip) => {
    chip.querySelector('button').addEventListener('click', () => window.mag.items.update(ids, { removeTags: [chip.dataset.t] }));
    chip.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      // 部分素材有的标签，点一下补全到全部
      if (chip.classList.contains('partial')) window.mag.items.update(ids, { addTags: [chip.dataset.t] });
    });
  });
  let sug = null;
  let active = -1;
  let options = [];
  const add = (v) => {
    const parts = String(v).split(/[,，;；]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    input.value = '';
    window.mag.items.update(ids, { addTags: parts });
  };
  const showSuggest = () => {
    const q = input.value.trim().toLowerCase();
    const have = new Set(tags);
    const recent = state.meta?.historyTags || [];
    const pool = q ? allTags().map(([t]) => t) : [...recent, ...allTags().map(([t]) => t)];
    options = [...new Set(pool)].filter((t) => !have.has(t) && (!q || t.toLowerCase().includes(q))).slice(0, 10);
    active = -1;
    if (!options.length) {
      sug && sug.close();
      sug = null;
      return;
    }
    const el = h(`<div class="menu suggest">${q ? '' : '<div class="menu-header">最近使用</div>'}${options.map((t, i) => `<div class="menu-item" data-i="${i}"><span class="menu-icon">${icon('hash')}</span><span class="menu-label">${esc(t)}</span><span class="menu-shortcut">${state.counts.tags.get(t) || ''}</span></div>`).join('')}</div>`);
    el.querySelectorAll('.menu-item').forEach((r) => r.addEventListener('mousedown', (e) => {
      e.preventDefault();
      add(options[+r.dataset.i]);
    }));
    sug = popover(el, { anchor: box, level: 0, cls: 'menu-pop' });
    if (!sug) sug = popover(el, { anchor: box, level: 0, cls: 'menu-pop' });
  };
  const hl = () => sug?.el.querySelectorAll('.menu-item').forEach((r, i) => r.classList.toggle('highlighted', i === active));
  input.addEventListener('focus', () => {
    box.classList.add('focus');
    showSuggest();
  });
  input.addEventListener('blur', () => {
    box.classList.remove('focus');
    setTimeout(() => {
      if (sug && document.activeElement !== input) {
        sug.close();
        sug = null;
      }
    }, 120);
  });
  input.addEventListener('input', showSuggest);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' && options.length) {
      e.preventDefault();
      active = (active + 1) % options.length;
      hl();
    } else if (e.key === 'ArrowUp' && options.length) {
      e.preventDefault();
      active = (active - 1 + options.length) % options.length;
      hl();
    } else if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      if (active >= 0) add(options[active]);
      else add(input.value);
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      window.mag.items.update(ids, { removeTags: [tags[tags.length - 1]] });
    } else if (e.key === 'Escape') input.blur();
  });
}

// ---------- 文件夹 ----------
function folderChips(box, list) {
  const ids = list.map((i) => i.id);
  const counts = new Map();
  for (const it of list) for (const f of it.folders) if (state.folderMap.has(f)) counts.set(f, (counts.get(f) || 0) + 1);
  box.innerHTML = `${[...counts.keys()].map((f) => `<span class="tag-chip ${counts.get(f) < list.length ? 'partial' : ''}" data-f="${f}" title="${esc(folderPath(f))}">${icon('folder', 'f')}<span>${esc(state.folderMap.get(f).folder.name)}</span><button title="移出这个文件夹">${icon('x')}</button></span>`).join('')}${list[0].isDeleted ? '' : `<button class="add-chip">${icon('plus')}加入文件夹</button>`}`;
  box.querySelectorAll('.tag-chip').forEach((chip) => {
    chip.querySelector('button').addEventListener('click', () => window.mag.items.update(ids, { removeFolders: [chip.dataset.f] }));
    chip.addEventListener('click', (e) => !e.target.closest('button') && actions.openFolder(chip.dataset.f));
  });
  box.querySelector('.add-chip')?.addEventListener('click', (e) => folderPicker(e.currentTarget, ids));
}

// 文件夹选择器：可搜索、可勾选多个、可直接新建
export function folderPicker(anchor, ids, opts = {}) {
  const items = ids.map((id) => state.items.get(id)).filter(Boolean);
  const el = h(`<div class="pop-pad" style="width:260px"><input class="input pop-search" placeholder="搜索或新建文件夹"><div class="pop-list"></div></div>`);
  const input = el.querySelector('input');
  const listEl = el.querySelector('.pop-list');
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const rows = [];
    for (const [id, { folder, depth }] of state.folderMap) {
      if (q && !folder.name.toLowerCase().includes(q)) continue;
      const n = items.filter((i) => i.folders.includes(id)).length;
      rows.push(`<div class="check-row ${n === items.length && n ? 'on' : ''}" data-id="${id}" style="padding-left:${8 + (q ? 0 : depth * 14)}px"><span class="box">${n === items.length && n ? icon('check') : n ? '<i style="width:8px;height:2px;background:var(--primary);border-radius:2px"></i>' : ''}</span><span class="label">${esc(folder.name)}</span><span class="n">${state.counts.folders.get(id) || ''}</span></div>`);
    }
    if (q && ![...state.folderMap.values()].some((x) => x.folder.name.toLowerCase() === q)) rows.push(`<div class="check-row" data-new="1"><span class="box">${icon('plus')}</span><span class="label">新建“${esc(input.value.trim())}”</span></div>`);
    if (!rows.length) rows.push('<div class="side-empty">还没有文件夹，输入名字就能新建</div>');
    listEl.innerHTML = rows.join('');
    listEl.querySelectorAll('.check-row').forEach((r) =>
      r.addEventListener('click', async () => {
        if (r.dataset.new) {
          const id = await window.mag.folders.create(input.value.trim(), null);
          await window.mag.items.update(ids, { addFolders: [id] });
          input.value = '';
          toast('已新建文件夹并加入', 'success');
        } else {
          const on = r.classList.contains('on');
          await window.mag.items.update(ids, on ? { removeFolders: [r.dataset.id] } : { addFolders: [r.dataset.id] });
        }
        items.splice(0, items.length, ...ids.map((id) => state.items.get(id)).filter(Boolean));
        setTimeout(draw, 80);
      })
    );
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') listEl.querySelector('.check-row')?.click();
  });
  draw();
  const p = popover(el, { anchor: opts.x == null ? anchor : null, x: opts.x, y: opts.y });
  setTimeout(() => input.focus(), 0);
  return p;
}
