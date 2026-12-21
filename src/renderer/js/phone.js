import { h, bus, fmtNum, fmtSize } from './util.js';
import { icon } from './icons.js';
import { state, setSection, folderPath } from './store.js';
import { confirmBox, modal, toast, isModalOpen } from './ui.js';
import { cleanErr } from './pages.js';
import { openViewer, closeViewer, isViewerOpen } from './viewer.js';
import { peekImage, hidePeek } from './peek.js';

const error = e => toast(cleanErr(e), 'error', 4800);
const url = bytes => URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));

// kind 'phone': Android over Wi-Fi (QR pairing). kind 'usb': iPhone / iPad by cable, shown while plugged in.
export function initPhone(app, kind = 'phone') {
  const usb = kind === 'usb';
  const api = usb ? window.mag.usb : window.mag.phone;
  const nav = app.querySelector(usb ? '.usb-nav' : '.phone-nav');
  const welcome = usb ? `<div class="ph-box">
        <h2>用数据线连接 iPhone / iPad</h2>
        <p>插上数据线，解锁设备，在弹窗里点「信任」。<br>电脑需要先从 Microsoft Store 安装 Apple Devices（或 iTunes）。</p>
        <p class="ph-hint">正在等待设备…</p>
      </div>` : `<div class="ph-box">
        <h2>无线连接手机</h2>
        <p>手机和电脑接入同一局域网，打开安卓端 Magpie 扫码。</p>
        <div class="ph-code"></div>
        <select aria-label="电脑网络接口"></select>
        <p class="ph-hint"></p>
        <button class="btn btn-primary" data-action="pair">生成二维码</button>
      </div>`;
  const panel = h(`<section class="phone hidden">
    <header class="drag"><b>手机互联</b><span></span><i></i>
      <button class="icon-btn" data-action="refresh" title="刷新相册">${icon('refresh')}</button>
      <button class="btn" data-action="forget">断开并忘记</button>
    </header>
    <div class="ph-welcome">${welcome}</div>
    <div class="ph-online">
      <div class="ph-tools">
        <select aria-label="相册"></select>
        <input class="input" type="search" placeholder="搜索照片名称">
        <i></i><button class="btn" data-action="all">全选</button>
        <button class="btn btn-primary" data-action="copy">复制到…</button>
        <button class="btn" data-action="move">移动到…</button>
        <button class="btn btn-danger" data-action="trash">从手机删除</button>
      </div>
      <div class="ph-scroll"><div class="ph-cards"></div><div class="ph-empty"></div></div>
      <div class="ph-foot"><span></span><i></i><span>双击预览 · 拖到左侧文件夹以复制或移动</span></div>
    </div>
  </section>`);
  app.appendChild(panel);
  const el = s => panel.querySelector(s);
  const action = s => el('[data-action="' + s + '"]');
  const net = el('.ph-welcome select'), album = el('.ph-tools select'), search = el('input');
  const scroll = el('.ph-scroll'), cards = el('.ph-cards'), hint = el('.ph-hint');
  const active = () => state.section === kind;
  const selection = new Set(), cache = new Map(), loading = new Set();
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
      selection.clear();
      indexed = false;
      items = [];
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
    items = next;
    nav.querySelector('.count').textContent = fmtNum(next.length);
    const previous = album.value;
    const albums = [...new Set(items.map(i => i.album))];
    album.replaceChildren(new Option('全部照片', ''), ...albums.map(a => new Option(a, a)));
    if (albums.includes(previous)) album.value = previous;
    filter();
  }
  function filter(reset = false) {
    const term = search.value.toLowerCase().trim();
    view = items.filter(i => (!album.value || album.value === i.album) && i.name.toLowerCase().includes(term));
    const valid = new Set(view.map(i => i.id));
    for (const id of selection) if (!valid.has(id)) selection.delete(id);
    if (reset) scroll.scrollTop = 0;
    el('.ph-empty').textContent = view.length ? '' : problem || (indexed ? '没有符合条件的照片' : usb ? '正在读取设备相册…' : '正在读取手机相册…');
    cards.replaceChildren();
    draw();
    controls();
  }
  function controls() {
    el('.ph-foot span').textContent = progress || fmtNum(view.length) + ' 张照片 · 已选 ' + fmtNum(selection.size) + ' 张' +
      (status.connected && !status.canTrash ? ' · 手机端版本过旧，不能移动和删除，请更新手机端' : '');
    for (const op of ['copy', 'move', 'trash']) {
      const node = action(op);
      node.disabled = busy || !selection.size || (op !== 'copy' && !status.canTrash);
      node.title = op === 'copy' ? '' : !status.canTrash ? '手机端版本过旧，不支持删除。请安装新版 Magpie 手机互联' :
        !selection.size ? '先选择照片' : status.permanent ? '删除后无法恢复' : '';
    }
    action('trash').textContent = usb ? '从设备删除' : status.permanent ? '从手机永久删除' : '从手机删除';
    action('forget').disabled = busy;
    action('all').textContent = selection.size && selection.size === view.length ? '取消全选' : '全选';
    for (const node of cards.children) node.classList.toggle('chosen', selection.has(node.dataset.id));
  }
  function loadVisible() {
    if (!active() || !status.connected) return;
    for (const node of cards.children) {
      const id = node.dataset.id, img = node.querySelector('img');
      if (img.src || node.classList.contains('failed')) continue;
      if (cache.has(id)) { img.src = cache.get(id); continue; }
      if (loading.size >= 4 || loading.has(id)) continue;
      loading.add(id);
      const gen = generation;
      api.preview(id, false).then(bytes => {
        if (gen !== generation) return;
        cache.set(id, url(bytes));
        if (cache.size > 400) {
          const first = cache.keys().next().value;
          URL.revokeObjectURL(cache.get(first));
          cache.delete(first);
        }
      }).catch(() => {
        node.classList.add('failed');
        img.alt = '无法预览';
      }).finally(() => { loading.delete(id); loadVisible(); });
    }
  }
  // Virtual rows avoid creating thousands of DOM nodes or queuing offscreen previews.
  function draw() {
    if (!active() || !status.connected || !scroll.clientWidth) return;
    const columns = Math.max(2, Math.floor(scroll.clientWidth / 172));
    const w = Math.floor(scroll.clientWidth / columns), height = w + 23;
    const start = Math.max(0, Math.floor(scroll.scrollTop / height) - 1) * columns;
    const end = Math.min(view.length, (Math.ceil((scroll.scrollTop + scroll.clientHeight) / height) + 1) * columns);
    cards.style.height = Math.ceil(view.length / columns) * height + 'px';
    const old = new Map([...cards.children].map(c => [c.dataset.id, c]));
    for (let i = start; i < end; i++) {
      const item = view[i];
      let node = old.get(item.id);
      if (!node) {
        node = h(`<div class="ph-photo" draggable="true"><div class="ph-thumb"><img draggable="false" alt="">
          <span class="peek" title="悬停预览，点击打开">${icon('zoomIn')}</span></div><span class="ph-name"></span></div>`);
        node.dataset.id = item.id;
        node.querySelector('.ph-name').textContent = item.name;
        // Same as library cards: hover the magnifier for a large preview, click it for the zoomable viewer.
        const peek = node.querySelector('.peek');
        let wait;
        peek.onmouseenter = () => { clearTimeout(wait); wait = setTimeout(() => hover(item, node), 120); };
        peek.onmouseleave = () => { clearTimeout(wait); hidePeek(); };
        peek.onclick = e => { e.stopPropagation(); hidePeek(); show(item.id); };
        peek.ondblclick = e => e.stopPropagation();
        node.title = item.name + ' · ' + fmtSize(item.size);
        node.classList.toggle('chosen', selection.has(item.id));
        node.onclick = e => {
          const last = view.findIndex(p => p.id === anchor);
          if (!(e.ctrlKey || e.metaKey)) selection.clear();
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
          if (!selection.has(item.id)) { selection.clear(); selection.add(item.id); controls(); }
          e.dataTransfer.setData('application/x-magpie-phone', 'selection');
          e.dataTransfer.effectAllowed = 'copyMove';
        };
        cards.appendChild(node);
      }
      old.delete(item.id);
      node.style.cssText = 'width:' + w + 'px;left:' + (i % columns * w) + 'px;top:' + (Math.floor(i / columns) * height) + 'px';
    }
    for (const node of old.values()) node.remove();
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
      info: (item.live ? '实况照片 · ' : '') + fmtSize(item.size), upgrade: () => large(item.id) });
  }
  function show(id) {
    if (!byId.has(id)) return;
    hidePeek();
    openViewer(id, {
      ids: view.map(i => i.id),
      item: key => {
        const p = byId.get(key);
        if (!p) return null;
        const dot = p.name.lastIndexOf('.');
        return { id: key, name: dot > 0 ? p.name.slice(0, dot) : p.name, ext: dot > 0 ? p.name.slice(dot + 1) : '',
          size: p.size, thumbUrl: cache.get(key) || '' };
      },
      large: key => large(key),
      full: key => original(key),
      onClose: key => {
        if (!byId.has(key)) return;
        selection.clear();
        selection.add(key);
        anchor = key;
        controls();
      },
    });
  }
  function choose(mode, target) {
    if (busy || !selection.size || !status.connected) return;
    const ids = [...selection], gen = generation, root = state.meta.root;
    if (ids.length > 1000) return toast('请每次选择不超过 1000 张照片');
    const body = h('<div class="ph-confirm"><select aria-label="保存位置"></select><p></p></div>');
    const folder = body.querySelector('select');
    folder.add(new Option('素材库 · 未分类', ''));
    for (const id of state.folderMap.keys()) folder.add(new Option(folderPath(id), id));
    folder.value = target || '';
    folder.hidden = mode === 'trash';
    const gone = status.permanent ? '永久删除（这台手机没有系统回收站，无法恢复）' : '移入系统回收站';
    // By cable there is no prompt on the device: this dialog is the only confirmation.
    const device = '设备上的照片会被删除，实况照片连同它的视频一起删除，请当作无法恢复。';
    body.querySelector('p').textContent = usb ? (mode === 'trash' ? '确认后将从设备上删除所选照片。' + device + '电脑已保存的副本不受影响。' :
      '复制会保留设备上的原图。移动会在全部原图（含实况视频）保存并校验后，从设备上删除。' + device) :
      mode === 'trash' ? '手机确认后将所选照片' + gone + '。电脑已保存的副本不受影响。' :
      '复制会保留手机原图。移动会在全部原图保存并校验后，请你在手机上确认' + gone + '。' +
      (status.canTrash ? '' : '（当前手机端版本不支持删除，只能复制。）');
    const footer = [];
    for (const op of mode ? [mode] : ['copy', 'move']) {
      const button = h('<button class="btn"></button>');
      button.textContent = { copy: '复制到素材库', move: '移动到素材库', trash: usb ? '从设备删除' : status.permanent ? '请求手机永久删除' : '请求手机删除' }[op];
      button.classList.add(op === 'copy' ? 'btn-primary' : 'btn-danger');
      button.disabled = op !== 'copy' && !status.canTrash;
      button.onclick = async () => {
        if (gen !== generation || root !== state.meta.root) return dialog.close();
        const dest = folder.value;
        dialog.close();
        busy = true;
        controls();
        try {
          await api.transfer({ ids, folder: dest, mode: op });
          selection.clear();
          toast(({ copy: '已复制 ', move: '已移动 ', trash: usb ? '已从设备删除 ' : status.permanent ? '已从手机删除 ' : '已移入手机回收站 ' })[op] + ids.length + ' 张照片', 'success');
        } catch (e) { error(e); }
        finally { busy = false; controls(); }
      };
      footer.push(button);
    }
    const dialog = modal({ title: '已选择 ' + ids.length + ' 张手机照片', body, footer });
  }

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
  scroll.onscroll = () => { hidePeek(); draw(); };
  new ResizeObserver(draw).observe(scroll);
  album.onchange = search.oninput = () => filter(true);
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
    if (s.connected) index(s.items);
    else if (!usb && !s.remembered) pair();
  });
  document.addEventListener('keydown', e => {
    if (!active() || isModalOpen() || isViewerOpen() || /INPUT|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'Delete') choose('trash');
    if (e.key === 'Escape') { selection.clear(); controls(); }
    if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); action('all').click(); }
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
