// 月历：有照片的日子用当天的照片做封面，点一下跳到那天；点年月可以直接选月份。
// 手机页的“时光”栏（rail.js）和素材库的日历栏（libcal.js）共用
import { h, fmtNum } from './util.js';
import { icon } from './icons.js';
import { dayKey, monthOf, monthLabel, dayLabel, dateOf } from './moments.js';

// thumb(item) → Promise<图片地址>；unit(list) → 量词；jump(day) 点了某天；onFocus(day) 当前这一天变了
// good(item)：优先拿来当封面的
export function createCalendar({ thumb, unit, jump, onFocus, good = (p) => p.camera }) {
  const el = h(`<div class="cal">
    <div class="cal-head"><button class="cal-title" title="选择年月"></button><i></i>
      <button class="icon-btn" data-a="prev" title="上一个有照片的月份">${icon('chevronLeft')}</button>
      <button class="icon-btn" data-a="next" title="下一个有照片的月份">${icon('chevronRight')}</button></div>
    <div class="cal-body"></div>
  </div>`);
  const q = (s) => el.querySelector(s);
  const body = q('.cal-body');
  let days = new Map(); // 日期 → 当天照片
  let counts = new Map(); // 月份 → 几项
  let months = []; // 有照片的月份，旧的在前
  let month = ''; // 日历正翻到的月份
  let focus = ''; // 当前这一天
  let year = 0; // 年月选择器翻到的年份；0 = 显示日历
  let done = new Set(); // 做过回顾的日子（只有手机页有）

  const month1 = () => month || monthOf(dayKey(Date.now()));

  const coverOf = (list) => {
    const shots = list.filter(good);
    return (shots.length ? shots : list)[Math.floor((shots.length || list.length) / 2)];
  };
  let drawn = '';
  function cells() {
    // 索引分批到达时会反复更新；这个月没变就不重画，免得封面闪、也免得白白向手机要图
    const sign = [month1(), focus, dayKey(Date.now()), ...[...days].filter(([d]) => monthOf(d) === month1()).map(([d, list]) => `${d}:${list.length}:${coverOf(list).id}:${done.has(d)}`)].join('|');
    if (sign === drawn && !body.classList.contains('cal-months')) return;
    drawn = sign;
    const first = dateOf(month1());
    const blank = (first.getDay() + 6) % 7; // 周一开头
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const today = dayKey(Date.now());
    body.className = 'cal-body';
    body.innerHTML = '一二三四五六日'.split('').map((w) => `<span class="w">${w}</span>`).join('') + '<span></span>'.repeat(blank);
    for (let d = 1; d <= last; d++) {
      const key = `${month1()}-${String(d).padStart(2, '0')}`;
      const list = days.get(key);
      const cell = h(`<button class="cal-day${list ? ' has' : ''}${key === today ? ' today' : ''}${key === focus ? ' on' : ''}" ${list ? '' : 'disabled'} data-day="${key}"><b>${d}</b></button>`);
      if (list) {
        cell.title = `${dayLabel(key)} · ${fmtNum(list.length)} ${unit(list)}${done.has(key) ? ' · 回顾过' : ''}`;
        if (done.has(key)) cell.appendChild(h('<i class="dot"></i>'));
        thumb(coverOf(list)).then((url) => {
          if (!cell.isConnected) return;
          const img = new Image();
          img.alt = '';
          img.onload = () => cell.classList.add('cover');
          img.src = url;
          cell.prepend(img);
        }, () => {});
        cell.onclick = () => {
          setFocus(key);
          jump(key);
        };
      }
      body.appendChild(cell);
    }
  }

  function picker() {
    const years = [...new Set(months.map((m) => +m.slice(0, 4)))];
    const max = Math.max(1, ...counts.values());
    body.className = 'cal-body cal-months';
    body.innerHTML = Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      const n = counts.get(key) || 0;
      return `<button data-m="${key}" class="${key === month ? 'on' : ''}" ${n ? '' : 'disabled'} title="${n ? `${fmtNum(n)} 项` : '没有照片'}"><b>${i + 1}月</b><small>${n ? fmtNum(n) : ''}</small><i style="width:${n ? Math.max(8, Math.round((n / max) * 100)) : 0}%"></i></button>`;
    }).join('');
    body.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => {
      month = b.dataset.m;
      year = 0;
      const first = [...days.keys()].find((d) => monthOf(d) === month); // 这个月里排在最前的一天
      setFocus(first);
      jump(first);
      drawCal();
    }));
    q('[data-a=prev]').disabled = !years.some((y) => y < year);
    q('[data-a=next]').disabled = !years.some((y) => y > year);
  }

  function drawCal() {
    q('.cal-title').innerHTML = `${year ? `${year}年` : monthLabel(month1())}${icon('chevronDown')}`;
    q('.cal-title').classList.toggle('open', !!year);
    if (year) return picker();
    q('[data-a=prev]').disabled = !months.some((m) => m < month1());
    q('[data-a=next]').disabled = !months.some((m) => m > month1());
    cells();
  }
  function step(dir) {
    const list = year ? [...new Set(months.map((m) => +m.slice(0, 4)))] : months;
    const now = year || month1();
    const to = dir < 0 ? list.filter((m) => m < now).pop() : list.find((m) => m > now);
    if (!to) return;
    if (year) year = to;
    else month = to;
    drawCal();
  }

  // 时间线滚到哪天，日历就跟到哪天
  function setFocus(day) {
    if (!day || day === focus) return;
    focus = day;
    onFocus(day);
    if (year) return;
    if (monthOf(day) !== month) {
      month = monthOf(day);
      return drawCal();
    }
    body.querySelector('.cal-day.on')?.classList.remove('on');
    body.querySelector(`[data-day="${day}"]`)?.classList.add('on');
  }

  function update(next) {
    days = next;
    counts = new Map();
    for (const [day, list] of days) counts.set(monthOf(day), (counts.get(monthOf(day)) || 0) + list.length);
    months = [...counts.keys()].sort();
    if (!days.has(focus)) focus = '';
    if (!focus && days.size) focus = days.keys().next().value; // 排在最前的一天
    if (!counts.has(month)) month = focus ? monthOf(focus) : '';
    if (year && !months.length) year = 0;
    drawCal();
  }

  q('[data-a=prev]').onclick = () => step(-1);
  q('[data-a=next]').onclick = () => step(1);
  q('.cal-title').onclick = () => {
    if (!months.length) return;
    year = year ? 0 : +month1().slice(0, 4);
    drawCal();
  };
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (Math.abs(e.deltaY) >= 20) step(e.deltaY < 0 ? -1 : 1);
  }, { passive: false });

  return {
    el,
    update,
    focus: setFocus,
    current: () => focus,
    setDone(set) {
      done = set;
      if (!year) drawCal();
    },
  };
}
