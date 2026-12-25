// 手机页右侧的“时光”栏：范围（相机相册 / 全部照片）、日历、回顾入口、抽卡入口
import { h, esc, fmtNum } from './util.js';
import { icon } from './icons.js';
import { dayKey, monthOf, monthLabel, dayLabel, dateOf, sameDay, isVideo } from './moments.js';

// host 由 phone.js 提供：scope()、setScope(key)、photos() / days()（不含视频，回顾只看照片）、thumb(id)、jump(day)、recall(spec)、draw()、note()
export function createRail(host) {
  const el = h(`<aside class="rail">
    <div class="seg rail-scope"></div>
    <div class="cal">
      <div class="cal-head"><button class="cal-title" title="选择年月"></button><i></i>
        <button class="icon-btn" data-a="prev" title="上一个有照片的月份">${icon('chevronLeft')}</button>
        <button class="icon-btn" data-a="next" title="下一个有照片的月份">${icon('chevronRight')}</button></div>
      <div class="cal-body"></div>
    </div>
    <div class="rail-day"></div>
    <button class="rail-row rail-years hidden">${icon('clock')}<span><b>往年今天</b><small></small></span>${icon('chevronRight')}</button>
    <button class="rail-row rail-draw"><span class="fan"><i></i><i></i><i></i></span><span><b>抽一张老照片</b><small>随机抽一张，听 AI 讲讲当时</small></span>${icon('chevronRight')}</button>
    <p class="rail-note"></p>
  </aside>`);
  const q = (s) => el.querySelector(s);
  const body = q('.cal-body');
  let days = new Map(); // 日期 → 当天照片（新的在前）
  let counts = new Map(); // 月份 → 几项（照片和视频）
  let months = []; // 有照片的月份，旧的在前
  let month = ''; // 日历正翻到的月份
  let focus = ''; // 当前这一天
  let year = 0; // 年月选择器翻到的年份；0 = 显示日历
  let done = new Set(); // 做过回顾的日子和月份

  const month1 = () => month || monthOf(dayKey(Date.now()));

  const coverOf = (list) => {
    const shots = list.filter((p) => p.camera);
    return (shots.length ? shots : list)[Math.floor((shots.length || list.length) / 2)];
  };
  const unit = (list) => (list.some(isVideo) ? '项' : '张');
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
        host.thumb(coverOf(list).id).then((url) => {
          if (!cell.isConnected) return;
          const img = new Image();
          img.alt = '';
          img.onload = () => cell.classList.add('cover');
          img.src = url;
          cell.prepend(img);
        }, () => {});
        cell.onclick = () => {
          setFocus(key);
          host.jump(key);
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
      const first = [...days.keys()].filter((d) => monthOf(d) === month).sort().pop();
      setFocus(first);
      host.jump(first);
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

  function drawDay() {
    const box = q('.rail-day');
    const list = days.get(focus);
    if (!list) return box.replaceChildren();
    const m = monthOf(focus);
    const shots = host.photos().filter((p) => p.day && monthOf(p.day) === m).length; // 只有视频的日子和月份没有回顾
    box.innerHTML = `<div class="t"><b>${esc(dayLabel(focus))}</b><span>${fmtNum(list.length)} ${unit(list)}</span></div>
      ${list.every(isVideo) ? '' : `<button class="btn btn-primary" data-a="day">${icon('sparkles')}${done.has(focus) ? '再看这天的回顾' : '回顾这一天'}</button>`}
      ${shots ? `<button class="btn" data-a="month">${done.has(m) ? '再看' : '回顾'}${monthLabel(m)}<small>${fmtNum(shots)} 张</small></button>` : ''}`;
    box.querySelector('[data-a=day]')?.addEventListener('click', () => host.recall({ type: 'day', key: focus }));
    box.querySelector('[data-a=month]')?.addEventListener('click', () => host.recall({ type: 'month', key: m }));
  }

  // 时间线滚到哪天，日历就跟到哪天
  function setFocus(day) {
    if (!day || day === focus) return;
    focus = day;
    drawDay();
    if (year) return;
    if (monthOf(day) !== month) {
      month = monthOf(day);
      return drawCal();
    }
    body.querySelector('.cal-day.on')?.classList.remove('on');
    body.querySelector(`[data-day="${day}"]`)?.classList.add('on');
  }

  function drawScope() {
    const { key, options } = host.scope();
    const box = q('.rail-scope');
    box.innerHTML = options.map((o) => `<button data-k="${esc(o.key)}" class="${o.key === key ? 'active' : ''}" ${o.count ? '' : 'disabled'} title="${fmtNum(o.count)} 项">${esc(o.label)}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => (b.onclick = () => host.setScope(b.dataset.k)));
  }

  function update(next) {
    days = next;
    counts = new Map();
    for (const [day, list] of days) counts.set(monthOf(day), (counts.get(monthOf(day)) || 0) + list.length);
    months = [...counts.keys()].sort();
    if (!days.has(focus)) focus = '';
    if (!focus && days.size) focus = days.keys().next().value; // 最新的一天
    if (!counts.has(month)) month = focus ? monthOf(focus) : '';
    if (year && !months.length) year = 0;
    drawScope();
    drawCal();
    drawDay();
    const years = sameDay(host.days());
    q('.rail-years').classList.toggle('hidden', !years.length);
    q('.rail-years small').textContent = years.length ? `${years.slice(0, 3).map((d) => d.slice(0, 4)).join('、')}${years.length > 3 ? ` 等 ${years.length} 年` : ' 年'}的今天也拍了照片` : '';
    q('.rail-draw').disabled = !host.photos().length;
    q('.rail-note').textContent = host.note();
  }

  q('[data-a=prev]').onclick = () => step(-1);
  q('[data-a=next]').onclick = () => step(1);
  q('.cal-title').onclick = () => {
    if (!months.length) return;
    year = year ? 0 : +month1().slice(0, 4);
    drawCal();
  };
  q('.cal').addEventListener('wheel', (e) => {
    e.preventDefault();
    if (Math.abs(e.deltaY) >= 20) step(e.deltaY < 0 ? -1 : 1);
  }, { passive: false });
  q('.rail-years').onclick = () => host.recall({ type: 'years', key: dayKey(Date.now()).slice(5) });
  q('.rail-draw').onclick = () => host.draw();

  return {
    el,
    update,
    focus: setFocus,
    current: () => focus,
    setDone(set) {
      done = set;
      drawDay();
      if (!year) drawCal();
    },
  };
}
