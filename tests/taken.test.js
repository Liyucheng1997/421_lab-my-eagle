const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readTaken, wall } = require('../src/main/taken');
const load = import('../src/renderer/js/moments.js');

// 只含拍摄时间的 EXIF：IFD0 → Exif IFD → DateTimeOriginal；另带一个修图软件写的 DateTime
function tiff(taken, { be = false, tag = 0x9003, edited } = {}) {
  const b = Buffer.alloc(120);
  const u16 = (v, o) => (be ? b.writeUInt16BE(v, o) : b.writeUInt16LE(v, o));
  const u32 = (v, o) => (be ? b.writeUInt32BE(v, o) : b.writeUInt32LE(v, o));
  const entry = (o, id, type, count, value) => { u16(id, o); u16(type, o + 2); u32(count, o + 4); u32(value, o + 8); };
  b.write(be ? 'MM' : 'II', 0, 'latin1');
  u16(42, 2);
  u32(8, 4);
  u16(2, 8);
  entry(10, 0x132, 2, 20, 96);
  entry(22, 0x8769, 4, 1, 40);
  u16(1, 40);
  entry(42, tag, 2, 20, 64);
  b.write(taken, 64, 'latin1');
  b.write(edited || '2020:01:01 00:00:00', 96, 'latin1');
  return b;
}
const exif = (...a) => Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff(...a)]);
const box = (type, ...body) => {
  const all = Buffer.concat(body);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(all.length + 8, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, all]);
};
const mvhd = (iso) => {
  const b = Buffer.alloc(100);
  b.writeUInt32BE(iso ? Date.parse(iso) / 1000 + 2082844800 : 0, 4);
  return box('mvhd', b);
};
function files(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-taken-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  return (ext, ...parts) => {
    const file = path.join(dir, `${++n}.${ext}`);
    fs.writeFileSync(file, Buffer.concat(parts.map((p) => Buffer.from(p))));
    return readTaken(file, ext);
  };
}
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 126]);
const PNG = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');

test('photos: time taken comes from EXIF, never from the "last edited" field', async (t) => {
  const at = files(t);
  assert.equal(await at('jpg', JPG, exif('2024:05:01 23:58:01')), '2024-05-01T23:58:01');
  assert.equal(await at('jpg', JPG, exif('2024:05:01 23:58:01', { be: true })), '2024-05-01T23:58:01');
  assert.equal(await at('jpg', JPG, exif('2024:05:01 09:00:00', { tag: 0x9004 })), '2024-05-01T09:00:00');
  assert.equal(await at('jpg', JPG, exif('2024:05:01 09:00:00', { tag: 0x9999 })), '');
  assert.equal(await at('jpg', JPG, exif('0000:00:00 00:00:00')), '');
  assert.equal(await at('jpg', JPG, 'nothing here'), '');
  assert.equal(await at('jpg', PNG, 'eXIf', tiff('2024:05:01 09:00:00')), '2024-05-01T09:00:00'); // 扩展名不对也认
  assert.equal(await at('png', PNG, 'eXIf', tiff('2024:05:01 09:00:00')), '2024-05-01T09:00:00');
  assert.equal(await at('dng', tiff('2024:05:01 09:00:00')), '2024-05-01T09:00:00');
  assert.equal(await at('jpg', JPG, '<x exif:DateTimeOriginal="2024-05-01T09:00:00+02:00"/>'), '2024-05-01T09:00:00');
  assert.equal(await at('jpg', JPG, '<x xmp:CreateDate="2024-05-01T09:00:00+02:00"/>'), ''); // 画作扫描、导出的日子
});

test('EXIF far from the start of the file: HEIC anywhere, WebP at the end', async (t) => {
  const at = files(t);
  const far = Buffer.alloc(300000, 1);
  assert.equal(await at('heic', box('ftyp', Buffer.from('heic')), far, exif('2024:05:01 09:00:00'), far), '2024-05-01T09:00:00');
  assert.equal(await at('webp', 'RIFF1234WEBP', far, 'EXIF1234', tiff('2024:05:01 09:00:00')), '2024-05-01T09:00:00');
});

test('videos: local time from Apple devices, else UTC; index may be at the end', async (t) => {
  const at = files(t);
  const data = box('mdat', Buffer.alloc(200000));
  assert.equal(await at('mp4', data, box('moov', mvhd('2024-05-01T07:12:33Z'))), '2024-05-01T07:12:33Z');
  assert.equal(await at('mov', data, box('moov', mvhd('2025-01-01T00:00:00Z'), Buffer.from('com.apple.quicktime.creationdate....2024-05-01T23:12:33+0200'))), '2024-05-01T23:12:33');
  assert.equal(await at('mp4', box('moov', mvhd(0))), '');
  assert.equal(await at('mp4', 'not a video at all'), '');
  assert.equal(await at('txt', 'Exif'), '');
});

test('impossible dates are ignored', () => {
  for (const s of ['2024:02:30 10:00:00', '1900:01:01 00:00:00', '2999:01:01 00:00:00', '2024:05:01 25:00:00', '', null]) assert.equal(wall(s), '', String(s));
});

test('library items: file, then phone, then file name; wall-clock time keeps its day in any time zone', async () => {
  const { takenOf, dayKey } = await load;
  const now = new Date(2026, 11, 24).getTime();
  const it = { name: 'IMG_20230102_101112', takenAt: new Date(2024, 1, 2).getTime(), taken: '2025-03-04T23:59:00' };
  assert.deepEqual([takenOf(it, now).from, dayKey(takenOf(it, now).t)], ['file', '2025-03-04']);
  assert.deepEqual([takenOf({ ...it, taken: '' }, now).from, dayKey(takenOf({ ...it, taken: '' }, now).t)], ['phone', '2024-02-02']);
  assert.deepEqual([takenOf({ name: it.name }, now).from, dayKey(takenOf({ name: it.name }, now).t)], ['name', '2023-01-02']);
  assert.deepEqual(takenOf({ name: '月亮' }, now), { t: 0, from: '' });
});

test('library: phone time is saved with the item; time read from files stays in the local cache', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-lib-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = require('../src/main/library');
  let told;
  const read = new Promise((r) => (told = r));
  lib.init({ cacheDir: path.join(dir, 'cache'), emit: (ev, d) => ev === 'lib:taken' && d.items.length && told(d.items) });
  const root = await lib.create(path.join(dir, 'a.library'));
  await lib.open(root);
  const id = await lib.importBuffer(Buffer.concat([JPG, exif('2024:05:01 09:00:00')]), 'a.jpg');
  const shot = await lib.importBuffer(PNG, 'b.png');
  lib.stamp(shot, 1700000000000);
  lib.stamp(id, undefined); // 手机没说拍摄时间
  assert.deepEqual(await read, [[id, '2024-05-01T09:00:00']]);
  await new Promise((r) => setTimeout(r, 100));
  await lib.saveCache();
  const saved = (x) => JSON.parse(fs.readFileSync(path.join(root, 'images', `${x}.info`, 'metadata.json'), 'utf8'));
  assert.equal(saved(shot).takenAt, 1700000000000);
  assert(!('taken' in saved(id)) && !('takenAt' in saved(id)));
  lib.close();
  const again = await lib.open(root); // 重新打开：直接用缓存，不再读文件
  assert.equal(again.takenLeft, 0);
  assert.equal(again.items.find((i) => i.id === id).taken, '2024-05-01T09:00:00');
  lib.close();
});
