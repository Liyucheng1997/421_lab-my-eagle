// 手机照片的时间：拍摄日期从哪来、怎么按天 / 按月分组、回顾挑哪几张、抽卡抽哪张。
// 这里只有计算，不碰界面（tests/moments.test.js 直接测它）。
const DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// ---------- 拍摄时间 ----------
// 文件名里的日期：IMG_20240501_091233、Screenshot_2024-05-01-09-12-33、mmexport1714525953000（微信，毫秒）
export function timeFromName(name, now = Date.now()) {
  const s = String(name || '');
  const ok = (t) => (t > 0 && t < now + DAY ? t : 0);
  const ms = /(?<!\d)(1\d{12})(?!\d)/.exec(s);
  if (ms && ok(+ms[1])) return +ms[1];
  const m = /(?<!\d)(19[89]\d|20\d\d)([-_.]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?:[-_ .T]*([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d)\d{0,3})?(?!\d)/.exec(s);
  if (!m) return 0;
  const d = new Date(+m[1], +m[3] - 1, +m[4], +(m[5] ?? 12), +(m[6] ?? 0), +(m[7] ?? 0));
  return d.getMonth() === +m[3] - 1 ? ok(d.getTime()) : 0;
}

export const photoTime = (p, now = Date.now()) => (p.time && p.time < now + DAY ? p.time : timeFromName(p.name, now) || (p.saved && p.saved < now + DAY ? p.saved : 0));

// 素材库里的素材：文件里自带的 → 从手机存进来时手机说的 → 文件名里的日期。from 说明是哪来的
export function takenOf(it, now = Date.now()) {
  const own = it.taken ? new Date(it.taken).getTime() : 0; // 不带时区的文字按当地时间读，见 src/main/taken.js
  if (own > 0) return { t: own, from: 'file' };
  if (it.takenAt > 0 && it.takenAt < now + DAY) return { t: it.takenAt, from: 'phone' };
  const t = timeFromName(it.name, now);
  return { t, from: t ? 'name' : '' };
}

export function dayKey(t) {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const monthOf = (day) => day.slice(0, 7);
export const dateOf = (day) => new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +(day.slice(8, 10) || 1));

export const isVideo = (p) => /\.(mov|mp4|m4v|3gp|mkv|webm)$/i.test(p.name); // 和 src/main/phone.js 的一致

// 相机拍的还是存下来的。安卓会直接告诉我们（DCIM/Camera）；旧版手机端看相册名。
// 苹果设备不说，只能推断：IMG_ 开头的 HEIC、DNG、实况照片是相机拍的；JPG 只有在当月没有 HEIC 时才算
// （手机设成“兼容性最佳”或早年的照片），否则多半是别人发来、从应用里存下的。截图是 PNG，不算。IMG_ 开头的 MOV 是自己拍的视频。
function markCamera(list, ios) {
  if (!ios) {
    for (const p of list) if (p.camera === undefined) p.camera = /^(camera|相机|\d{3}(andro|media)\w*)$/i.test(p.album);
    return;
  }
  const native = (p) => /^IMG_E?\d+\.(hei[cf]|dng)$/i.test(p.name) || (p.live && /^IMG_/i.test(p.name));
  const months = new Set(list.filter(native).map((p) => monthOf(p.day)));
  for (const p of list) p.camera = !!native(p) || /^IMG_E?\d+\.mov$/i.test(p.name) || (/^IMG_E?\d+\.jpe?g$/i.test(p.name) && !months.has(monthOf(p.day)));
}

// 手机发来的索引 → 带上拍摄时间 t、日期 day、是否相机照片，新的在前；没有日期的放最后
export function annotate(items, ios, now = Date.now()) {
  const list = items.map((p) => {
    const t = photoTime(p, now);
    return { ...p, t, day: dayKey(t) };
  });
  markCamera(list, ios);
  return list.sort((a, b) => b.t - a.t);
}

// 已按时间排好的照片分成一段一段：mode 是 day / month / none
export function sections(list, mode) {
  if (mode === 'none') return list.length ? [{ key: '', start: 0, count: list.length }] : [];
  const out = [];
  list.forEach((p, i) => {
    const key = mode === 'month' ? monthOf(p.day) : p.day;
    const last = out[out.length - 1];
    if (last && last.key === key) last.count++;
    else out.push({ key, start: i, count: 1 });
  });
  return out;
}

export function groupByDay(list) {
  const days = new Map();
  for (const p of list) {
    if (!p.day) continue;
    if (days.has(p.day)) days.get(p.day).push(p);
    else days.set(p.day, [p]);
  }
  return days;
}

// ---------- 说法 ----------
export function dayLabel(day, now = Date.now()) {
  if (!day) return '日期未知';
  const d = dateOf(day);
  const week = WEEK[d.getDay()];
  if (day === dayKey(now)) return `今天 ${week}`;
  if (day === dayKey(now - DAY)) return `昨天 ${week}`;
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()}年`;
  return `${year}${d.getMonth() + 1}月${d.getDate()}日 ${week}`;
}
export const monthLabel = (month) => (month ? `${+month.slice(0, 4)}年${+month.slice(5, 7)}月` : '日期未知');
export const clock = (t) => (t ? `${pad(new Date(t).getHours())}:${pad(new Date(t).getMinutes())}` : '');

export function ago(day, now = Date.now()) {
  if (!day) return '';
  const a = dateOf(day);
  const b = dateOf(dayKey(now));
  const days = Math.round((b - a) / DAY);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 31) return `${days} 天前`;
  let months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
  if (b.getDate() < a.getDate()) months--;
  if (months < 12) return `${Math.max(1, months)} 个月前`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!rest) return a.getMonth() === b.getMonth() && a.getDate() === b.getDate() ? `${years} 年前的今天` : `${years} 年前`;
  return `${years} 年 ${rest} 个月前`;
}

// ---------- 挑照片 ----------
const spread = (list, n) => (n >= list.length ? [...list] : Array.from({ length: n }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / n)]));

// 从一天 / 一个月里挑出最多 limit 张给 AI 看：先按“隔了 45 分钟以上”切成一个个片段，
// 每个片段都有代表，照片多的片段多给几张；这样连拍几十张的时刻不会把别的时刻挤掉。
export function pick(photos, limit) {
  const list = [...photos].sort((a, b) => a.t - b.t);
  if (list.length <= limit) return list;
  const parts = [];
  for (const p of list) {
    const last = parts[parts.length - 1];
    if (last && p.day === last[last.length - 1].day && p.t - last[last.length - 1].t < 45 * 60000) last.push(p);
    else parts.push([p]);
  }
  const chosen = spread(parts, limit);
  const quota = chosen.map(() => 1);
  for (let left = limit - chosen.length; left > 0; left--) {
    let best = -1;
    chosen.forEach((part, i) => {
      if (quota[i] < part.length && (best < 0 || part.length / quota[i] > chosen[best].length / quota[best])) best = i;
    });
    if (best < 0) break;
    quota[best]++;
  }
  return chosen.flatMap((part, i) => {
    const shot = part.filter((p) => p.camera); // 同一片段里，自己拍的优先于截图和存图
    return spread(shot.length >= quota[i] ? shot : part, quota[i]);
  });
}

// 往年同一天，按年份从近到远；不含今年今天
export function sameDay(days, now = Date.now()) {
  const today = dayKey(now);
  return [...days.keys()].filter((d) => d.slice(5) === today.slice(5) && d < today).sort().reverse();
}

// 抽卡：先随机挑日子，再从那天里挑一张。直接在全部照片里抽的话，总会抽到拍了几百张的那几天。
// recent 是最近抽过的（照片指纹），有别的可抽时避开。
export function deal(photos, count, recent = new Set(), rand = Math.random) {
  const at = (list) => list[Math.min(list.length - 1, Math.floor(rand() * list.length))];
  let pool = photos.filter((p) => !recent.has(printOf(p)));
  if (pool.length < count) pool = photos;
  const byDay = new Map();
  for (const p of pool) byDay.has(p.day) ? byDay.get(p.day).push(p) : byDay.set(p.day, [p]);
  const days = [...byDay.values()];
  const cards = [];
  while (cards.length < count && days.length) {
    const i = Math.min(days.length - 1, Math.floor(rand() * days.length));
    cards.push(at(days.splice(i, 1)[0]));
  }
  const rest = pool.filter((p) => !cards.includes(p));
  while (cards.length < count && rest.length) cards.push(rest.splice(Math.min(rest.length - 1, Math.floor(rand() * rest.length)), 1)[0]);
  return cards;
}

// ---------- 指纹 ----------
// 手机给照片的编号每次连接都可能变（苹果设备必变），存下来的回顾要靠名称 + 大小 + 时间认照片
export function hash(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}
export const printOf = (p) => hash(`${p.name}|${p.size}|${p.t}`);
