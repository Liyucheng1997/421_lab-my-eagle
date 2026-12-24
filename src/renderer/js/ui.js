// 通用弹层：提示、对话框、菜单、浮层
import { h, esc, keyLabel } from './util.js';
import { icon } from './icons.js';

// ---------- toast ----------
export function toast(msg, type = '', ms = 2200) {
  const host = document.getElementById('toasts');
  const el = h(`<div class="toast ${type ? 'toast-' + type : ''}">${esc(msg)}</div>`);
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

// ---------- 对话框 ----------
let modalOpen = 0;
export const isModalOpen = () => modalOpen > 0 || !!document.querySelector('.popover');

export function modal({ title, body, footer, width = 440, onClose, cls = '' }) {
  const overlay = h(`<div class="modal-overlay"><div class="modal ${cls}" style="width:${width}px">
    ${title ? `<div class="modal-header"><span>${esc(title)}</span><button class="modal-x">${icon('x')}</button></div>` : ''}
    <div class="modal-body"></div>
    <div class="modal-footer"></div>
  </div></div>`);
  const box = overlay.firstElementChild;
  if (typeof body === 'string') box.querySelector('.modal-body').innerHTML = body;
  else if (body) box.querySelector('.modal-body').appendChild(body);
  const foot = box.querySelector('.modal-footer');
  if (footer) footer.forEach((b) => foot.appendChild(b));
  else foot.remove();
  modalOpen++;
  let closed = false;
  const close = (v) => {
    if (closed) return;
    closed = true;
    modalOpen--;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    onClose && onClose(v);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(null);
    }
  };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close(null);
  });
  box.querySelector('.modal-x')?.addEventListener('click', () => close(null));
  document.body.appendChild(overlay);
  return { el: box, close };
}

function btn(text, cls = '') {
  return h(`<button class="btn ${cls}">${esc(text)}</button>`);
}

export function confirmBox({ title, message = '', okText = '确定', danger = false, iconName = 'info' }) {
  return new Promise((resolve) => {
    const cancel = btn('取消');
    const ok = btn(okText, danger ? 'btn-primary danger-fill' : 'btn-primary');
    if (danger) ok.style.background = 'var(--danger)';
    const body = h(`<div><div class="confirm-icon ${danger ? 'danger' : ''}">${icon(danger ? 'alert' : iconName)}</div><div class="modal-title">${esc(title)}</div>${message ? `<div class="modal-msg">${esc(message)}</div>` : ''}</div>`);
    const m = modal({ body, footer: [cancel, ok], width: 380, cls: 'confirm', onClose: (v) => resolve(!!v) });
    cancel.onclick = () => m.close(false);
    ok.onclick = () => m.close(true);
    const onEnter = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        document.removeEventListener('keydown', onEnter, true);
        m.close(true);
      }
    };
    document.addEventListener('keydown', onEnter, true);
    setTimeout(() => ok.focus(), 0);
  });
}

export function promptBox({ title, message = '', value = '', placeholder = '', okText = '确定' }) {
  return new Promise((resolve) => {
    const body = h(`<div>${message ? `<p class="modal-sub">${esc(message)}</p>` : ''}<input class="input" style="width:100%" /></div>`);
    const input = body.querySelector('input');
    input.value = value;
    input.placeholder = placeholder;
    const cancel = btn('取消');
    const ok = btn(okText, 'btn-primary');
    const m = modal({ title, body, footer: [cancel, ok], width: 420, onClose: (v) => resolve(v) });
    cancel.onclick = () => m.close(null);
    ok.onclick = () => m.close(input.value.trim() || null);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        m.close(input.value.trim() || null);
      }
    });
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  });
}

// ---------- 浮层（菜单 / 选择器共用） ----------
const stack = [];
function placeAt(el, x, y, anchorRect) {
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  const vw = innerWidth, vh = innerHeight;
  if (anchorRect) {
    x = anchorRect.left;
    y = anchorRect.bottom + 6;
    if (x + r.width > vw - 8) x = Math.max(8, anchorRect.right - r.width);
    if (y + r.height > vh - 8) y = Math.max(8, anchorRect.top - r.height - 6);
  } else {
    if (x + r.width > vw - 8) x = Math.max(8, x - r.width);
    if (y + r.height > vh - 8) y = Math.max(8, vh - r.height - 8);
  }
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

export function closePopovers(fromLevel = 0) {
  while (stack.length > fromLevel) {
    const p = stack.pop();
    p.el.remove();
    p.onClose && p.onClose();
  }
}

document.addEventListener(
  'mousedown',
  (e) => {
    if (!stack.length) return;
    if (stack.some((p) => p.el.contains(e.target))) return;
    if (stack.some((p) => p.anchor && p.anchor.contains(e.target))) return;
    closePopovers();
  },
  true
);
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Escape' && stack.length) {
      e.stopPropagation();
      e.preventDefault();
      closePopovers(stack.length - 1);
    }
  },
  true
);
window.addEventListener('blur', () => closePopovers());
window.addEventListener('resize', () => closePopovers());

// 通用浮层：content 是元素；anchor 是触发按钮（点同一个按钮再点一次会关闭）
export function popover(content, { x, y, anchor, level = 0, onClose, cls = '' } = {}) {
  if (anchor && stack[level] && stack[level].anchor === anchor) {
    closePopovers(level);
    return null;
  }
  closePopovers(level);
  const el = h(`<div class="popover ${cls}"></div>`);
  el.appendChild(content);
  placeAt(el, x, y, anchor ? anchor.getBoundingClientRect() : null);
  const p = { el, anchor, onClose };
  stack.push(p);
  return { el, close: () => closePopovers(stack.indexOf(p) < 0 ? stack.length : stack.indexOf(p)) };
}

// 菜单：items = [{ label, icon, shortcut, action, danger, disabled, checked, children }, '-', { header }]
export function menu(items, opts = {}) {
  const level = opts.level || 0;
  const root = h('<div class="menu"></div>');
  let subTimer = null;
  for (const it of items.filter(Boolean)) {
    if (it === '-') {
      root.appendChild(h('<div class="menu-sep"></div>'));
      continue;
    }
    if (it.header) {
      root.appendChild(h(`<div class="menu-header">${esc(it.header)}</div>`));
      continue;
    }
    const row = h(`<div class="menu-item ${it.danger ? 'danger' : ''} ${it.disabled ? 'disabled' : ''} ${it.checked ? 'checked' : ''}">
      <span class="menu-icon">${it.checked ? icon('check') : it.swatch ? `<i style="width:12px;height:12px;border-radius:50%;background:${it.swatch};box-shadow:inset 0 0 0 1px rgba(0,0,0,.15)"></i>` : it.icon ? icon(it.icon) : ''}</span>
      <span class="menu-label">${esc(it.label)}</span>
      ${it.shortcut ? `<span class="menu-shortcut">${esc(keyLabel(it.shortcut))}</span>` : ''}
      ${it.children ? icon('chevronRight', 'menu-arrow') : ''}
    </div>`);
    row.addEventListener('mouseenter', () => {
      clearTimeout(subTimer);
      subTimer = setTimeout(() => {
        if (!row.isConnected) return;
        if (it.children && !it.disabled) {
          const r = row.getBoundingClientRect();
          const sub = menu(typeof it.children === 'function' ? it.children() : it.children, { level: level + 1, x: r.right + 2, y: r.top - 5 });
          if (sub && sub.el.getBoundingClientRect().left < r.right) {
            sub.el.style.left = `${Math.max(8, r.left - sub.el.offsetWidth - 2)}px`;
          }
        } else closePopovers(level + 1);
      }, it.children ? 80 : 120);
    });
    row.addEventListener('click', (e) => {
      if (it.disabled || it.children) return;
      e.stopPropagation();
      closePopovers();
      it.action && it.action();
    });
    root.appendChild(row);
  }
  return popover(root, { x: opts.x, y: opts.y, anchor: opts.anchor, level, cls: 'menu-pop' });
}

export function contextMenu(e, items) {
  e.preventDefault();
  e.stopPropagation();
  return menu(items, { x: e.clientX, y: e.clientY });
}
