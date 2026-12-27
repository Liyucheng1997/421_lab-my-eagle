import { h, bus, fmtNum, fmtSize, isMac, modKey, FILE_MANAGER } from './util.js';
import { icon } from './icons.js';
import { state, setSection, folderPath } from './store.js';
import { confirmBox, contextMenu, modal, toast, isModalOpen } from './ui.js';
import { cleanErr } from './pages.js';
import { openViewer, closeViewer, isViewerOpen } from './viewer.js';
import { peekImage, hidePeek } from './peek.js';
import { annotate, sections, groupByDay, dayLabel, monthLabel, hash, clock, isVideo } from './moments.js';
import { createRail } from './rail.js';
import { openRecall, openDraw, isRecallOpen } from './recall.js';

const CAMERA = '\u0001camera'; // 相册下拉框里“相机相册”这一项的值，不会和真相册重名
const VIDEO = '\u0001video'; // “视频”这一项
const PICK = '\u0001pick', LAST = '\u0001last'; // 保存位置里的“选择文件夹”和“上次的文件夹”
const HEAD = 44; // 日期标题的高度
const BIG = 24 << 20; // 比这大的单个文件（多半是视频）拖动时等不及读完

const error = e => toast(cleanErr(e), 'error', 4800);
const url = bytes => URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));

// kind 'phone': Android over Wi-Fi (QR pairing). kind 'usb': iPhone / iPad by cable, shown while plugged in.
export function initPhone(app, kind = 'phone') {
  const usb = kind === 'usb';
  const api = usb ? window.mag.usb : window.mag.phone;
  const nav = app.querySelector(usb ? '.usb-nav' : '.phone-nav');
  const welcome = usb ? `<div class="ph-box">
        <h2>用数据线连接 iPhone / iPad</h2>
        <p>插上数据线，解锁设备，在弹窗里点「信任」。${isMac ? '' : '<br>电脑需要先从 Microsoft Store 安装 Apple Devices（或 iTunes）。'}</p>
        <p class="ph-hint">正在等待设备…</p>
      </div>` : `<div class="ph-box">
        <h2>无线连接手机</h2>
        <p>手机和电脑接入同一局域网，打开安卓端 Magpie 扫码。<br>iPhone / iPad 不用扫码：插上数据线，解锁并点「信任」，左边会自动出现。</p>
        <div class="ph-code"></div>
        <select aria-label="电脑网络接口"></select>
        <p class="ph-hint"></p>
        <button class="btn btn-primary" data-action="pair">生成二维码</button>
      </div>`;
  const panel = h(`<section class="phone hidden">
    <header class="drag"><b>手机互联</b><span></span><i></i>
      <button class="icon-btn" data-action="rail" title="日历和回顾">${icon('calendar')}</button>
      <button class="icon-btn" data-action="refresh" title="刷新相册">${icon('refresh')}</button>
      <button class="btn" data-action="forget">断开并忘记</button>
    </header>
    <div class="ph-welcome">${welcome}</div>
    <div class="ph-online">
      <div class="ph-tools">
        <select aria-label="相册"></select>
        <input class="input" type="search" placeholder="搜索名称">
        <div class="seg ph-mode"><button data-m="day" title="按拍摄日期分组">按天</button><button data-m="month" title="按拍摄月份分组">按月</button><button data-m="none" title="不分组">平铺</button></div>
        <i></i><button class="btn" data-action="all">全选</button>
        <button class="btn btn-primary" data-action="copy">复制到…</button>
        <button class="btn" data-action="move">移动到…</button>
        <button class="btn btn-danger" data-action="trash">从手机删除</button>
      </div>
      <div class="ph-main"><div class="ph-scroll"><div class="ph-sticky"></div><div class="ph-cards"></div><div class="ph-empty"></div></div></div>
      <div class="ph-foot"><span></span><i></i><span>双击预览 · ${isMac ? '⌘C' : 'Ctrl+C'} 复制 · 可直接拖到左侧文件夹、电脑文件夹或其他应用</span></div>
    </div>
  </section>`);
  app.appendChild(panel);
  const el = s => panel.querySelector(s);
  const action = s => el('[data-action="' + s + '"]');
  const net = el('.ph-welcome select'), album = el('.ph-tools select'), search = el('input');
  const scroll = el('.ph-scroll'), cards = el('.ph-cards'), hint = el('.ph-hint');
  const active = () => state.section === kind;
  const selection = new Set(), cache = new Map(), loading = new Set();
  const wanted = new Map(); // id → 等缩略图的人（日历封面、回顾、抽卡）；看得见的照片优先，这些排在后面
  const sticky = el('.ph-sticky'), main = el('.ph-main');
  let mode = localStorage.getItem('magpie-phone-mode') || 'day';
  let shots = [], shotDays = new Map(); // 范围里的照片，不含视频：回顾和抽卡只看照片
  let days = new Map(), scoped = [], blocks = [], columns = 0, cell = 0, total = 0, held = -1;
  let status = {}, items = [], view = [], anchor = null, busy = false, progress = '', indexed = false;
  let generation = 0, expiry, version = 0, pairing = false, problem = '', byId = new Map();
  const big = new Map(); // id → blob URL of the large preview, shared by hover preview and viewer
  const orig = new Map(); // id → blob URL of the full-resolution original, for the viewer (a few only: they are big)

  function resetPair() {
    if (usb) return;
    clearInterval(expiry);
    el('.ph-code').replaceChildren();
    action('pair').textContent = '生成二维码';
    hint.textContent = status.remembered ? '已记住这台手机，打开手机端即可重连。' : '只向自己的手机展示二维码。';
  }
  async function pair() {
    if (pairing || !active() || status.connected) return;
    if (!net.value) { hint.textContent = '没有可用的局域网，请先连接网络。'; return; }
    pairing = true;
    const turn = ++version;
    net.disabled = true;
    resetPair();
    hint.textContent = '正在准备加密连接…';
    try {
      const result = await api.pair(net.value);
      if (turn !== version || !active() || status.connected) return;
      const image = new Image();
      image.src = result.qr;
      image.alt = 'Magpie 一次性配对码';
      el('.ph-code').replaceChildren(image);
      action('pair').textContent = '刷新二维码';
      const tick = () => {
        const left = Math.ceil((result.expires - Date.now()) / 1000);
        if (left <= 0) {
          resetPair();
          hint.textContent = '二维码已过期，请重新生成。';
          api.cancel();
        } else hint.textContent = '仅供本人扫码 · ' + left + ' 秒后失效';
      };
      expiry = setInterval(tick, 1000);
      tick();
    } catch (e) { hint.textContent = cleanErr(e); }
    finally { pairing = false; net.disabled = false; }
  }

  function showStatus(s) {
    status = s;
    nav.querySelector('.label').textContent = s.name || '手机互联';
    nav.querySelector('.count').textContent = s.connected ? fmtNum(items.length) : s.remembered ? '离线' : '＋';
    nav.classList.toggle('online', !!s.connected);
    if (usb) nav.classList.toggle('hidden', !s.connected);
    el('header b').textContent = s.name || '手机互联';
    el('header span').textContent = s.connected ? (usb ? '已连接 · 数据线' : s.limited ? '已连接 · 部分照片' : '已连接') : '未连接';
    el('header span').classList.toggle('offline', !s.connected);
    el('.ph-welcome').classList.toggle('hidden', !!s.connected);
    el('.ph-online').classList.toggle('hidden', !s.connected);
    action('refresh').hidden = !s.connected;
    action('forget').classList.toggle('hidden', !s.remembered);
    if (s.connected) resetPair();
    else {
      generation++;
      if (active() && isViewerOpen()) closeViewer();
      hidePeek();
      for (const map of [big, orig]) {
        for (const value of map.values()) value.then(u => URL.revokeObjectURL(u), () => {});
        map.clear();
      }
      for (const value of cache.values()) URL.revokeObjectURL(value);
      cache.clear();
      for (const w of wanted.values()) w.reject(Error('设备已断开'));
      wanted.clear();
      selection.clear();
      indexed = false;
      items = scoped = [];
      days = new Map();
      search.value = '';
      problem = '';
      album.replaceChildren();
      if (!pairing) resetPair();
    }
    filter();
  }
  function index(next) {
    indexed = true;
    byId = new Map(next.map(i => [i.id, i]));
    if (next.length) problem = '';
    items = annotate(next, usb || status.platform === 'ios');
    nav.querySelector('.count').textContent = fmtNum(next.length);
    // 第一次读到相册时，用上次选的范围
    const previous = album.options.length ? album.value : localStorage.getItem('magpie-phone-scope') === 'camera' ? CAMERA : '';
    const albums = [...new Set(items.map(i => i.album))];
    const camera = new Option('相机相册', CAMERA);
    camera.disabled = !items.some(i => i.camera);
    const clips = items.some(isVideo) ? [new Option('视频', VIDEO)] : [];
    album.replaceChildren(new Option(clips.length ? '全部照片和视频' : '全部照片', ''), camera, ...clips, ...albums.map(a => new Option(a, a)));
    if (albums.includes(previous) || (previous === CAMERA && !camera.disabled) || (previous === VIDEO && clips.length)) album.value = previous;
    rescope();
  }
  const inScope = i => !album.value || (album.value === CAMERA ? i.camera : album.value === VIDEO ? isVideo(i) : album.value === i.album);
  function rescope(reset = false) {
    scoped = items.filter(inScope);
    days = groupByDay(scoped);
    shots = scoped.filter(i => !isVideo(i));
    shotDays = shots.length === scoped.length ? days : groupByDay(shots);
    filter(reset);
    if (active()) rail.update(days);
  }
  const amount = list => { // “12 张照片 · 3 段视频”
    const clips = list.filter(isVideo).length;
    return [list.length > clips || !clips ? fmtNum(list.length - clips) + ' 张照片' : '', clips ? fmtNum(clips) + ' 段视频' : ''].filter(Boolean).join(' · ');
  };
  function filter(reset = false) {
    const term = search.value.toLowerCase().trim();
    view = term ? scoped.filter(i => i.name.toLowerCase().includes(term)) : scoped;
    blocks = sections(view, mode);
    columns = 0; // 重新排版
    const valid = new Set(view.map(i => i.id));
    for (const id of selection) if (!valid.has(id)) selection.delete(id);
    if (reset) scroll.scrollTop = 0;
    el('.ph-empty').textContent = view.length ? '' : problem || (indexed ? '没有符合条件的照片' : usb ? '正在读取设备相册…' : '正在读取手机相册…');
    cards.replaceChildren();
    draw();
    controls();
  }
  function controls() {
    el('.ph-foot span').textContent = progress || amount(view) + ' · 已选 ' + fmtNum(selection.size) + ' 项' +
      (status.connected && !status.canVideo && !usb ? ' · 手机端版本过旧，看不到视频，请更新手机端' : '') +
      (status.connected && !status.canTrash && !usb ? ' · 手机端版本过旧，不能移动和删除，请更新手机端' : '');
    for (const op of ['copy', 'move', 'trash']) {
      const node = action(op);
      node.disabled = busy || !selection.size || (op !== 'copy' && !status.canTrash);
      node.title = op === 'copy' ? '' : !status.canTrash ? usb ? '这台设备只能复制，不能移动和删除' : '手机端版本过旧，不支持删除。请安装新版 Magpie 手机互联' :
        !selection.size ? '先选择照片' : status.permanent ? '删除后无法恢复' : '';
    }
    action('trash').textContent = usb ? '从设备删除' : status.permanent ? '从手机永久删除' : '从手机删除';
    action('forget').disabled = busy;
    action('all').textContent = selection.size && selection.size === view.length ? '取消全选' : '全选';
    for (const node of cards.querySelectorAll('.ph-photo')) node.classList.toggle('chosen', selection.has(node.dataset.id));
  }
  function cached(id) {
    const value = cache.get(id);
    if (value) { cache.delete(id); cache.set(id, value); } // 最近用过的留得久
    return value;
  }
  function load(id) {
    loading.add(id);
    const gen = generation;
    api.preview(id, false).then(bytes => {
      if (gen !== generation) return;
      cache.set(id, url(bytes));
      wanted.get(id)?.resolve(cache.get(id));
      if (cache.size > 500) {
        const first = cache.keys().next().value;
        URL.revokeObjectURL(cache.get(first));
        cache.delete(first);
      }
    }).catch(e => {
      if (gen !== generation) return;
      const node = [...cards.querySelectorAll('.ph-photo')].find(n => n.dataset.id === id);
      if (node) { node.classList.add('failed'); node.querySelector('img').alt = '无法预览'; }
      wanted.get(id)?.reject(e);
    }).finally(() => {
      loading.delete(id);
      if (gen === generation) wanted.delete(id);
      loadVisible();
    });
  }
  function loadVisible() {
    if (!status.connected) return;
    if (active()) for (const node of cards.querySelectorAll('.ph-photo')) {
      const id = node.dataset.id, img = node.querySelector('img');
      if (img.src || node.classList.contains('failed')) continue;
      const src = cached(id);
      if (src) img.src = src;
      else if (loading.size < 4 && !loading.has(id)) load(id);
    }
    for (const id of wanted.keys()) {
      if (loading.size >= 4) break;
      if (!loading.has(id)) load(id);
    }
  }
  function thumb(id) {
    const src = cached(id);
    if (src) return Promise.resolve(src);
    if (!status.connected) return Promise.reject(Error('设备已断开'));
    if (!wanted.has(id)) {
      const w = {};
      w.promise = new Promise((resolve, reject) => { w.resolve = resolve; w.reject = reject; });
      w.promise.catch(() => {});
      wanted.set(id, w);
      loadVisible();
    }
    return wanted.get(id)?.promise || Promise.reject(Error('无法预览'));
  }
  // 每一组的位置：标题 + 若干行。只在内容、分组或宽度变化时重算
  function arrange() {
    const next = Math.max(2, Math.floor(scroll.clientWidth / 172));
    const w = Math.floor(scroll.clientWidth / next);
    if (next === columns && w === cell) return;
    columns = next;
    cell = w;
    total = 0;
    for (const b of blocks) {
      b.top = total;
      b.body = total + (mode === 'none' ? 0 : HEAD);
      total = b.body + Math.ceil(b.count / columns) * (cell + 23) + (mode === 'none' ? 0 : 8);
    }
    cards.style.height = total + 'px';
  }
  const blockAt = y => { // 包含 y 的那一组
    let lo = 0, hi = blocks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (blocks[mid].top <= y) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  function header(b) {
    const node = h(`<div class="ph-day"><b></b><span></span><i></i>
      <button class="btn btn-sm" data-a="pick">选择</button>
      <button class="btn btn-sm" data-a="recall">${icon('sparkles')}回顾</button></div>`);
    node.dataset.key = b.key;
    node.querySelector('b').textContent = mode === 'month' ? monthLabel(b.key) : dayLabel(b.key);
    node.querySelector('span').textContent = fmtNum(b.count) + (view.slice(b.start, b.start + b.count).some(isVideo) ? ' 项' : ' 张');
    node.querySelector('[data-a=pick]').onclick = () => {
      const ids = view.slice(b.start, b.start + b.count).map(p => p.id);
      const all = ids.every(id => selection.has(id));
      for (const id of ids) if (all) selection.delete(id); else selection.add(id);
      controls();
    };
    const recall = node.querySelector('[data-a=recall]');
    if (b.key && view.slice(b.start, b.start + b.count).some(p => !isVideo(p))) recall.onclick = () => openRecall(host, { type: mode, key: b.key });
    else recall.remove();
    return node;
  }
  function jump(index, flash) {
    if (index < 0 || !blocks.length) return;
    arrange();
    const b = blocks.find(x => index < x.start + x.count);
    const top = index === b.start && mode === 'day' ? b.top : b.body + Math.floor((index - b.start) / columns) * (cell + 23) - (mode === 'none' ? 0 : HEAD);
    scroll.scrollTop = top;
    held = scroll.scrollTop; // 最后几天滚不到顶，别让“看得见的第一天”把日历又带走
    rail.focus(view[index].day);
    draw();
    cards.animate([{ opacity: .35 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
    if (flash) [...cards.querySelectorAll('.ph-photo')].find(n => n.dataset.id === flash)?.classList.add('flash');
  }
  function find(test) { // 搜索词挡住了要去的照片时，先清掉搜索
    if (search.value && !view.some(test)) { search.value = ''; filter(); }
    return view.findIndex(test);
  }
  function photoNode(item, i) {
    const node = h(`<div class="ph-photo" draggable="true"><div class="ph-thumb"><img draggable="false" alt="">
      <span class="peek" title="悬停预览，点击打开">${icon('zoomIn')}</span></div><span class="ph-name"></span></div>`);
    node.dataset.id = item.id;
    if (isVideo(item)) node.querySelector('.ph-thumb').append(h(`<span class="ph-clip">${icon('play')}${fmtSize(item.size)}</span>`));
    node.querySelector('.ph-name').textContent = item.name;
    // Same as library cards: hover the magnifier for a large preview, click it for the zoomable viewer.
    const peek = node.querySelector('.peek');
    let wait;
    peek.onmouseenter = () => { clearTimeout(wait); wait = setTimeout(() => hover(item, node), 120); };
    peek.onmouseleave = () => { clearTimeout(wait); hidePeek(); };
    peek.onclick = e => { e.stopPropagation(); hidePeek(); show(item.id); };
    peek.ondblclick = e => e.stopPropagation();
    node.title = item.name + ' · ' + fmtSize(item.size) + (item.t ? '\n' + dayLabel(item.day) + ' ' + clock(item.t) : '');
    node.classList.toggle('chosen', selection.has(item.id));
    node.onclick = e => {
      const last = view.findIndex(p => p.id === anchor);
      if (!modKey(e)) selection.clear();
      if (e.shiftKey && last >= 0) {
        for (let j = Math.min(i,last); j <= Math.max(i,last); j++) selection.add(view[j].id);
      } else {
        if (selection.has(item.id)) selection.delete(item.id);
        else selection.add(item.id);
        anchor = item.id;
      }
      controls();
    };
    node.ondblclick = () => show(item.id);
    node.ondragstart = e => {
      hidePeek();
      if (!selection.has(item.id)) { selection.clear(); selection.add(item.id); anchor = item.id; controls(); }
      const ids = chosen();
      if (ids.length > 1 || item.size <= BIG || taken.has(mark(item))) {
        e.preventDefault();
        return carry(ids, e);
      }
      // 还没读过的大视频：先当作下载拖出去，松手后资源管理器才来要内容，由主进程现读（device-files.js）。只有资源管理器认
      e.dataTransfer.setData('application/x-magpie-phone', 'selection');
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('DownloadURL', 'application/octet-stream:' + item.name.replace(/:/g, '_') + ':magpie-device://' + kind + '/' + encodeURIComponent(item.id));
    };
    node.ondragend = e => { // 对方不认，多半是别的应用：现在读好，再拖一次就行
      if (e.dataTransfer.dropEffect === 'none' && outside(e)) readAhead([item.id]);
    };
    node.oncontextmenu = e => {
      hidePeek();
      if (!selection.has(item.id)) { selection.clear(); selection.add(item.id); anchor = item.id; controls(); }
      const ids = chosen(), one = ids.length === 1;
      contextMenu(e, [
        one && { label: '预览', icon: 'eye', shortcut: '空格', action: () => show(item.id) },
        one && '-',
        { label: one ? '复制文件' : `复制 ${fmtNum(ids.length)} 个文件`, icon: 'copy', shortcut: 'Ctrl+C', action: () => copyOut(ids) },
        one && !isVideo(item) && { label: '复制图片', icon: 'image', action: () => copyPicture(item.id) },
        '-',
        { label: '复制到…', icon: 'download', disabled: busy, action: () => choose('copy') },
        { label: '移动到…', icon: 'folder', disabled: busy || !status.canTrash, action: () => choose('move') },
        '-',
        { label: action('trash').textContent, icon: 'trash', danger: true, shortcut: 'Delete', disabled: busy || !status.canTrash, action: () => choose('trash') },
      ]);
    };
    return node;
  }
  // Virtual rows avoid creating thousands of DOM nodes or queuing offscreen previews.
  function draw() {
    if (!active() || !status.connected || !scroll.clientWidth) return;
    arrange();
    const w = cell, height = w + 23, from = scroll.scrollTop, to = from + scroll.clientHeight;
    const old = new Map([...cards.children].map(c => [c.dataset.id ?? 'day:' + c.dataset.key, c]));
    let first = -1;
    for (let n = blocks.length ? blockAt(Math.max(0, from - height)) : 0; n < blocks.length && blocks[n].top < to + height; n++) {
      const b = blocks[n];
      if (mode !== 'none') {
        const key = 'day:' + b.key, node = old.get(key) || cards.appendChild(header(b));
        old.delete(key);
        node.style.top = b.top + 'px';
      }
      const top = Math.max(0, Math.floor((from - b.body) / height));
      const start = b.start + Math.max(0, top - 1) * columns;
      const end = Math.min(b.start + b.count, b.start + Math.max(0, Math.ceil((to - b.body) / height) + 1) * columns);
      if (first < 0 && b.body + Math.ceil(b.count / columns) * height > from + HEAD) first = Math.min(b.start + b.count - 1, b.start + top * columns);
      for (let i = start; i < end; i++) {
        const item = view[i], at = i - b.start;
        const node = old.get(item.id) || cards.appendChild(photoNode(item, i));
        old.delete(item.id);
        node.style.cssText = 'width:' + w + 'px;left:' + (at % columns * w) + 'px;top:' + (b.body + Math.floor(at / columns) * height) + 'px';
      }
    }
    for (const node of old.values()) node.remove();
    // 吸顶的日期：标题滚出去之后，顶上仍看得到现在是哪天
    const now = blocks[blocks.length ? blockAt(from) : 0];
    if (mode === 'none' || !now || from <= now.top) sticky.replaceChildren();
    else if (sticky.firstChild?.dataset.key !== now.key || sticky.block !== now) { sticky.replaceChildren(header(now)); sticky.block = now; }
    if (held < 0 && first >= 0) rail.focus(view[first].day);
    loadVisible();
  }
  // Images fetched from the phone as blob URLs, most recent kept: large previews (HEIC already decoded)
  // for hovering and the viewer's first step, originals for the viewer's 1:1.
  function fetched(map, limit, id, load) {
    if (map.has(id)) {
      const p = map.get(id);
      map.delete(id);
      map.set(id, p);
      return p;
    }
    const gen = generation;
    const p = load(id).then(bytes => {
      if (gen !== generation) throw Error('设备已断开');
      return url(bytes);
    });
    p.catch(() => map.get(id) === p && map.delete(id));
    map.set(id, p);
    while (map.size > limit) {
      const [first, old] = map.entries().next().value;
      map.delete(first);
      old.then(u => setTimeout(() => URL.revokeObjectURL(u), 5000), () => {});
    }
    return p;
  }
  const large = id => fetched(big, 12, id, key => api.preview(key, true));
  const original = id => fetched(orig, 4, id, key => api.original(key));
  function hover(item, node) {
    const thumb = node.querySelector('.ph-thumb'), img = thumb.querySelector('img');
    // Real dimensions are unknown until the large preview arrives: use the thumbnail's shape, scaled up.
    const w = (img.naturalWidth || 4) * 100, hh = (img.naturalHeight || 3) * 100;
    peekImage(thumb, 'phone:' + item.id, { w, h: hh, src: cache.get(item.id), name: item.name,
      info: (item.t ? dayLabel(item.day) + ' ' + clock(item.t) + ' · ' : '') + (item.live ? '实况照片 · ' : isVideo(item) ? '视频 · ' : '') + fmtSize(item.size), upgrade: () => large(item.id) });
  }
  // 视频先从设备读到本机再播放；percent 随时报告读了多少
  function watch(id, percent) {
    const off = api.onVideo(e => e.id === id && percent(e.percent));
    return api.video(id).finally(off);
  }
  function show(id, ids) {
    if (!byId.has(id)) return;
    hidePeek();
    openViewer(id, {
      ids: ids || view.map(i => i.id),
      item: key => {
        const p = byId.get(key);
        if (!p) return null;
        const dot = p.name.lastIndexOf('.');
        return { id: key, name: dot > 0 ? p.name.slice(0, dot) : p.name, ext: dot > 0 ? p.name.slice(dot + 1) : '',
          size: p.size, thumbUrl: cache.get(key) || '' };
      },
      large: key => large(key),
      full: key => original(key),
      video: (key, percent) => watch(key, percent),
      leave: key => api.cancelVideo(key),
      copy: key => copyOut([key]),
      onClose: key => {
        if (ids || !byId.has(key)) return;
        selection.clear();
        selection.add(key);
        anchor = key;
        controls();
      },
    });
  }
  const pickDir = () => window.mag.pickFolder('把照片和视频存到…', localStorage.getItem('magpie-phone-dir'));
  async function run(op, ids, what, dest) {
    if (busy) return;
    busy = true;
    controls();
    try {
      await api.transfer({ ids, ...dest, mode: op });
      if (dest.dir) localStorage.setItem('magpie-phone-dir', dest.dir);
      selection.clear();
      toast(({ copy: '已复制 ', move: '已移动 ', trash: usb ? '已从设备删除 ' : status.permanent ? '已从手机删除 ' : '已移入手机回收站 ' })[op] + what + (dest.dir ? ' 到 ' + dest.dir : ''), 'success');
    } catch (e) { error(e); }
    finally { busy = false; controls(); }
  }
  const describe = ids => amount(ids.map(id => byId.get(id)).filter(Boolean));
  // ---------- 复制到剪贴板、拖到其他应用 ----------
  // 别的应用只认电脑上真实的文件，所以都要先把原件读到电脑上（主进程 outbox.js）
  const taken = new Set(); // 已经读过的
  const mark = p => [p.id, p.name, p.size].join('\n');
  const chosen = () => view.filter(p => selection.has(p.id)).map(p => p.id);
  const outside = e => {
    const x = e.screenX - window.screenX, y = e.screenY - window.screenY;
    return x < 0 || y < 0 || x > window.outerWidth || y > window.outerHeight;
  };
  const noted = ids => ids.forEach(id => byId.has(id) && taken.add(mark(byId.get(id))));
  let copies = 0, takes = 0;
  async function copyOut(ids) {
    if (!ids.length || !status.connected) return;
    if (ids.length > 1000) return toast('请每次选择不超过 1000 项');
    const turn = ++copies, what = describe(ids);
    const slow = setTimeout(() => turn === copies && toast('正在从' + (usb ? '设备' : '手机') + '读取，提示“已复制”后再粘贴', '', 4000), 700);
    try {
      if (!(await api.copy(ids))) return;
      noted(ids);
      toast('已复制 ' + what + `，可以粘贴到${FILE_MANAGER}或聊天窗口`, 'success');
    } catch (e) { error(e); }
    finally { clearTimeout(slow); }
  }
  // 复制画面而不是文件，给只能粘贴图片的地方用；HEIC 也变成普通图片
  async function copyPicture(id) {
    const slow = setTimeout(() => toast('正在读取原图…'), 700);
    try {
      const img = new Image();
      img.src = await original(id);
      await img.decode().catch(() => { throw Error('这个格式不能作为图片复制，试试“复制文件”'); });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0); // 横竖方向按照片里记的来
      const png = await new Promise(r => canvas.toBlob(r, 'image/png'));
      if (!png) throw Error('图片太大，试试“复制文件”');
      await window.mag.app.copyPng(new Uint8Array(await png.arrayBuffer()));
      toast('图片已复制', 'success');
    } catch (e) { error(e); }
    finally { clearTimeout(slow); }
  }
  async function readAhead(ids) {
    try {
      if (!(await api.take(ids, kind + ++takes))) return;
      noted(ids);
      toast('已读到电脑上，再拖一次就能放进去', 'success', 4800);
    } catch (e) { error(e); }
  }
  // 按住拖动时先读文件，读好了、鼠标还按着，就换成系统拖放，任何应用都能接。
  // 读好之前松手：在左侧文件夹上 = 放进素材库；在窗口外 = 继续读完，提示再拖一次；其他地方 = 不拖了
  function carry(ids, start) {
    if (ids.length > 1000) return toast('请每次选择不超过 1000 项');
    const job = kind + ++takes;
    const card = h('<div class="ph-carry"><img alt=""><span></span></div>');
    const src = cached(ids[0]);
    if (src) card.querySelector('img').src = src; else card.querySelector('img').remove();
    document.body.appendChild(card);
    let on = null, over = true; // over：还在拖
    let late = false;
    const say = () => (card.querySelector('span').textContent = progress || (ids.length > 1 ? fmtNum(ids.length) + ' 项' : '正在读取…'));
    const off = api.onProgress(p => { progress = p; say(); });
    const place = e => {
      card.style.left = Math.max(8, Math.min(e.clientX + 14, innerWidth - card.offsetWidth - 8)) + 'px';
      card.style.top = Math.max(8, Math.min(e.clientY + 14, innerHeight - card.offsetHeight - 8)) + 'px';
      const next = document.elementFromPoint(e.clientX, e.clientY)?.closest('.sidebar .nav-item[data-fid]') || null;
      if (next === on) return;
      on?.classList.remove('drop-inside');
      (on = next)?.classList.add('drop-inside');
    };
    const end = () => {
      if (!over) return;
      over = false;
      card.remove();
      on?.classList.remove('drop-inside');
      off();
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', up, true);
      document.removeEventListener('keydown', key, true);
    };
    const move = e => { if (e.buttons & 1) place(e); else up(e); };
    const up = e => {
      const folder = on?.dataset.fid;
      end();
      if (!folder && outside(e)) {
        late = true;
        return toast('文件还没读完，读好后会提示你再拖一次', '', 4000);
      }
      api.untake(job);
      if (folder) bus.emit('phone:drop', folder);
    };
    const key = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      end();
      api.untake(job);
    };
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseup', up, true);
    document.addEventListener('keydown', key, true);
    say();
    place(start);
    api.take(ids, job).then(ok => {
      if (!ok) return end();
      noted(ids);
      if (late) return toast('已读到电脑上，再拖一次就能放进去', 'success', 4800);
      if (!over) return;
      end();
      window.__magpiePhoneDrag = Date.now(); // 拖回自己窗口的文件夹时，认得是手机照片（dnd.js）
      api.drag(ids);
    }).catch(e => { end(); error(e); });
  }
  function choose(mode, target) {
    if (busy || !selection.size || !status.connected) return;
    const what = describe([...selection]);
    const ids = [...selection], gen = generation, root = state.meta.root;
    if (ids.length > 1000) return toast('请每次选择不超过 1000 项');
    const body = h('<div class="ph-confirm"><select aria-label="保存位置"></select><p></p></div>');
    const folder = body.querySelector('select');
    folder.add(new Option('素材库 · 未分类', ''));
    for (const id of state.folderMap.keys()) folder.add(new Option(folderPath(id), id));
    const last = localStorage.getItem('magpie-phone-dir');
    if (last) folder.add(new Option('电脑 · ' + last, LAST));
    folder.add(new Option('电脑上的其他文件夹…', PICK));
    folder.value = target || '';
    folder.hidden = mode === 'trash';
    const gone = status.permanent ? '永久删除（这台手机没有系统回收站，无法恢复）' : '移入系统回收站';
    // By cable there is no prompt on the device: this dialog is the only confirmation.
    const device = '设备上的原件会被删除，实况照片连同它的视频一起删除，请当作无法恢复。';
    body.querySelector('p').textContent = usb && !status.canTrash ? '复制会保留设备上的原件，实况照片连同视频一起保存。这台设备不支持移动和删除。' : usb ? (mode === 'trash' ? '确认后将从设备上删除所选的 ' + what + '。' + device + '电脑已保存的副本不受影响。' :
      '复制会保留设备上的原件。移动会在全部原件（含实况视频）保存并校验后，从设备上删除。' + device) :
      mode === 'trash' ? '手机确认后将所选的 ' + what + gone + '。电脑已保存的副本不受影响。' :
      '复制会保留手机上的原件。移动会在全部原件保存并校验后，请你在手机上确认' + gone + '。' +
      (status.canTrash ? '' : '（当前手机端版本不支持删除，只能复制。）');
    const footer = [];
    for (const op of mode ? [mode] : ['copy', 'move']) {
      const button = h('<button class="btn"></button>');
      const label = () => (button.textContent = { copy: '复制到', move: '移动到', trash: '' }[op] + (folder.value === PICK || folder.value === LAST ? '文件夹' : '素材库'));
      if (op !== 'trash') { label(); folder.addEventListener('change', label); }
      else button.textContent = { trash: usb ? '从设备删除' : status.permanent ? '请求手机永久删除' : '请求手机删除' }[op];
      button.classList.add(op === 'copy' ? 'btn-primary' : 'btn-danger');
      button.disabled = op !== 'copy' && !status.canTrash;
      button.onclick = async () => {
        if (gen !== generation || root !== state.meta.root) return dialog.close();
        let dir = folder.value === LAST ? last : '';
        if (folder.value === PICK && !(dir = await pickDir())) return;
        if (gen !== generation || root !== state.meta.root) return dialog.close();
        dialog.close();
        run(op, ids, what, dir ? { dir } : { folder: folder.value });
      };
      footer.push(button);
    }
    const dialog = modal({ title: '已选择 ' + what, body, footer });
  }

  // 给时光栏、回顾和抽卡用的接口
  const host = {
    root: () => 'phone:' + kind + '/' + (status.name || ''),
    // key 会写进回顾的编号里：同一天的“相机相册”和“全部照片”是两份回顾
    scope: () => {
      const custom = album.value && album.value !== CAMERA;
      const label = album.value === VIDEO ? '视频' : album.value;
      const options = [{ key: 'camera', label: '相机相册', count: items.filter(i => i.camera).length }, { key: 'all', label: items.some(isVideo) ? '全部' : '全部照片', count: items.length }];
      if (custom) options.push({ key: 'a' + hash(album.value), label, count: scoped.length });
      return { key: custom ? options[2].key : album.value ? 'camera' : 'all', label: album.value === CAMERA ? '相机相册' : label || '全部照片', options };
    },
    setScope: key => {
      if (key !== 'camera' && key !== 'all') return;
      album.value = key === 'camera' ? CAMERA : '';
      localStorage.setItem('magpie-phone-scope', key);
      rescope(true);
      refreshDone();
    },
    photos: () => shots,
    all: () => items,
    days: () => shotDays,
    connected: () => !!status.connected,
    thumb, large, show,
    jump: day => jump(find(p => p.day === day)),
    reveal: id => jump(find(p => p.id === id), id),
    recall: spec => openRecall(host, spec),
    draw: () => openDraw(host),
    note: () => {
      const guess = usb || status.platform === 'ios' ? 0 : items.filter(i => !i.time && !i.saved).length;
      return (guess ? '手机端是旧版，没有传来拍摄时间，日期只能看文件名。更新手机端后会更准。\n' : '') + '回顾和抽卡会把选中的照片缩小后发给 Claude，用你自己的订阅或 API 额度。';
    },
  };
  const rail = createRail(host);
  main.appendChild(rail.el);
  async function refreshDone() {
    if (!status.connected) return;
    const scope = host.scope().key;
    const list = await window.mag.ai.list(host.root()).catch(() => []);
    rail.setDone(new Set(list.filter(r => r.meta?.scope === scope && r.meta.type !== 'card').map(r => r.meta.key)));
  }
  bus.on('recall:saved', () => active() && refreshDone());
  function toggleRail(on) {
    panel.classList.toggle('with-rail', on);
    action('rail').classList.toggle('active', on);
  }
  toggleRail((localStorage.getItem('magpie-phone-rail') ?? (innerWidth >= 1080 ? '1' : '0')) === '1');
  action('rail').onclick = () => {
    const on = !panel.classList.contains('with-rail');
    localStorage.setItem('magpie-phone-rail', on ? '1' : '0');
    toggleRail(on);
  };
  const modes = panel.querySelectorAll('.ph-mode button');
  const drawMode = () => modes.forEach(b => b.classList.toggle('active', b.dataset.m === mode));
  drawMode();
  modes.forEach(b => (b.onclick = () => {
    if (b.dataset.m === mode) return;
    const at = view.find(p => p.day && p.day === rail.current());
    mode = b.dataset.m;
    localStorage.setItem('magpie-phone-mode', mode);
    drawMode();
    filter();
    if (at) jump(view.indexOf(at)); // 换分组方式，人还停在原来那天
  }));

  nav.onclick = () => setSection(kind);
  nav.onkeydown = e => { if (e.key === 'Enter') nav.click(); };
  if (!usb) {
    net.onchange = pair;
    action('pair').onclick = pair;
  }
  action('refresh').onclick = () => api.refresh();
  action('forget').onclick = async () => {
    if (await confirmBox({ title: '断开并忘记手机？', message: '以后需要重新扫码连接。', okText: '断开' })) await api.stop();
  };
  action('all').onclick = () => {
    if (selection.size === view.length) selection.clear();
    else for (const item of view) selection.add(item.id);
    controls();
  };
  for (const op of ['copy','move','trash']) action(op).onclick = () => choose(op);
  scroll.onscroll = () => {
    hidePeek();
    if (held >= 0 && Math.abs(scroll.scrollTop - held) > 2) held = -1;
    draw();
  };
  new ResizeObserver(draw).observe(scroll);
  search.oninput = () => filter(true);
  album.onchange = () => {
    if (!album.value || album.value === CAMERA) localStorage.setItem('magpie-phone-scope', album.value ? 'camera' : 'all');
    rescope(true);
    refreshDone();
  };
  bus.on('phone:drop', id => { if (active()) choose(null, id); });
  bus.on('section', async () => {
    nav.classList.toggle('active', active());
    panel.classList.toggle('hidden', !active());
    app.classList.toggle('phone-mode', state.section === 'phone' || state.section === 'usb');
    if (!active()) {
      version++;
      if (!usb && (pairing || el('.ph-code img'))) api.cancel();
      resetPair();
      return;
    }
    const s = await api.state();
    if (!active()) return;
    if (!usb) {
      net.replaceChildren(...s.interfaces.map(i => new Option(i.name + ' · ' + i.host, i.host)));
      if (s.host) net.value = s.host;
    }
    showStatus(s);
    if (s.connected) { index(s.items); refreshDone(); }
    else if (!usb && !s.remembered) pair();
  });
  document.addEventListener('keydown', e => {
    if (!active() || isModalOpen() || isViewerOpen() || isRecallOpen() || /INPUT|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'Delete' || (isMac && e.key === 'Backspace')) choose('trash');
    if (e.key === 'Escape') { selection.clear(); controls(); }
    if (modKey(e) && e.key.toLowerCase() === 'a') { e.preventDefault(); action('all').click(); }
    if (modKey(e) && e.key.toLowerCase() === 'c' && selection.size) { e.preventDefault(); copyOut(chosen()); }
    if (e.key === ' ' && selection.size) { e.preventDefault(); show(anchor && selection.has(anchor) ? anchor : view.find(i => selection.has(i.id)).id); }
  });
  api.onProgress(p => { progress = p; controls(); });
  api.onStatus(showStatus);
  api.onIndex(index);
  api.onError(message => {
    toast(message, 'error');
    problem = message; // e.g. "unlock and trust": keep it on screen, not only in a toast
    filter();
  });
  api.state().then(s => { showStatus(s); if (s.connected) index(s.items); }).catch(error);
}
