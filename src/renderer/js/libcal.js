// 素材库的日历，占着最右边信息面板的位置：当前文件夹 / 标签 / 搜索结果里的素材按拍摄日期排成时间线，点日历跳到那天
import { h, esc, bus, fmtNum, kindOf, needsDecode } from './util.js';
import { state, select, setGroup, setFileDates, calendarOpen, taken } from './store.js';
import { groupByDay, dayLabel } from './moments.js';
import { createCalendar } from './calendar.js';
import { jumpToDay } from './grid.js';

const coverUrl = (it) => it.thumbUrl || (kindOf(it.ext) === 'image' && !needsDecode(it) ? it.fileUrl : '');
const GROUPS = [['day', '按天'], ['month', '按月'], ['none', '平铺']];

export function initCalendar(container) {
  const el = h(`<aside class="rail lib-rail hidden">
    <div class="seg" data-a="dates">
      <button data-v="0" title="照片里自带的、手机记录的，或文件名里的日期">拍摄日期</button>
      <button data-v="1" title="没有拍摄日期的素材，按文件的修改日期排进来。AI 图一般就是生成日期；导出、拷贝过的文件可能不准">含文件日期</button>
    </div>
    <div class="rail-day"></div>
    <div class="seg" data-a="group">${GROUPS.map(([k, label]) => `<button data-v="${k}">${label}</button>`).join('')}</div>
    <p class="rail-note"></p>
  </aside>`);
  const q = (s) => el.querySelector(s);
  let days = new Map();
  let at = ''; // 时间线正看到哪天；日历没开着时也记着，打开就翻到那天

  const cal = createCalendar({
    thumb: (it) => (coverUrl(it) ? Promise.resolve(coverUrl(it)) : Promise.reject(Error('没有缩略图'))),
    good: coverUrl,
    unit: () => '项',
    jump: (day) => jumpToDay((at = day)),
    onFocus: drawDay,
  });
  q('[data-a=dates]').after(cal.el);

  function drawDay() {
    const box = q('.rail-day');
    const list = days.get(cal.current());
    if (!list) return box.replaceChildren();
    const byFile = list.filter((it) => !taken(it).t).length;
    box.innerHTML = `<div class="t"><b>${esc(dayLabel(cal.current()))}</b><span>${fmtNum(list.length)} 项</span></div>
      ${byFile ? `<small>${byFile === list.length ? '' : `其中 ${fmtNum(byFile)} 项`}是文件日期，不一定是拍摄日期</small>` : ''}
      <button class="btn">选中这一天</button>`;
    box.querySelector('button').onclick = () => select(list.map((it) => it.id));
  }

  function draw() {
    const on = calendarOpen();
    const opening = on && el.classList.contains('hidden');
    el.classList.toggle('hidden', !on);
    document.getElementById('app').classList.toggle('with-cal', on);
    if (!on) return;
    for (const b of el.querySelectorAll('[data-a=dates] button')) b.classList.toggle('active', (b.dataset.v === '1') === state.fileDates);
    for (const b of el.querySelectorAll('[data-a=group] button')) b.classList.toggle('active', b.dataset.v === state.group);
    days = groupByDay(state.view);
    cal.update(days);
    if (opening && days.has(at)) cal.focus(at);
    drawDay();
    const undated = state.view.reduce((n, it) => n + !it.day, 0);
    q('.rail-note').textContent = state.takenLeft ? `正在读取拍摄时间，还剩 ${fmtNum(state.takenLeft)} 个文件…` : undated ? `${fmtNum(undated)} 项没有日期，排在最后。` : '';
  }

  q('[data-a=dates]').onclick = (e) => {
    const on = e.target.dataset.v === '1';
    if (e.target.dataset.v && on !== state.fileDates) setFileDates(on);
  };
  q('[data-a=group]').onclick = (e) => {
    if (!e.target.dataset.v || e.target.dataset.v === state.group) return;
    const day = cal.current();
    setGroup(e.target.dataset.v);
    if (day) jumpToDay(day); // 换分组方式，人还停在原来那天
  };
  bus.on('timeline:at', (day) => {
    at = day;
    if (calendarOpen()) cal.focus(day);
  });
  bus.on('calendar', draw);
  bus.on('view', draw);
  container.appendChild(el);
  draw();
}
