// 标签管理页、欢迎页、设置对话框
import { h, esc, bus, fmtNum, isMac } from './util.js';
import { icon } from './icons.js';
import { state, setSection, allTags } from './store.js';
import { contextMenu, confirmBox, promptBox, toast, modal } from './ui.js';

// ---------- 标签管理 ----------
let tagsEl;
let tagQuery = '';

export function initTagsPage(container) {
  tagsEl = h('<div class="tags-page hidden"></div>');
  container.appendChild(tagsEl);
  bus.on('section', renderTags);
  bus.on('counts', () => state.section === 'tags' && renderTags());
  bus.on('meta', () => state.section === 'tags' && renderTags());
  bus.on('tag:menu', ({ e, tag }) => contextMenu(e, tagMenu(tag)));
}

export function tagMenu(tag) {
  const starred = (state.meta.starredTags || []).includes(tag);
  return [
    { label: '查看这个标签的素材', icon: 'eye', action: () => setSection(`tag:${tag}`) },
    { label: starred ? '取消星标' : '设为星标（显示在侧栏）', icon: 'star', action: () => window.mag.tags.star(tag, !starred) },
    '-',
    { label: '重命名…', icon: 'pencil', action: () => renameTag(tag) },
    { label: '删除标签', icon: 'trash', danger: true, action: () => deleteTag(tag) },
  ];
}

async function renameTag(tag) {
  const v = await promptBox({ title: '重命名标签', message: `所有带“${tag}”的素材都会改成新名字；如果新名字已存在，两个标签会合并。`, value: tag });
  if (!v || v === tag) return;
  await window.mag.tags.rename(tag, v);
  if (state.section === `tag:${tag}`) setSection(`tag:${v}`);
  toast('标签已重命名', 'success');
}

async function deleteTag(tag) {
  const n = state.counts.tags.get(tag) || 0;
  if (!(await confirmBox({ title: `删除标签“${tag}”？`, message: `会从 ${n} 个素材上移除这个标签，素材本身不受影响。`, okText: '删除', danger: true }))) return;
  await window.mag.tags.remove(tag);
  if (state.section === `tag:${tag}`) setSection('tags');
  toast('标签已删除', 'success');
}

function renderTags() {
  const on = state.section === 'tags';
  tagsEl.classList.toggle('hidden', !on);
  document.querySelector('.grid-wrap')?.classList.toggle('hidden', on);
  if (!on) return;
  const starred = new Set(state.meta.starredTags || []);
  const tags = allTags().filter(([t]) => !tagQuery || t.toLowerCase().includes(tagQuery.toLowerCase()));
  const groups = new Map();
  const first = (t) => {
    const c = t[0].toUpperCase();
    if (/[A-Z]/.test(c)) return c;
    if (/[0-9]/.test(c)) return '#';
    if (/[一-龥]/.test(c)) return '中文';
    return '其他';
  };
  for (const [t, n] of [...tags].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))) {
    const g = starred.has(t) ? '★ 星标' : first(t);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push([t, n]);
  }
  const order = [...groups.keys()].sort((a, b) => (a === '★ 星标' ? -1 : b === '★ 星标' ? 1 : a.localeCompare(b, 'zh-CN')));
  tagsEl.innerHTML = `<div class="tags-tools"><input class="input" placeholder="搜索标签" value="${esc(tagQuery)}"><span class="muted">点标签查看素材，右键可重命名、合并、删除、设为星标</span></div>
    ${
      tags.length
        ? order.map((g) => `<div class="tag-letter">${esc(g)}</div><div class="tag-cloud">${groups.get(g).map(([t, n]) => `<span class="tag-pill" data-t="${esc(t)}">${starred.has(t) ? icon('star', 'st') : ''}${esc(t)}<span class="n">${fmtNum(n)}</span></span>`).join('')}</div>`).join('')
        : `<div class="empty" style="position:static;margin-top:80px">${icon('tags')}<div class="t">${tagQuery ? '没有匹配的标签' : '还没有标签'}</div><div class="s">选中素材后，在右侧面板里给它加标签</div></div>`
    }`;
  const input = tagsEl.querySelector('input');
  input.addEventListener('input', () => {
    tagQuery = input.value;
    renderTags();
    const i = tagsEl.querySelector('input');
    i.focus();
    i.setSelectionRange(i.value.length, i.value.length);
  });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  tagsEl.querySelectorAll('.tag-pill').forEach((p) => {
    p.addEventListener('click', () => setSection(`tag:${p.dataset.t}`));
    p.addEventListener('contextmenu', (e) => contextMenu(e, tagMenu(p.dataset.t)));
  });
}

// ---------- 欢迎页 ----------
export function showWelcome({ recent = [], defaultDir = '', error = '', onOpen }) {
  document.querySelector('.welcome')?.remove();
  let dir = defaultDir;
  const el = h(`<div class="welcome"><div class="drag-strip drag"></div><div class="welcome-card">
    <div class="welcome-logo">${icon('logo')}</div>
    <h1>欢迎使用 <em>Magpie</em></h1>
    <p class="lead">像喜鹊一样收集好看的东西：图片、视频、设计稿、字体都放进一个素材库，按文件夹、标签、颜色随时找到。</p>
    ${error ? `<p class="lead" style="color:var(--danger);margin-top:10px">上次的素材库打不开：${esc(error)}</p>` : ''}
    <div class="welcome-actions"><button class="btn btn-primary" data-a="create">新建素材库</button><button class="btn" data-a="open">打开已有素材库</button></div>
    <div class="welcome-path">位置：<span class="p"></span><a data-a="choose">更改位置</a></div>
    <div class="welcome-path">也能直接打开 Eagle 的 .library 素材库，两边通用。</div>
    ${recent.length ? `<div class="recent"><div class="recent-title">最近打开</div>${recent.map((r) => `<div class="recent-row" data-p="${esc(r.path)}"><span class="ri">${icon('library')}</span><div><b>${esc(r.name)}</b><span>${esc(r.path)}</span></div></div>`).join('')}</div>` : ''}
  </div></div>`);
  el.querySelector('.p').textContent = dir;
  document.body.appendChild(el);
  const run = async (fn) => {
    try {
      const snap = await fn();
      if (snap) {
        el.remove();
        onOpen(snap);
      }
    } catch (e) {
      toast(cleanErr(e), 'error', 4000);
    }
  };
  el.querySelector('[data-a=create]').onclick = () => run(() => window.mag.lib.create({ dir }));
  el.querySelector('[data-a=choose]').onclick = () => run(() => window.mag.lib.create({}));
  el.querySelector('[data-a=open]').onclick = () => run(() => window.mag.lib.open());
  el.querySelectorAll('.recent-row').forEach((r) => (r.onclick = () => run(() => window.mag.lib.open(r.dataset.p))));
  return el;
}

export function cleanErr(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------- 设置 ----------
export async function openSettings({ applyTheme, ai }) {
  const s = await window.mag.settings.get();
  const info = await window.mag.app.info();
  const up = await window.mag.update.status();
  const theme = localStorage.getItem('magpie-theme') || 'system';
  const body = h(`<div class="settings-list">
    <div class="set-row"><div class="k"><b>外观</b><span>跟随系统会随 ${isMac ? 'macOS' : 'Windows'} 的深浅色自动切换</span></div>
      <div class="seg" data-k="theme"><button data-v="system">跟随系统</button><button data-v="light">浅色</button><button data-v="dark">深色</button></div></div>
    <div class="set-row"><div class="k"><b>当前素材库</b><span>${esc(state.meta?.root || '')}</span></div><button class="btn btn-sm" data-a="reveal">打开位置</button></div>
    <div class="set-row"><div class="k"><b>AI 助手</b><span data-k="aiStatus">正在检测…</span></div>
      <div class="seg" data-k="aiSource"><button data-v="code">Claude 订阅</button><button data-v="api">API Key</button></div></div>
    <div class="set-row hidden" data-k="keyRow"><div class="k"><b>API Key</b><span data-k="keyStatus"></span><a data-a="getKey">获取 API Key</a></div>
      <form class="key-form"><input class="input" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-…"><button class="btn btn-sm btn-primary">保存</button><button class="btn btn-sm hidden" type="button" data-a="clearKey">清除</button></form></div>
    <div class="set-row"><div class="k"><b>AI 模型</b></div><select class="input" data-k="aiModel" style="width:170px"></select></div>
    <div class="set-row"><div class="k"><b>自动更新</b><span>${isMac ? '发现新版本时提醒你下载' : info.portable ? '便携版：发现新版本时提醒你下载' : '后台下载新版本，重启即完成更新'}</span></div><label class="switch"><input type="checkbox" ${s.autoUpdate ? 'checked' : ''}><i></i></label></div>
    <div class="set-row"><div class="k"><b>版本</b><span>Magpie ${esc(info.version)}${info.portable ? '（便携版）' : ''}${up.state === 'downloaded' ? ` · 新版本 ${esc(up.version)} 已下载` : ''}</span></div><button class="btn btn-sm" data-a="check">检查更新</button></div>
  </div>`);
  const m = modal({ title: '设置', body, width: 520 });
  const seg = body.querySelector('[data-k=theme]');
  const mark = (v) => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === v));
  mark(theme);
  seg.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      mark(b.dataset.v);
      applyTheme(b.dataset.v);
    })
  );
  body.querySelector('[data-a=reveal]').onclick = () => window.mag.lib.reveal();
  const modelSel = body.querySelector('[data-k=aiModel]');
  const srcSeg = body.querySelector('[data-k=aiSource]');
  const keyRow = body.querySelector('[data-k=keyRow]');
  const keyForm = keyRow.querySelector('form');
  const keyInput = keyForm.querySelector('input');
  const keyStatus = keyRow.querySelector('[data-k=keyStatus]');
  const clearBtn = keyRow.querySelector('[data-a=clearKey]');
  const showAI = (st) => {
    srcSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === st.source));
    keyRow.classList.toggle('hidden', st.source !== 'api');
    keyStatus.textContent = st.hasKey ? `已保存（结尾 ${st.keyTail}），加密存在这台电脑上` : '费用按用量计入你的 API 账户';
    clearBtn.classList.toggle('hidden', !st.hasKey);
    modelSel.innerHTML = st.models.map((m) => `<option value="${esc(m.id)}" ${m.id === st.model ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
    body.querySelector('[data-k=aiStatus]').textContent = st.source === 'api' ? (st.ok ? '直接连接 Claude API，不需要 Claude Code' : '填写 API Key 后就能用，不需要 Claude Code') : st.ok ? `使用本机 Claude Code ${st.version.replace(/\s*\(Claude Code\)/, '')} 和你自己的订阅额度` : '没有找到可用的 Claude Code，请先安装并在终端里运行 claude 登录，或改用 API Key';
  };
  const useSource = async (v) => {
    srcSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === v));
    await window.mag.settings.set({ aiSource: v });
    showAI(await window.mag.ai.status());
    bus.emit('ai:model');
    if (v === 'api' && !clearBtn.checkVisibility()) keyInput.focus();
  };
  srcSeg.querySelectorAll('button').forEach((b) => (b.onclick = () => useSource(b.dataset.v)));
  keyRow.querySelector('[data-a=getKey]').onclick = () => window.mag.app.openExternal('https://platform.claude.com/settings/keys');
  const saveKey = async (value) => {
    const btn = keyForm.querySelector('.btn-primary');
    btn.disabled = true;
    if (value) keyStatus.textContent = '正在验证…';
    try {
      showAI(await window.mag.ai.setKey(value));
      keyInput.value = '';
      toast(value ? 'API Key 可用，已保存' : '已清除 API Key', 'success');
      bus.emit('ai:model');
    } catch (e) {
      keyStatus.textContent = cleanErr(e);
    }
    btn.disabled = false;
  };
  keyForm.onsubmit = (e) => {
    e.preventDefault();
    if (keyInput.value.trim()) saveKey(keyInput.value);
  };
  clearBtn.onclick = () => saveKey('');
  if (ai) useSource(ai);
  else window.mag.ai.status().then(showAI);
  modelSel.onchange = async () => {
    await window.mag.settings.set({ aiModel: modelSel.value });
    bus.emit('ai:model');
  };
  body.querySelector('input[type=checkbox]').onchange = (e) => window.mag.settings.set({ autoUpdate: e.target.checked });
  body.querySelector('[data-a=check]').onclick = () => {
    m.close();
    window.mag.update.check();
  };
}
