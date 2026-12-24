// AI 助手面板：结合图片和素材信息，用本机 Claude Code 或自己的 API Key 做分析（尤其是油画赏析），可以追问、写回注释和标签。
// 主窗口里它占据右侧检查器的位置；全屏预览里它浮在右边，跟着当前预览的那一张走。
import { h, esc, bus, fmtSize, kindOf, needsDecode, fullImageUrl } from './util.js';
import { icon } from './icons.js';
import { state, folderPath, allTags } from './store.js';
import { toast, confirmBox } from './ui.js';
import { md, plain } from './md.js';
import { relayout } from './grid.js';

const MAX_SIDE = 2000; // 发给模型的图片长边
const PRESETS = [
  {
    key: 'full',
    title: '全面赏析',
    desc: '题材、作者与流派、构图、色彩、笔触、意境',
    prompt: `请对这幅作品做一次全面、专业的赏析，按下面几节来写：
### 画了什么
### 作者、流派与年代（说明依据和把握程度）
### 构图
### 色彩与光影
### 笔触与技法（如厚涂、罩染、刮刀、湿画法等，结合画面具体位置说）
### 情感、象征与意境
### 一句话总结`,
  },
  {
    key: 'technique',
    title: '技法拆解',
    desc: '笔触、颜料层次、调色，临摹该怎么画',
    prompt: `从画画的人的角度拆解这幅画的技法：
### 画面的层次（底色、中间层、高光是怎么叠出来的）
### 笔触与工具（笔型、刮刀、笔触方向和厚薄，指出画面具体位置）
### 调色（主要颜色大概用哪些颜料调出来，冷暖关系）
### 如果要临摹：建议的步骤和最容易画砸的地方`,
  },
  {
    key: 'composition',
    title: '构图与色彩',
    desc: '视觉动线、明暗结构、配色关系',
    prompt: `重点分析这幅画的构图和色彩：
### 构图（主体位置、视觉动线、几何结构、留白与疏密）
### 明暗（明暗分布、光源、黑白灰关系）
### 色彩（主色调、冷暖对比、补色、饱和度的安排，可以给出几个主要颜色的大致色值）
### 可以借鉴的地方`,
  },
  {
    key: 'story',
    title: '背景故事',
    desc: '作者生平、创作背景、艺术史地位',
    prompt: `讲讲这幅作品背后的故事：如果能认出作者或作品，介绍作者、创作背景、在艺术史上的位置和同时期的代表作；如果认不出，就说说它最可能属于的流派和时代，那个流派的特点、代表画家，以及这幅画体现了哪些特征。注明哪些是确定的、哪些是推测。`,
  },
  {
    key: 'tags',
    title: '整理标签和注释',
    desc: '生成简介和标签，一键写回素材库',
    build: () => {
      const vocab = allTags().slice(0, 150).map(([t]) => t);
      return `请为这幅作品整理素材库用的注释和标签。只输出下面两行，不要任何别的内容：
注释：一段 60～120 字的中文简介，写题材、风格流派、作者或年代（有把握才写）、画面最突出的特点
标签：8～15 个中文短标签，用中文逗号分隔，覆盖画种、题材、流派、作者（有把握才写）、色调、构图、情绪等${vocab.length ? `\n\n素材库里已有的标签（意思相同就沿用原词）：${vocab.join('，')}` : ''}`;
    },
  },
];

let app;
let panel = null;
let opened = false;
let targetId = null;
let aiStatus = null;
let checking = null;
let libRoot = null;
const convs = new Map(); // 素材ID → { messages, streaming, error, loaded }

export const isAIOpen = () => opened;

export function initAI(appEl) {
  app = appEl;
  panel = h(`<aside class="ai-panel">
    <div class="ai-head">
      <div class="ai-title">${icon('sparkles')}<b>AI 助手</b><span class="ai-model"></span></div>
      <button class="icon-btn" data-a="clear" title="清空这张图的对话">${icon('trash')}</button>
      <button class="icon-btn" data-a="close" title="关闭（A）">${icon('x')}</button>
    </div>
    <div class="ai-target"></div>
    <div class="ai-scroll"><div class="ai-msgs"></div></div>
    <div class="ai-foot">
      <div class="ai-chips"></div>
      <div class="ai-input">
        <textarea rows="1" placeholder="追问点什么… Enter 发送，Shift + Enter 换行" spellcheck="false"></textarea>
        <button class="ai-send" title="发送">${icon('arrowUp')}</button>
      </div>
    </div>
  </aside>`);
  panel.querySelector('[data-a=close]').onclick = () => toggleAI(false);
  panel.querySelector('[data-a=clear]').onclick = clearConv;
  const ta = panel.querySelector('textarea');
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
    if (e.key === 'Escape') ta.blur();
  });
  ta.addEventListener('input', autoGrow);
  panel.querySelector('.ai-send').onclick = () => (current()?.streaming ? stop() : submit());
  panel.querySelector('.ai-chips').innerHTML = PRESETS.map((p) => `<button class="ai-chip" data-k="${p.key}">${esc(p.title)}</button>`).join('');
  panel.querySelectorAll('.ai-chip').forEach((b) => (b.onclick = () => runPreset(b.dataset.k)));

  bus.on('selection', () => !viewerEl() && retarget());
  bus.on('viewer:item', () => retarget());
  bus.on('viewer:open', () => opened && mount());
  bus.on('viewer:close', () => opened && mount());
  bus.on('items:raw', ({ upsert }) => {
    if (!opened || !upsert.some((i) => i.id === targetId)) return;
    renderTarget();
    if (!current()?.streaming) renderMsgs(); // 标签 / 注释写回后，按钮状态跟着变
  });
  bus.on('meta', () => {
    if (state.meta?.root !== libRoot) {
      libRoot = state.meta?.root || null;
      convs.clear();
      if (opened) retarget();
    }
  });
  bus.on('ai:model', () => {
    aiStatus = null;
    if (opened) checkStatus();
  });
  window.mag.ai.onEvent(onEvent);
}

const viewerEl = () => document.querySelector('.viewer');
const current = () => (targetId ? convs.get(targetId) : null);

export function toggleAI(on) {
  const show = on ?? !opened;
  if (show === opened) return;
  opened = show;
  if (show) {
    mount();
    checkStatus();
    retarget();
    setTimeout(() => panel.querySelector('textarea').focus(), 50);
  } else {
    panel.remove();
    app.classList.remove('ai-open');
    viewerEl()?.classList.remove('with-ai');
  }
  bus.emit('ai:toggle', opened);
  setTimeout(relayout, 0);
}

function mount() {
  const v = viewerEl();
  if (v) {
    v.appendChild(panel);
    v.classList.add('with-ai');
    app.classList.remove('ai-open');
  } else {
    app.appendChild(panel);
    app.classList.add('ai-open');
  }
  setTimeout(relayout, 0);
}

function targetFromUI() {
  const v = viewerEl();
  if (v && v.dataset.id) return v.dataset.id;
  return state.selection.size === 1 ? [...state.selection][0] : null;
}

async function retarget() {
  if (!opened) return;
  const id = targetFromUI();
  const changed = id !== targetId;
  targetId = id;
  renderTarget();
  if (id && !convs.has(id)) {
    const conv = { messages: [], streaming: null, error: null, loaded: false };
    convs.set(id, conv);
    try {
      conv.messages = await window.mag.ai.history(state.meta.root, id);
      if (await window.mag.ai.busy(state.meta.root, id)) conv.streaming = { text: '', thinking: true };
    } catch {}
    conv.loaded = true;
  }
  if (id === targetId) renderMsgs(changed);
}

// ---------- Claude Code 状态 ----------
async function checkStatus(force) {
  if (aiStatus && !force) return renderModel();
  if (!checking) checking = window.mag.ai.status().finally(() => (checking = null));
  aiStatus = await checking;
  renderModel();
  renderMsgs();
}

function renderModel() {
  const m = aiStatus?.models?.find((x) => x.id === aiStatus.model);
  panel.querySelector('.ai-model').textContent = m ? m.name.replace(/^Claude /, '') : '';
}

// ---------- 渲染 ----------
function renderTarget() {
  const box = panel.querySelector('.ai-target');
  const it = targetId && state.items.get(targetId);
  if (!it) {
    box.innerHTML = '';
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const src = it.thumbUrl || (kindOf(it.ext) === 'image' && !needsDecode(it) ? it.fileUrl : null);
  box.innerHTML = `${src ? `<img src="${esc(src)}" alt="">` : `<div class="ai-thumb-ph">${icon('image')}</div>`}<div class="t"><b title="${esc(it.name)}">${esc(it.name)}</b><span>${esc((it.ext || '').toUpperCase())}${it.width ? ` · ${it.width} × ${it.height}` : ''} · ${fmtSize(it.size)}</span></div>`;
}

let raf = 0;
function renderSoon() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    renderMsgs();
  });
}

function renderMsgs(toBottom) {
  if (!opened) return;
  const box = panel.querySelector('.ai-msgs');
  const scroll = panel.querySelector('.ai-scroll');
  const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
  const conv = current();
  const foot = panel.querySelector('.ai-foot');
  const sendBtn = panel.querySelector('.ai-send');
  panel.querySelector('[data-a=clear]').classList.toggle('hidden', !conv?.messages.length);

  if (aiStatus && !aiStatus.ok) {
    foot.classList.add('hidden');
    box.innerHTML = setupCard(aiStatus);
    bindSetup(box, () => checkStatus(true));
    return;
  }
  if (!targetId || !state.items.get(targetId)) {
    foot.classList.add('hidden');
    box.innerHTML = `<div class="ai-empty">${icon('sparkles')}<b>选中一张图片</b><span>AI 会结合画面和它的名称、标签、注释，帮你做赏析、拆解技法、整理标签。</span></div>`;
    return;
  }
  foot.classList.remove('hidden');
  const empty = !conv?.messages.length && !conv?.streaming;
  panel.querySelector('.ai-chips').classList.toggle('hidden', empty);
  sendBtn.innerHTML = conv?.streaming ? icon('square') : icon('arrowUp');
  sendBtn.classList.toggle('stop', !!conv?.streaming);
  sendBtn.title = conv?.streaming ? '停止' : '发送';

  if (empty) {
    box.innerHTML = conv?.loaded === false ? '' : `<div class="ai-start">
      <div class="ai-start-h">想了解这张图的什么？</div>
      ${PRESETS.map((p) => `<button class="ai-card" data-k="${p.key}"><b>${esc(p.title)}</b><span>${esc(p.desc)}</span></button>`).join('')}
      ${conv?.error ? errorHtml(conv.error) : ''}
    </div>`;
    box.querySelectorAll('.ai-card').forEach((b) => (b.onclick = () => runPreset(b.dataset.k)));
    return;
  }

  const html = conv.messages.map((m, i) => msgHtml(m, i)).join('');
  let tail = '';
  if (conv.streaming) {
    const s = conv.streaming;
    tail = s.text
      ? `<div class="ai-msg bot streaming"><div class="md">${md(s.text)}</div></div>`
      : `<div class="ai-msg bot"><div class="ai-wait"><i></i><i></i><i></i><span>${s.phase === 'image' ? '正在准备图片…' : s.thinking ? '正在仔细看图、思考…' : '正在看图…'}</span></div></div>`;
  } else if (conv.error) tail = errorHtml(conv.error);
  box.innerHTML = html + tail;
  bindMsgActions(box, conv);
  if (toBottom || nearBottom) scroll.scrollTop = scroll.scrollHeight;
}

export const errorHtml = (e) => `<div class="ai-error">${icon('alert')}<span>${esc(e)}</span></div>`;

export function setupCard(aiStatus) {
  if (aiStatus.error === 'no-key') return `<div class="ai-empty ai-setup">${icon('alert')}<b>还没有填写 API Key</b>
    <span>在设置里填上 Claude API Key 就能用，这台电脑不需要装 Claude Code。费用按用量计入你的 API 账户。</span>
    <div class="row"><button class="btn btn-primary btn-sm" data-a="key">去填写</button></div></div>`;
  const nf = aiStatus.error === 'not-found';
  return `<div class="ai-empty ai-setup">${icon('alert')}<b>${nf ? '没有找到 Claude Code' : 'Claude Code 无法运行'}</b>
    <span>有 Claude 订阅：先安装 Claude Code，在终端里运行一次 <code>claude</code> 完成登录，再点“重新检测”。<br>没有订阅：可以改用 API Key，不用装别的软件。</span>
    <div class="row"><button class="btn btn-primary btn-sm" data-a="key">用 API Key</button><button class="btn btn-sm" data-a="recheck">重新检测</button><button class="btn btn-sm" data-a="link">安装说明</button></div></div>`;
}

export function bindSetup(box, recheck) {
  const on = (a, fn) => box.querySelector(`[data-a=${a}]`)?.addEventListener('click', fn);
  on('key', () => bus.emit('settings:open', { ai: 'api' }));
  on('recheck', (e) => {
    e.currentTarget.disabled = true;
    recheck();
  });
  on('link', () => window.mag.app.openExternal('https://docs.claude.com/en/docs/claude-code/setup'));
}

function presetOf(key) {
  return PRESETS.find((p) => p.key === key);
}

function msgHtml(m, i) {
  if (m.role === 'user') {
    const p = m.preset && presetOf(m.preset);
    return `<div class="ai-msg me"><div class="bubble">${p ? `${icon('sparkles')}${esc(p.title)}` : esc(m.text)}</div></div>`;
  }
  const ex = extract(m.text);
  const it = state.items.get(targetId);
  const have = new Set(it?.tags || []);
  const newTags = ex.tags.filter((t) => !have.has(t));
  let extra = '';
  if (ex.tags.length || ex.note) {
    extra = `<div class="ai-apply">
      ${ex.note ? `<div class="ai-apply-row"><span class="k">注释</span>${(it?.annotation || '').includes(ex.note) ? `<span class="muted">${icon('check')}已写入注释</span>` : `<button class="btn btn-sm" data-a="note" data-i="${i}">${it?.annotation ? '追加到注释' : '写入注释'}</button>`}</div>` : ''}
      ${ex.tags.length ? `<div class="ai-apply-row"><span class="k">标签</span>${newTags.length ? `<button class="btn btn-sm btn-primary" data-a="tags" data-i="${i}">添加 ${newTags.length} 个标签</button>` : `<span class="muted">${icon('check')}都已添加</span>`}</div>
        <div class="ai-tags">${ex.tags.map((t) => `<button class="ai-tag ${have.has(t) ? 'on' : ''}" data-t="${esc(t)}" title="${have.has(t) ? '已有这个标签' : '点击添加'}">${have.has(t) ? icon('check') : icon('plus')}${esc(t)}</button>`).join('')}</div>` : ''}
    </div>`;
  }
  return `<div class="ai-msg bot"><div class="md">${md(m.text)}</div>${extra}
    <div class="ai-acts"><button class="icon-btn" data-a="copy" data-i="${i}" title="复制">${icon('copy')}</button><button class="icon-btn" data-a="append" data-i="${i}" title="把这段回答追加到注释（注释可以被搜索）">${icon('fileText')}</button></div></div>`;
}

function extract(text) {
  const tagM = /^[\s>*_#-]*标签[*_]*\s*[:：]\s*(.+)$/m.exec(text);
  const noteM = /^[\s>*_#-]*注释[*_]*\s*[:：]\s*(.+)$/m.exec(text);
  const tags = tagM ? [...new Set(tagM[1].split(/[,，、;；]/).map((s) => s.replace(/[*_`#"“”]/g, '').trim()).filter((s) => s && s.length <= 24))] : [];
  return { tags, note: noteM ? noteM[1].replace(/[*_`]/g, '').trim() : '' };
}

function bindMsgActions(box, conv) {
  const id = targetId;
  const textOf = (b) => conv.messages[+b.dataset.i]?.text || '';
  const appendNote = async (add) => {
    const it = state.items.get(id);
    if (!it || !add) return;
    const cur = (it.annotation || '').trim();
    await window.mag.items.update([id], { annotation: cur ? `${cur}\n\n${add}` : add });
    toast(cur ? '已追加到注释' : '已写入注释', 'success');
  };
  box.querySelectorAll('[data-a=copy]').forEach((b) => (b.onclick = () => navigator.clipboard.writeText(textOf(b)).then(() => toast('已复制'))));
  box.querySelectorAll('[data-a=append]').forEach((b) => (b.onclick = () => appendNote(plain(textOf(b)))));
  box.querySelectorAll('[data-a=note]').forEach((b) => (b.onclick = () => appendNote(extract(textOf(b)).note)));
  box.querySelectorAll('[data-a=tags]').forEach(
    (b) =>
      (b.onclick = async () => {
        const tags = extract(textOf(b)).tags;
        await window.mag.items.update([id], { addTags: tags });
        toast(`已添加标签`, 'success');
      })
  );
  box.querySelectorAll('.ai-tag:not(.on)').forEach((b) => (b.onclick = () => window.mag.items.update([id], { addTags: [b.dataset.t] })));
}

function autoGrow() {
  const ta = panel.querySelector('textarea');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
}

// ---------- 发送 ----------
function runPreset(key) {
  const p = presetOf(key);
  if (p) ask(p.build ? p.build() : p.prompt, key);
}

function submit() {
  const ta = panel.querySelector('textarea');
  const text = ta.value.trim();
  if (!text) return;
  if (ask(text)) {
    ta.value = '';
    autoGrow();
  }
}

function ask(text, preset) {
  const id = targetId;
  const it = id && state.items.get(id);
  const conv = current();
  if (!it || !conv) return false;
  if (conv.streaming) {
    toast('上一个问题还在回答中');
    return false;
  }
  const root = state.meta.root;
  conv.error = null;
  conv.messages = [...conv.messages, { role: 'user', text, preset }];
  conv.streaming = { text: '', phase: 'image' };
  renderMsgs(true);
  (async () => {
    try {
      const need = await window.mag.ai.needsImage(root, id);
      const image = need ? await prepareImage(it) : null;
      if (conv.streaming) conv.streaming.phase = null;
      renderSoon();
      const r = await window.mag.ai.ask({ root, id, text, preset, image, context: need ? contextOf(it) : null });
      if (r?.messages && conv.streaming) conv.messages = r.messages;
    } catch (e) {
      conv.streaming = null;
      conv.messages = conv.messages.slice(0, -1);
      conv.error = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      if (id === targetId) renderMsgs();
    }
  })();
  return true;
}

function stop() {
  const id = targetId;
  if (id) window.mag.ai.stop(state.meta.root, id);
}

async function clearConv() {
  const id = targetId;
  const conv = current();
  if (!id || !conv?.messages.length) return;
  const ok = await confirmBox({ title: '清空这张图的 AI 对话？', message: '已经写进注释和标签的内容不受影响。', okText: '清空', danger: true });
  if (!ok) return;
  conv.messages = await window.mag.ai.clear(state.meta.root, id);
  conv.streaming = null;
  conv.error = null;
  if (id === targetId) renderMsgs();
}

function onEvent(ev) {
  if (ev.root !== state.meta?.root) return;
  const conv = convs.get(ev.id);
  if (!conv) return;
  if (ev.kind === 'start') {
    conv.messages = ev.messages;
    conv.streaming = conv.streaming || { text: '' };
    conv.streaming.phase = null;
  } else if (ev.kind === 'thinking') {
    if (conv.streaming) conv.streaming.thinking = true;
  } else if (ev.kind === 'delta') {
    if (!conv.streaming) conv.streaming = { text: '' };
    conv.streaming.text += ev.text;
  } else if (ev.kind === 'done') {
    conv.messages = ev.messages;
    conv.streaming = null;
  } else if (ev.kind === 'error') {
    conv.messages = ev.messages;
    conv.streaming = null;
    if (ev.error !== '已停止') conv.error = ev.error;
  }
  if (ev.id === targetId) ev.kind === 'delta' ? renderStream() : renderMsgs();
}

// 流式输出时只刷新正在写的那一条，不重建整个列表
let streamRaf = 0;
function renderStream() {
  if (streamRaf) return;
  streamRaf = requestAnimationFrame(() => {
    streamRaf = 0;
    const conv = current();
    const el = panel.querySelector('.ai-msg.streaming .md');
    if (!el || !conv?.streaming) return renderMsgs();
    const scroll = panel.querySelector('.ai-scroll');
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
    el.innerHTML = md(conv.streaming.text);
    if (nearBottom) scroll.scrollTop = scroll.scrollHeight;
  });
}

// ---------- 素材信息、图片 ----------
function contextOf(it) {
  const lines = [`- 名称：${it.name}`, `- 格式：${(it.ext || '').toUpperCase()}${it.width ? `，${it.width} × ${it.height} 像素` : ''}，${fmtSize(it.size)}`];
  if (it.tags?.length) lines.push(`- 标签：${it.tags.join('、')}`);
  const folders = (it.folders || []).filter((f) => state.folderMap.has(f)).map(folderPath);
  if (folders.length) lines.push(`- 所在文件夹：${folders.join('；')}`);
  if (it.star) lines.push(`- 我的评分：${it.star} 星（满分 5）`);
  if (it.annotation) lines.push(`- 注释：${it.annotation.slice(0, 2000)}`);
  if (it.url) lines.push(`- 来源网址：${it.url}`);
  return lines.join('\n');
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode'));
    img.src = url;
  });
}

async function prepareImage(it) {
  const k = kindOf(it.ext);
  const full = k === 'image' ? await fullImageUrl(it, MAX_SIDE).catch(() => null) : null;
  const srcs = [full, it.thumbUrl].filter(Boolean);
  for (const src of srcs) {
    try {
      const img = await loadImage(src);
      const w = img.naturalWidth || 1024;
      const hh = img.naturalHeight || 1024;
      const s = Math.min(1, MAX_SIDE / Math.max(w, hh));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * s));
      c.height = Math.max(1, Math.round(hh * s));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; // 透明背景转 JPEG 时垫白
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      if (blob) return { type: 'image/jpeg', data: new Uint8Array(await blob.arrayBuffer()) };
    } catch {}
  }
  return null;
}
