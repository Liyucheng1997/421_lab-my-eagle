const test = require('node:test');
const assert = require('node:assert/strict');
const load = import('../src/renderer/js/moments.js');

const at = (...a) => new Date(a[0], a[1] - 1, ...a.slice(2)).getTime();
const now = at(2026, 12, 24, 20);
const shot = (t, name = 'IMG_1.HEIC', more = {}) => ({ id: name + t, name, size: 1, album: '相机', time: t, ...more });

test('time taken: reported first, then the file name, then the saved time', async () => {
  const { timeFromName, photoTime, dayKey } = await load;
  const day = (name) => dayKey(timeFromName(name, now));
  assert.equal(timeFromName('IMG_20240501_091233.jpg', now), at(2024, 5, 1, 9, 12, 33));
  assert.equal(timeFromName('PXL_20240501_091233123.jpg', now), at(2024, 5, 1, 9, 12, 33));
  assert.equal(timeFromName('Screenshot_2024-05-01-09-12-33-88_abc.png', now), at(2024, 5, 1, 9, 12, 33));
  assert.equal(day('IMG-20240501-WA0007.jpg'), '2024-05-01');
  assert.equal(timeFromName('mmexport1714525953000.jpg', now), 1714525953000);
  for (const name of ['IMG_1234.HEIC', 'IMG_20241301_000000.jpg', 'IMG_20240231_000000.jpg', '123420240501999.jpg', 'IMG_20990101_000000.jpg', '月亮.jpg']) assert.equal(timeFromName(name, now), 0, name);
  assert.equal(photoTime({ name: 'IMG_20240501_091233.jpg', time: 5e11, saved: 6e11 }, now), 5e11);
  assert.equal(photoTime({ name: 'a.jpg', saved: 6e11 }, now), 6e11);
  assert.equal(photoTime({ name: 'a.jpg' }, now), 0);
});

test('annotate and sections: newest first, one section per day or month, undated last', async () => {
  const { annotate, sections, groupByDay } = await load;
  const list = annotate([shot(at(2024, 5, 1, 9)), shot(0, 'a.jpg'), shot(at(2024, 5, 1, 23, 59)), shot(at(2024, 5, 2, 0, 1)), shot(at(2023, 5, 1, 9))], true, now);
  assert.deepEqual(sections(list, 'day'), [{ key: '2024-05-02', start: 0, count: 1 }, { key: '2024-05-01', start: 1, count: 2 }, { key: '2023-05-01', start: 3, count: 1 }, { key: '', start: 4, count: 1 }]);
  assert.deepEqual(sections(list, 'month').map((s) => [s.key, s.count]), [['2024-05', 3], ['2023-05', 1], ['', 1]]);
  assert.deepEqual(sections(list, 'none'), [{ key: '', start: 0, count: 5 }]);
  assert.deepEqual(sections([], 'none'), []);
  assert.equal(groupByDay(list).size, 3);
});

test('camera roll: Android says so, old apps by album, Apple by inference', async () => {
  const { annotate } = await load;
  const camera = (items, ios) => Object.fromEntries(annotate(items, ios, now).map((p) => [p.name, p.camera]));
  assert.deepEqual(camera([shot(1e12, 'a.jpg', { camera: false }), shot(1e12, 'b.jpg'), shot(1e12, 'c.jpg', { album: 'WeiXin' })], false), { 'a.jpg': false, 'b.jpg': true, 'c.jpg': false });
  const may = at(2024, 5, 1), old = at(2015, 5, 1);
  assert.deepEqual(camera([shot(may, 'IMG_1.HEIC'), shot(may, 'IMG_2.JPG'), shot(may, 'IMG_3.PNG'), shot(may, 'IMG_4.JPG', { live: 9 }), shot(may, 'ABCD-12.JPG'), shot(old, 'IMG_5.JPG')], true),
    { 'IMG_1.HEIC': true, 'IMG_2.JPG': false, 'IMG_3.PNG': false, 'IMG_4.JPG': true, 'ABCD-12.JPG': false, 'IMG_5.JPG': true });
});

test('pick: a long burst does not crowd out the other moments', async () => {
  const { annotate, pick } = await load;
  const burst = Array.from({ length: 200 }, (_, i) => shot(at(2024, 5, 1, 9, 0, i), `IMG_${i}.HEIC`));
  const others = [shot(at(2024, 5, 1, 13), 'noon.jpg'), shot(at(2024, 5, 1, 21), 'night.jpg')];
  const list = annotate([...burst, ...others], true, now);
  const got = pick(list, 16);
  assert.equal(got.length, 16);
  assert.ok(got.some((p) => p.name === 'noon.jpg') && got.some((p) => p.name === 'night.jpg'));
  assert.deepEqual(got.map((p) => p.t), [...got.map((p) => p.t)].sort((a, b) => a - b));
  assert.equal(new Set(got).size, 16);
  assert.equal(pick(others.map((p) => ({ ...p, t: p.time, day: 'x' })), 16).length, 2);
  // More moments than places: still spread over the whole month.
  const month = annotate(Array.from({ length: 31 * 3 }, (_, i) => shot(at(2024, 5, 1 + (i % 31), 8 + 5 * Math.floor(i / 31)), `m${i}.jpg`)), true, now);
  const m = pick(month, 24);
  assert.equal(m.length, 24);
  assert.ok(m[0].day <= '2024-05-02' && m[23].day >= '2024-05-30');
});

test('deal: different days, avoids recent cards while there are others', async () => {
  const { annotate, deal, printOf } = await load;
  const list = annotate([...Array.from({ length: 50 }, (_, i) => shot(at(2024, 5, 1, 9, i), `a${i}.jpg`)), shot(at(2024, 6, 1), 'b.jpg'), shot(at(2024, 7, 1), 'c.jpg'), shot(at(2024, 8, 1), 'd.jpg')], false, now);
  for (let i = 0; i < 50; i++) {
    const cards = deal(list, 3);
    assert.equal(new Set(cards.map((p) => p.day)).size, 3);
  }
  const recent = new Set([list.find((p) => p.name === 'b.jpg')].map(printOf));
  for (let i = 0; i < 50; i++) assert.ok(!deal(list, 3, recent).some((p) => p.name === 'b.jpg'));
  assert.equal(deal(list.filter((p) => p.day === '2024-05-01'), 3).length, 3);
  assert.equal(deal(list.slice(0, 1), 3, new Set([printOf(list[0])])).length, 1);
  assert.deepEqual(deal([], 3), []);
  assert.ok(deal(list, 3, new Set(), () => 0.999999999).every(Boolean));
});

test('wording', async () => {
  const { ago, dayLabel, monthLabel, sameDay } = await load;
  assert.equal(ago('2026-12-24', now), '今天');
  assert.equal(ago('2026-12-23', now), '昨天');
  assert.equal(ago('2023-12-24', now), '3 年前的今天');
  assert.equal(ago('2025-05-01', now), '1 年 7 个月前');
  assert.equal(ago('2026-11-24', now), '30 天前');
  assert.equal(ago('2026-10-30', now), '1 个月前');
  assert.equal(dayLabel('2026-12-24', now), '今天 星期四');
  assert.equal(dayLabel('2024-05-01', now), '2024年5月1日 星期三');
  assert.equal(monthLabel('2024-05'), '2024年5月');
  assert.deepEqual(sameDay(new Map([['2026-12-24', 1], ['2024-12-24', 1], ['2025-12-24', 1], ['2025-12-23', 1]]), now), ['2025-12-24', '2024-12-24']);
});
