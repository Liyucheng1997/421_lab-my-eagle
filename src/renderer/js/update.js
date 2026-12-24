// 自动更新：后台下载完成后提示重启；便携版提示去下载页；设置里可手动检查
import { h, esc, bus, isMac } from './util.js';
import { toast } from './ui.js';

let status = { state: 'idle' };
let prompted = null; // 已经提示过的版本，自动检查不重复打扰
let notice = null;
let chip = null;

function showNotice({ title, message, notes, okText, onOk }) {
  if (notice) notice.remove();
  notice = h(`<div class="update-notice">
    <div class="update-notice-title">${esc(title)}</div>
    <div class="update-notice-msg">${esc(message)}</div>
    ${notes ? `<details><summary>更新内容</summary><div class="update-notice-notes">${esc(notes)}</div></details>` : ''}
    <div class="update-notice-actions"><button class="btn btn-sm" data-a="later">稍后</button><button class="btn btn-sm btn-primary" data-a="ok">${esc(okText)}</button></div>
  </div>`);
  const el = notice;
  const close = () => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
    if (notice === el) notice = null;
  };
  el.querySelector('[data-a=later]').onclick = close;
  el.querySelector('[data-a=ok]').onclick = () => {
    close();
    onOk();
  };
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
}

async function restart() {
  if (status.state !== 'downloaded') return;
  await window.mag.update.install();
}

function openDownload() {
  if (status.url) window.mag.app.openExternal(status.url);
}

function renderChip() {
  if (!chip) return;
  const s = status;
  chip.className = 'update-chip';
  chip.onclick = null;
  if (s.state === 'downloading') {
    chip.classList.add('show');
    chip.textContent = `↓ 新版本 ${s.percent || 0}%`;
  } else if (s.state === 'downloaded') {
    chip.classList.add('show', 'action');
    chip.textContent = '↻ 重启以更新';
    chip.onclick = restart;
  } else if (s.state === 'available') {
    chip.classList.add('show', 'action');
    chip.textContent = `新版本 ${s.version}`;
    chip.onclick = openDownload;
  }
}

function onStatus(s) {
  const prev = status;
  status = s;
  renderChip();
  bus.emit('update:changed', s);
  if (s.state === 'downloaded' && (s.manual || prompted !== s.version)) {
    prompted = s.version;
    return showNotice({
      title: `Magpie ${s.version} 已下载`,
      message: '重启即可完成更新。选择“稍后”也没关系，下次关闭 Magpie 时会自动安装。',
      notes: s.notes,
      okText: '立即重启',
      onOk: restart,
    });
  }
  if (s.state === 'available' && (s.manual || prompted !== s.version)) {
    prompted = s.version;
    return showNotice({
      title: `发现新版本 ${s.version}`,
      message: isMac ? `当前版本 ${s.current}。请下载新的 dmg，退出 Magpie 后把它拖进“应用程序”，替换旧版本。素材和设置都会保留。` : `当前版本 ${s.current}。便携版无法自动替换自身，请下载新版本的便携版或改用安装版（安装版会自动更新）。`,
      notes: s.notes,
      okText: '前往下载',
      onOk: openDownload,
    });
  }
  if (!s.manual) return;
  if (s.state === 'checking') toast('正在检查更新…');
  else if (s.state === 'none') toast(`已是最新版本（${s.current}）`, 'success');
  else if (s.state === 'error') toast(`检查更新失败：${s.message}`, 'error', 4000);
  else if (s.state === 'downloading' && prev.state !== 'downloading') toast(`发现新版本 ${s.version}，正在后台下载`);
}

export async function initUpdate(chipEl) {
  chip = chipEl;
  window.mag.update.onStatus(onStatus);
  onStatus(await window.mag.update.status());
}
