// 手机页右侧的“时光”栏：范围（相机相册 / 全部照片）、日历、回顾入口、抽卡入口
import { h, esc, fmtNum } from './util.js';
import { icon } from './icons.js';
import { dayKey, monthOf, monthLabel, dayLabel, sameDay, isVideo } from './moments.js';
import { createCalendar } from './calendar.js';

// host 由 phone.js 提供：scope()、setScope(key)、photos() / days()（不含视频，回顾只看照片）、thumb(id)、jump(day)、recall(spec)、draw()、note()
export function createRail(host) {
  const el = h(`<aside class="rail">
    <div class="seg rail-scope"></div>
    <div class="rail-day"></div>
    <button class="rail-row rail-years hidden">${icon('clock')}<span><b>往年今天</b><small></small></span>${icon('chevronRight')}</button>
    <button class="rail-row rail-draw"><span class="fan"><i></i><i></i><i></i></span><span><b>抽一张老照片</b><small>随机抽一张，听 AI 讲讲当时</small></span>${icon('chevronRight')}</button>
    <p class="rail-note"></p>
  </aside>`);
  const q = (s) => el.querySelector(s);
  let days = new Map(); // 日期 → 当天照片（新的在前）
  let done = new Set(); // 做过回顾的日子和月份

  const unit = (list) => (list.some(isVideo) ? '项' : '张');
  const cal = createCalendar({ thumb: (p) => host.thumb(p.id), unit, jump: host.jump, onFocus: drawDay });
  el.querySelector('.rail-scope').after(cal.el);

  function drawDay() {
    const box = q('.rail-day');
    const focus = cal.current();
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

  function drawScope() {
    const { key, options } = host.scope();
    const box = q('.rail-scope');
    box.innerHTML = options.map((o) => `<button data-k="${esc(o.key)}" class="${o.key === key ? 'active' : ''}" ${o.count ? '' : 'disabled'} title="${fmtNum(o.count)} 项">${esc(o.label)}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => (b.onclick = () => host.setScope(b.dataset.k)));
  }

  function update(next) {
    days = next;
    drawScope();
    cal.update(days);
    drawDay();
    const years = sameDay(host.days());
    q('.rail-years').classList.toggle('hidden', !years.length);
    q('.rail-years small').textContent = years.length ? `${years.slice(0, 3).map((d) => d.slice(0, 4)).join('、')}${years.length > 3 ? ` 等 ${years.length} 年` : ' 年'}的今天也拍了照片` : '';
    q('.rail-draw').disabled = !host.photos().length;
    q('.rail-note').textContent = host.note();
  }

  q('.rail-years').onclick = () => host.recall({ type: 'years', key: dayKey(Date.now()).slice(5) });
  q('.rail-draw').onclick = () => host.draw();

  return {
    el,
    update,
    focus: cal.focus,
    current: cal.current,
    setDone(set) {
      done = set;
      cal.setDone(set);
      drawDay();
    },
  };
}
