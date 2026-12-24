// 照片回顾和抽卡：盖住整个窗口的一层。左边大图，右边 AI 讲的故事；读到哪张照片，左边就换到哪张。
//   回顾：一天 / 一个月 / 往年今天。从里面挑最多 16～24 张，缩小后连同拍摄时间交给本机的 Claude Code。
//   抽卡：三张背面朝上的卡，点一张翻开，再讲这一张。
// 对话存在本机（和 AI 助手同一处），连同用过的照片指纹，下次打开同一天直接接着看、接着聊。
import { h, esc, bus, fmtNum } from './util.js';
import { icon } from './icons.js';
import { toast, confirmBox, isModalOpen } from './ui.js';
import { md, plain } from './md.js';
import { setupCard, errorHtml } from './ai.js';
import { cleanErr } from './pages.js';
import { isViewerOpen } from './viewer.js';
import { pick, deal, printOf, sameDay, dayKey, dayLabel, monthLabel, monthOf, dateOf, clock, ago } from './moments.js';

const LIMIT = { day: 16, month: 24, years: 16, card: 1 };
const SIDE = { card: 2000 }; // 发给模型的长边；多张一起发时用 1280
const CHIPS = {
  day: ['写成一篇日记', '挑出最值得留的三张', '写条朋友圈文案'],
  month: ['这个月最好的一天是哪天', '挑出最值得留的五张', '写成一篇月记'],
  years: ['这些年有什么变化', '写成一封给自己的信'],
  card: ['拍照的人当时可能在想什么', '给这张照片起个名字', '写成一首短诗', '写成一篇日记'],
};

let cur = null; // 正打开的这一层
let aiStatus = null;

export const isRecallOpen = () => !!cur;

export function closeRecall() {
  if (!cur) return;
  const me = cur;
  cur = null;
  clearInterval(me.slide);
  document.removeEventListener('keydown', onKey, true);
  me.el.classList.add('out');
  setTimeout(() => {
    me.el.remove();
    for (const s of me.slots) if (s.url) URL.revokeObjectURL(s.url);
  }, 160);
}

function onKey(e) {
  if (!cur || isViewerOpen() || isModalOpen()) return;
  const typing = /TEXTAREA|INPUT/.test(e.target.tagName);
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (typing) e.target.blur();
    else closeRecall();
  } else if (!typing && cur.slots.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    step(cur, e.key === 'ArrowLeft' ? -1 : 1);
  }
}

// ---------- 外壳 ----------
function mount(host) {
  if (cur) closeRecall();
  const me = { host, slots: [], messages: [], stream: null, error: null, hero: 0, fig: 0, el: null, slide: 0 };
  me.el = h(`<div class="recall">
    <div class="recall-bar drag">
      <button class="icon-btn no-drag" data-a="close" title="返回（Esc）">${icon('chevronLeft')}</button>
      <div class="title"><b></b><span></span></div>
      <button class="btn btn-sm no-drag hidden" data-a="whole"></button>
      <button class="btn btn-sm no-drag hidden" data-a="again"></button>
      <button class="icon-btn no-drag hidden" data-a="copy" title="复制回顾文字">${icon('copy')}</button>
      <button class="icon-btn no-drag hidden" data-a="redo" title="重新回顾一次">${icon('refresh')}</button>
    </div>
    <div class="recall-body"></div>
  </div>`);
  me.q = (s) => me.el.querySelector(s);
  me.q('[data-a=close]').onclick = closeRecall;
  document.body.appendChild(me.el);
  document.addEventListener('keydown', onKey, true);
  cur = me;
  return me;
}

function openStory(me, spec) {
  Object.assign(me, { spec, id: idOf(me.host, spec), root: me.host.root(), scope: me.host.scope() });
  const { title, sub } = titles(me);
  me.q('.title b').textContent = title;
  me.q('.title span').textContent = sub;
  me.q('.recall-body').replaceChildren(h(`<div class="rc">
    <section class="rc-stage">
      <div class="rc-hero"><img class="a" alt=""><img class="b" alt=""><div class="rc-wait"><div class="spinner"></div></div></div>
      <div class="rc-cap"><b></b><span></span><i></i>
        <button class="btn btn-sm" data-a="reveal">在时间线里看</button>
        <button class="btn btn-sm" data-a="open">看原图</button></div>
      <div class="rc-strip"></div>
    </section>
    <section class="rc-talk">
      <div class="rc-scroll"><div class="rc-story"></div></div>
      <div class="ai-foot">
        <div class="ai-chips"></div>
        <div class="ai-input"><textarea rows="1" placeholder="说说你记得的，或者接着问…" spellcheck="false"></textarea>
          <button class="ai-send" title="发送">${icon('arrowUp')}</button></div>
      </div>
    </section>
  </div>`));
  const one = spec.type === 'card';
  me.q('.rc').classList.toggle('single', one);
  const again = me.q('[data-a=again]'), whole = me.q('[data-a=whole]');
  again.classList.toggle('hidden', !one);
  again.innerHTML = `${icon('shuffle')}再抽一张`;
  again.onclick = () => openDraw(me.host);
  whole.classList.toggle('hidden', !(one && spec.item.day));
  whole.innerHTML = `${icon('sparkles')}回顾这一整天`;
  whole.onclick = () => openRecall(me.host, { type: 'day', key: spec.item.day });
  me.q('[data-a=copy]').onclick = () => {
    const text = me.messages.filter((m, i) => i).map((m) => (m.role === 'user' ? `我：${m.text}` : plain(m.text.replace(/\[\[\d+\]\][ ,，、]*/g, '')))).join('\n\n');
    navigator.clipboard.writeText(`${me.q('.title b').textContent}\n\n${text}`).then(() => toast('已复制'));
  };
  me.q('[data-a=redo]').onclick = async () => {
    if (!(await confirmBox({ title: '重新回顾一次？', message: '现在这份回顾和聊天记录会被新的替换。', okText: '重新回顾' })) || cur !== me) return;
    await window.mag.ai.clear(me.root, me.id);
    openRecall(me.host, spec);
  };
  me.q('[data-a=reveal]').onclick = () => {
    const it = slot(me, me.hero)?.item;
    closeRecall();
    if (it) me.host.reveal(it.id);
  };
  const open = () => {
    const it = slot(me, me.hero)?.item;
    if (it) me.host.show(it.id, me.slots.filter((s) => s.item).map((s) => s.item.id));
  };
  me.q('[data-a=open]').onclick = open;
  me.q('.rc-hero').onclick = open;
  me.q('.rc-scroll').onscroll = () => follow(me);
  me.q('.rc-story').onclick = (e) => {
    const n = +e.target.closest('[data-n]')?.dataset.n;
    if (n) setHero(me, n);
  };
  const ta = me.q('textarea');
  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(140, ta.scrollHeight)}px`;
  };
  const submit = () => {
    if (me.stream) return window.mag.ai.stop(me.root, me.id);
    if (!ta.value.trim()) return;
    if (say(me, ta.value.trim())) {
      ta.value = '';
      grow();
    }
  };
  ta.oninput = grow;
  ta.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (!me.stream) submit();
  };
  me.q('.ai-send').onclick = submit;
  me.q('.ai-chips').innerHTML = CHIPS[spec.type].map((t) => `<button class="ai-chip">${esc(t)}</button>`).join('');
  me.q('.ai-chips').querySelectorAll('button').forEach((b) => (b.onclick = () => say(me, b.textContent)));
}

export function openRecall(host, spec) {
  const me = mount(host);
  openStory(me, spec);
  begin(me);
}

const slot = (me, n) => me.slots[n - 1];
const albumOf = (p) => (/^\d{4} 年 \d+ 月$/.test(p.album) ? '' : p.album); // 苹果设备的“相册”就是月份，和日期重复

// 这次回顾覆盖的照片（范围跟着当前选择走）
function pool(me) {
  const { spec, host } = me;
  if (spec.type === 'card') return [spec.item];
  if (spec.type === 'day') return host.days().get(spec.key) || [];
  if (spec.type === 'month') return host.photos().filter((p) => p.day && monthOf(p.day) === spec.key);
  return sameDay(host.days()).flatMap((d) => host.days().get(d));
}

// 编号只含字母数字和 - _，直接当文件名用
function idOf(host, spec) {
  if (spec.type === 'card') return `card_${printOf(spec.item)}`;
  return `${spec.type}_${spec.key}_${host.scope().key}`;
}

function titles(me) {
  const { spec, scope } = me;
  const n = pool(me).length;
  if (spec.type === 'card') {
    const p = spec.item;
    return { title: dayLabel(p.day), sub: [ago(p.day), p.t ? clock(p.t) : '', albumOf(p)].filter(Boolean).join(' · ') };
  }
  const sub = `${scope.label} · ${fmtNum(n)} 张照片`;
  if (spec.type === 'day') return { title: dayLabel(spec.key), sub: `${ago(spec.key)} · ${sub}` };
  if (spec.type === 'month') return { title: monthLabel(spec.key), sub };
  return { title: `往年的 ${+spec.key.slice(0, 2)} 月 ${+spec.key.slice(3)} 日`, sub };
}

// ---------- 开始 / 接着看 ----------
async function begin(me) {
  setSlots(me, []);
  const record = await window.mag.ai.record(me.root, me.id);
  if (cur !== me) return;
  if (record.meta && (record.turn != null || record.messages.some((m) => m.role === 'assistant'))) {
    // 以前回顾过：按指纹把当时的照片找回来
    const byPrint = new Map(me.host.all().map((p) => [printOf(p), p]));
    setSlots(me, record.meta.photos.map((p) => byPrint.get(p) || null));
    me.messages = record.messages;
    if (record.turn != null) me.stream = { text: record.turn };
    render(me);
    follow(me);
    load(me);
    return;
  }
  const photos = pick(pool(me), LIMIT[me.spec.type]);
  setSlots(me, photos);
  me.stream = { text: '', phase: 'photos', done: 0 };
  render(me);
  if (!aiStatus?.ok) aiStatus = await window.mag.ai.status();
  if (cur !== me) return;
  if (aiStatus.ok) return start(me);
  me.stream = null;
  render(me);
  load(me);
}

async function start(me) {
  me.error = null;
  me.stream = { text: '', phase: 'photos', done: 0 };
  render(me);
  slideshow(me);
  await load(me, () => {
    if (me.stream) me.stream.done++;
    renderWait(me);
  });
  if (cur !== me) return; // 照片还没取完就关掉了：不发给 AI
  if (!me.slots.some((s) => s.data)) {
    me.stream = null;
    me.error = '这些照片现在读不出来。请确认手机还连着、没有锁屏，再试一次。';
    return render(me);
  }
  const scope = me.scope.key;
  await send(me, opening(me), 'start', { type: me.spec.type, key: me.spec.key || me.spec.item.day, scope, photos: me.slots.map((s) => printOf(s.item)) });
}

function say(me, text) {
  if (me.stream) {
    toast('上一段还没讲完');
    return false;
  }
  if (!me.messages.length) return false;
  me.error = null;
  me.messages = [...me.messages, { role: 'user', text }];
  me.stream = { text: '' };
  render(me);
  const bubbles = me.el.querySelectorAll('.ai-msg.me');
  bubbles[bubbles.length - 1]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  send(me, text);
  return true;
}

async function send(me, text, preset, meta) {
  try {
    // 进程还活着就不用重发照片；重开应用后接着聊，要把当时的照片再带上
    const need = await window.mag.ai.needsImage(me.root, me.id);
    if (need) await me.loaded;
    if (cur !== me) return;
    const images = need ? me.slots.filter((s) => s.data).map((s) => ({ label: labelOf(me, s), type: 'image/jpeg', data: s.data })) : null;
    if (me.stream) me.stream.phase = null;
    renderWait(me);
    const r = await window.mag.ai.ask({ root: me.root, id: me.id, text, preset, images, context: need ? contextOf(me) : null, meta });
    if (r?.messages && me.stream) me.messages = r.messages;
  } catch (e) {
    me.stream = null;
    if (me.messages[me.messages.length - 1]?.role === 'user') me.messages = me.messages.slice(0, -1);
    me.error = cleanErr(e);
    if (cur === me) render(me);
  }
}

window.mag.ai.onEvent((ev) => {
  if (String(ev.root).startsWith('phone:') && ev.kind === 'done') bus.emit('recall:saved');
  const me = cur;
  if (!me || ev.root !== me.root || ev.id !== me.id) return;
  if (ev.kind === 'start') me.messages = ev.messages;
  else if (ev.kind === 'thinking') me.stream && (me.stream.thinking = true);
  else if (ev.kind === 'delta') {
    me.stream = me.stream || { text: '' };
    me.stream.text += ev.text;
    return renderStream(me);
  } else {
    me.messages = ev.messages;
    me.stream = null;
    if (ev.kind === 'error' && ev.error !== '已停止') me.error = ev.error;
  }
  render(me);
});

// ---------- 说给 AI 听的 ----------
function labelOf(me, s) {
  const p = s.item;
  const when = p.t ? `${dayLabel(p.day)} ${clock(p.t)}` : '拍摄时间未知';
  return `[[${s.n}]] ${when.replace(/^(今天|昨天) /, `${p.day} `)}${albumOf(p) ? ` · 相册：${p.album}` : ''}${p.camera ? '' : '（不是相机拍的，可能是截图或存下来的图）'}`;
}

function contextOf(me) {
  const list = [...pool(me)].filter((p) => p.t).sort((a, b) => a.t - b.t);
  const today = `今天是 ${dayKey(Date.now())}。`;
  if (me.spec.type === 'card') {
    const p = me.spec.item;
    const day = [...(me.host.days().get(p.day) || [])].sort((a, b) => a.t - b.t);
    if (day.length < 2) return p.day ? `${today}照片拍于${ago(p.day)}。` : today;
    return `${today}照片拍于${ago(p.day)}，那天手机里一共有 ${day.length} 张，从 ${clock(day[0].t)} 到 ${clock(day[day.length - 1].t)}，这是第 ${day.findIndex((x) => x.id === p.id) + 1} 张。`;
  }
  if (!list.length) return today;
  const seen = me.slots.filter((s) => s.data).length;
  let text = `${today}这段时间一共有 ${list.length} 张照片${seen < list.length ? `，上面是从中挑出来的 ${seen} 张` : ''}。`;
  if (me.spec.type === 'day') text += `最早 ${clock(list[0].t)}，最晚 ${clock(list[list.length - 1].t)}。`;
  else {
    const days = new Map();
    for (const p of list) days.set(p.day, (days.get(p.day) || 0) + 1);
    text += `每天的张数：${[...days].map(([d, n]) => `${d} ${n} 张`).join('，')}。`;
  }
  return text;
}

function opening(me) {
  const title = '第一行写一个标题，格式是“# 标题”，12 个字以内，取自照片里具体的东西，不要写日期。然后空一行开始讲。';
  if (me.spec.type === 'card') {
    return `我从手机里随机抽到了这张照片。陪我看看它，回到按下快门的那一刻。
${title}
正文 200～350 字，分三四个短段：先讲画面里最先抓住你的地方；再从光线、天气、物件和取景的角度，推想当时是什么时候、什么气氛，拍的人大概为什么想留下它；还可以指出一个容易被忽略的小细节。这次不用写照片编号。
最后问我一个小问题。`;
  }
  if (me.spec.type === 'day') {
    return `陪我回顾${dateOf(me.spec.key).getFullYear()}年${+me.spec.key.slice(5, 7)}月${+me.spec.key.slice(8)}日这一天。
${title}
正文 300～550 字，按时间顺序讲这一天是怎么过的：从哪里开始，中间有什么起伏，怎么收尾，当时大概是什么心情。挑有话可说的照片讲，相似的几张合在一起说，不用每张都提。讲到的照片都要写上编号。
最后问我一个小问题。`;
  }
  if (me.spec.type === 'month') {
    return `陪我回顾${monthLabel(me.spec.key)}。
${title}
正文 500～900 字，按时间分成两到四段，每段用“### 小标题”开头（小标题也取自具体的画面）。讲这个月大概在忙什么、去了哪些样子的地方、哪几天特别热闹或安静，心情有什么变化。讲到的照片都要写上编号。
最后用一两句话说说这个月的底色，再问我一个小问题。`;
  }
  return `今天是${+me.spec.key.slice(0, 2)}月${+me.spec.key.slice(3)}日。这些是往年同一天拍的照片，陪我一年一年看过去。
${title}
正文 300～600 字，每一年用“### 年份”开头，讲那年的今天在做什么、是什么气氛。年份之间如果有呼应或变化，就指出来。讲到的照片都要写上编号。
最后问我一个小问题。`;
}

// ---------- 照片 ----------
function setSlots(me, photos) {
  me.slots = photos.map((item, i) => ({ n: i + 1, item }));
  me.hero = me.fig = 0;
  me.loaded = null;
  const strip = me.q('.rc-strip');
  strip.replaceChildren(...me.slots.map((s) => {
    const b = h(`<button data-n="${s.n}" class="${s.item ? '' : 'gone'}" title="${s.item ? esc(`${dayLabel(s.item.day)} ${clock(s.item.t)}`) : '这张照片已经不在手机里了'}"><img alt=""></button>`);
    if (s.item) me.host.thumb(s.item.id).then((url) => (b.firstChild.src = url), () => {});
    b.onclick = () => setHero(me, s.n);
    return b;
  }));
  strip.classList.toggle('hidden', me.slots.length < 2);
  const first = me.slots.find((s) => s.item);
  if (first) setHero(me, first.n);
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode'));
    img.src = url;
  });
}

// 缩小成 JPEG：既发给 AI，也在回顾里显示（自己留一份，不占手机页的缓存，设备断开后还能看）
async function shrink(me, s) {
  if (s.data) return;
  const max = SIDE[me.spec.type] || 1280;
  for (const get of [me.host.large, me.host.thumb]) {
    try {
      const img = await loadImage(await get(s.item.id));
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
      if (!blob || cur !== me) return;
      s.data = new Uint8Array(await blob.arrayBuffer());
      s.url = URL.createObjectURL(blob);
      return;
    } catch {}
  }
}

function load(me, tick) {
  me.loaded = (async () => {
    const queue = me.slots.filter((s) => s.item);
    const work = async () => {
      while (queue.length && cur === me) {
        const s = queue.shift();
        await shrink(me, s);
        if (cur !== me) return;
        if (s.url) {
          me.el.querySelectorAll(`.rc-fig[data-n="${s.n}"] img`).forEach((img) => (img.src = s.url));
          if (me.hero === s.n) paintHero(me);
        }
        tick?.();
      }
    };
    await Promise.all([work(), work(), work()]);
  })();
  return me.loaded;
}

function setHero(me, n) {
  const s = slot(me, n);
  if (!s?.item || me.hero === n) return;
  me.hero = n;
  me.el.querySelectorAll('.rc-strip button').forEach((b) => b.classList.toggle('on', +b.dataset.n === n));
  me.q('.rc-strip .on')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  const p = s.item;
  me.q('.rc-cap b').textContent = me.spec.type === 'day' ? clock(p.t) : [dayLabel(p.day).replace(/ .*/, ''), clock(p.t)].join(' ');
  me.q('.rc-cap span').textContent = me.slots.length > 1 ? `${n} / ${me.slots.length}` : p.live ? '实况照片' : '';
  paintHero(me);
}

// 两层图片交替淡入；大图没到之前先用缩略图垫着
async function paintHero(me) {
  const s = slot(me, me.hero);
  const box = me.q('.rc-hero');
  box.classList.toggle('waiting', !s.url);
  const url = s.url || (await me.host.thumb(s.item.id).catch(() => ''));
  if (!url || cur !== me || slot(me, me.hero) !== s || (s.url && url !== s.url)) return;
  const a = box.querySelector('img.on') || box.querySelector('.b');
  if (a.getAttribute('src') === url) return;
  const next = [...box.querySelectorAll('img')].find((i) => i !== a);
  next.src = url;
  await next.decode().catch(() => {});
  if (cur !== me || slot(me, me.hero) !== s || next.getAttribute('src') !== url) return;
  a.classList.remove('on');
  next.classList.add('on');
}

function step(me, d) {
  const have = me.slots.filter((s) => s.item);
  const i = have.findIndex((s) => s.n === me.hero);
  if (have.length) setHero(me, have[(i + d + have.length) % have.length].n);
}

// 等 AI 开口的时候，左边自己放幻灯片
function slideshow(me) {
  clearInterval(me.slide);
  if (me.slots.length < 2) return;
  me.slide = setInterval(() => {
    if (cur !== me || !me.stream || me.stream.text) return clearInterval(me.slide);
    if (!isViewerOpen()) step(me, 1);
  }, 3200);
}

// 文字里最后一张滚进视野的照片，就是左边该放的那张
function follow(me) {
  const box = me.q('.rc-scroll');
  const line = box.getBoundingClientRect().top + box.clientHeight * 0.72;
  let n = 0;
  for (const f of me.el.querySelectorAll('.rc-fig')) if (f.getBoundingClientRect().top < line) n = +f.dataset.n;
  if (!n) n = +(me.q('.rc-fig')?.dataset.n || 0);
  if (n && n !== me.fig) {
    me.fig = n;
    setHero(me, n);
  }
}

// ---------- 故事 ----------
// [[3]] 单独成行 → 插入照片；夹在句子里 → 一个可点的小编号
function blockHtml(me, text) {
  const src = text.replace(/\[\[(\d+)\]\]/g, '\uE000$1\uE001');
  const fig = (n) => {
    const s = slot(me, n);
    return s?.item ? `<button class="rc-fig" data-n="${n}"><img ${s.url ? `src="${esc(s.url)}"` : ''} alt=""><span>${esc(me.spec.type === 'day' ? clock(s.item.t) : dayLabel(s.item.day).replace(/ .*/, ''))}</span></button>` : '';
  };
  return md(src)
    .replace(/<p>((?:\s|<br>|[,，、]|\uE000\d+\uE001)+)<\/p>/g, (all, inner) => {
      const list = [...inner.matchAll(/\uE000(\d+)\uE001/g)].map((m) => fig(+m[1])).join('');
      return list ? `<div class="rc-figs">${list}</div>` : inner.includes('\uE000') ? '' : all;
    })
    .replace(/\uE000(\d+)\uE001/g, (_, n) => (slot(me, +n)?.item ? `<button class="rc-ref" data-n="${n}">图 ${n}</button>` : ''));
}

// 按空行切成块，只重画变了的块：流式输出时前面的照片不会跟着闪
function paint(me, el, text, live) {
  let src = String(text);
  if (live) src = src.replace(/\[{1,2}[\d\]]*$/, (s) => (/^\[\[\d+\]\]$/.test(s) ? s : '')); // 编号还没写完，先不显示
  const parts = src.replace(/^[ \t]*((?:\[\[\d+\]\][ \t,，、]*)+)$/gm, '\n$1\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  parts.forEach((p, i) => {
    let b = el.children[i];
    if (!b) b = el.appendChild(document.createElement('div'));
    if (b.src === p) return;
    b.src = p;
    const title = i === 0 && /^#\s+(.+)$/.exec(p);
    b.className = title ? 'rc-title' : 'md';
    if (title) b.textContent = title[1].replace(/[*_`]/g, '');
    else b.innerHTML = blockHtml(me, p);
  });
  while (el.children.length > parts.length) el.lastChild.remove();
}

function render(me) {
  const box = me.q('.rc-story');
  const top = me.q('.rc-scroll').scrollTop;
  const first = me.messages.length > 1 || me.stream?.text;
  me.q('.ai-foot').classList.toggle('hidden', !me.messages.some((m) => m.role === 'assistant') && !me.stream);
  me.q('.ai-chips').classList.toggle('hidden', !!me.stream || !first);
  me.q('.ai-input').classList.toggle('busy', !!me.stream);
  const btn = me.q('.ai-send');
  btn.innerHTML = icon(me.stream ? 'square' : 'arrowUp');
  btn.classList.toggle('stop', !!me.stream);
  btn.title = me.stream ? '停止' : '发送';
  btn.disabled = me.stream?.phase === 'photos';
  for (const a of ['copy', 'redo']) me.q(`[data-a=${a}]`).classList.toggle('hidden', !!me.stream || me.messages.length < 2);

  // 消息只增不改：已经画好的留着，正在写的那条写完后原地变成正式的
  const want = me.messages.slice(1).map((m) => ({ role: m.role, text: m.text }));
  if (me.stream?.text) want.push({ role: 'assistant', text: me.stream.text, live: true });
  box.querySelectorAll(':scope > :not(.ai-msg)').forEach((n) => n.remove());
  want.forEach((m, i) => {
    let el = box.children[i];
    const cls = m.role === 'user' ? 'me' : 'bot';
    if (!el || !el.classList.contains(cls)) {
      const fresh = h(m.role === 'user' ? '<div class="ai-msg me"><div class="bubble"></div></div>' : '<div class="ai-msg bot"><div class="rc-text"></div></div>');
      if (el) el.replaceWith(fresh);
      else box.appendChild(fresh);
      el = fresh;
    }
    if (m.role === 'user') el.firstChild.textContent = m.text;
    else paint(me, el.firstChild, m.text, m.live);
    el.classList.toggle('streaming', !!m.live);
  });
  while (box.children.length > want.length) box.lastChild.remove();

  if (aiStatus && !aiStatus.ok) {
    const card = h(`<div>${setupCard(aiStatus)}</div>`);
    card.querySelector('[data-a=recheck]').onclick = async (e) => {
      e.currentTarget.disabled = true;
      aiStatus = await window.mag.ai.status();
      if (cur !== me) return;
      if (aiStatus.ok) begin(me);
      else render(me);
    };
    card.querySelector('[data-a=link]').onclick = () => window.mag.app.openExternal('https://docs.claude.com/en/docs/claude-code/setup');
    box.appendChild(card);
  } else if (me.stream && !me.stream.text) {
    box.appendChild(h('<div class="rc-waitline"></div>'));
    renderWait(me);
  } else if (me.error) {
    box.appendChild(h(errorHtml(me.error)));
    if (!me.messages.length) {
      const b = h('<button class="btn rc-retry">再试一次</button>');
      b.onclick = () => start(me);
      box.appendChild(b);
    }
  } else if (!me.stream && !me.messages.length) {
    const b = h('<button class="btn btn-primary rc-retry">开始回顾</button>'); // 开头就按了停止
    b.onclick = () => start(me);
    box.appendChild(b);
  }
  const sc = me.q('.rc-scroll');
  if (sc.scrollTop !== top) sc.scrollTop = top; // 没变就别写：会打断正在进行的平滑滚动
}

function renderWait(me) {
  const el = me.q('.rc-waitline');
  if (!el || !me.stream) return;
  const s = me.stream;
  const n = me.slots.filter((x) => x.item).length;
  const text = me.messages.length > 1 ? '正在想…' : s.phase === 'photos' ? (n > 1 ? `正在从手机取照片 ${Math.min(s.done + 1, n)} / ${n}` : '正在从手机取照片…') : s.thinking ? '正在一张张看，慢慢想…' : '正在看照片…';
  if (!el.firstChild) el.innerHTML = '<div class="ai-wait"><i></i><i></i><i></i><span></span></div>';
  el.querySelector('span').textContent = text;
}

let raf = 0;
function renderStream(me) {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (cur !== me || !me.stream) return;
    const el = me.q('.ai-msg.streaming .rc-text');
    if (el) paint(me, el, me.stream.text, true);
    else render(me);
    follow(me);
  });
}

// ---------- 抽卡 ----------
const RECENT = 'magpie-drawn';
function recent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT)) || [];
  } catch {
    return [];
  }
}

export function openDraw(host) {
  const me = mount(host);
  me.q('.title b').textContent = '抽一张老照片';
  me.q('.recall-body').replaceChildren(h(`<div class="draw">
    <div class="draw-top"><h2>凭感觉挑一张</h2><div class="seg"></div></div>
    <div class="draw-cards"></div>
    <div class="draw-foot"><span></span><button class="btn btn-sm" data-a="shuffle">${icon('shuffle')}换三张</button></div>
    <div class="draw-past hidden"><b>抽过的</b><div></div></div>
  </div>`));
  const seg = me.q('.draw .seg');
  const scope = () => {
    const s = host.scope();
    seg.innerHTML = s.options.map((o) => `<button data-k="${esc(o.key)}" class="${o.key === s.key ? 'active' : ''}" ${o.count ? '' : 'disabled'}>${esc(o.label)}</button>`).join('');
    seg.querySelectorAll('button').forEach((b) => (b.onclick = () => {
      if (me.locked) return;
      host.setScope(b.dataset.k);
      scope();
      hand();
    }));
    me.q('.draw-foot span').textContent = `从${s.label}的 ${fmtNum(host.photos().length)} 张里抽`;
  };
  const hand = () => {
    if (me.locked) return;
    const box = me.q('.draw-cards');
    const cards = deal(host.photos(), 3, new Set(recent()));
    box.replaceChildren(...cards.map((p, i) => {
      const c = h(`<button class="card3" style="--i:${i}" aria-label="第 ${i + 1} 张卡"><span class="turn"><span class="back">${icon('logo')}</span><span class="face"><img alt=""><span class="cap"><b></b><small></small></span></span></span></button>`);
      c.onclick = () => flip(me, c, p);
      return c;
    }));
    if (!cards.length) box.innerHTML = '<p class="muted">这里还没有照片，换个范围试试。</p>';
  };
  me.q('[data-a=shuffle]').onclick = hand;
  scope();
  hand();
  past(me);
}

async function flip(me, card, p) {
  if (me.locked) return;
  me.locked = true;
  me.q('.draw').classList.add('locked');
  card.classList.add('chosen', 'loading');
  localStorage.setItem(RECENT, JSON.stringify([printOf(p), ...recent().filter((x) => x !== printOf(p))].slice(0, 80)));
  card.querySelector('.cap b').textContent = dayLabel(p.day).replace(/ .*/, '');
  card.querySelector('.cap small').textContent = ago(p.day);
  const img = card.querySelector('img');
  // 先用缩略图翻开；大图几秒内能到就直接用大图
  const large = me.host.large(p.id).catch(() => null);
  const wait = new Promise((r) => setTimeout(r, 2500));
  const src = (await Promise.race([large, wait])) || (await me.host.thumb(p.id).catch(() => ''));
  if (cur !== me) return;
  if (src) {
    img.src = src;
    await img.decode().catch(() => {});
  }
  if (cur !== me) return;
  card.classList.remove('loading');
  card.classList.add('flipped');
  await new Promise((r) => setTimeout(r, 1900));
  if (cur !== me) return;
  me.locked = false;
  openStory(me, { type: 'card', item: p });
  begin(me);
}

// 抽过的卡：点开接着看当时的故事
async function past(me) {
  const list = (await window.mag.ai.list(me.host.root()).catch(() => [])).filter((r) => r.meta?.type === 'card');
  if (cur !== me || !list.length || !me.q('.draw-past')) return;
  const byPrint = new Map(me.host.all().map((p) => [printOf(p), p]));
  const cards = list.map((r) => ({ ...r, item: byPrint.get(r.meta.photos[0]) })).filter((r) => r.item).slice(0, 12);
  if (!cards.length) return;
  me.q('.draw-past').classList.remove('hidden');
  me.q('.draw-past div').replaceChildren(...cards.map((r) => {
    const b = h(`<button title="${esc(r.title)}"><img alt=""><span>${esc(r.title || dayLabel(r.item.day))}</span></button>`);
    me.host.thumb(r.item.id).then((url) => (b.firstChild.src = url), () => {});
    b.onclick = () => !me.locked && openRecall(me.host, { type: 'card', item: r.item });
    return b;
  }));
}
