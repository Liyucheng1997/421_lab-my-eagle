const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { fileURLToPath } = require('node:url');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { UsbPhone, stdio } = require('../src/main/usb');

const sha = data => createHash('sha256').update(data).digest('hex');
const image = Buffer.from('heic original'), video = Buffer.from('live photo motion');

// A stand-in for MagpieUsb.exe: same stdio framing, one Live Photo.
const fake = `
const frame = (m, data) => { if (data) m.bytes = data.length; const j = Buffer.from(JSON.stringify(m)); const h = Buffer.alloc(4); h.writeUInt32BE(j.length); process.stdout.write(Buffer.concat([h, j, data || Buffer.alloc(0)])); };
const image = Buffer.from('heic original'), video = Buffer.from('live photo motion'), clip = Buffer.from('long clip');
const sha = d => require('crypto').createHash('sha256').update(d).digest('hex');
frame({ op: 'hello', v: 1, platform: 'ios', name: 'Apple iPad', trash: true, permanent: true });
let buf = Buffer.alloc(0);
process.stdin.on('data', d => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
    const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0))); buf = buf.subarray(4 + buf.readUInt32BE(0));
    if (m.op === 'list') { frame({ op: 'begin' }); frame({ op: 'page', items: [{ id: 'o1/' + image.length, name: 'IMG_1.HEIC', size: image.length, album: '2026 年 2 月', live: video.length }, ...(process.env.CLIP ? [{ id: 'v1/9', name: 'IMG_2.MOV', size: 9, album: 'x' }, { id: 'bad/9', name: 'IMG_3.MOV', size: 9, album: 'x' }] : [])] }); frame({ op: 'end' }); }
    if (m.op === 'original') { const d = m.part === 'live' ? video : image; frame({ req: m.req, sha256: sha(d) }, d); }
    if (m.op === 'save') { require('fs').writeFileSync(m.path, clip); frame({ op: 'progress', req: m.req, done: 5 }); frame({ req: m.req, sha256: m.id === 'bad/9' ? 'x' : sha(clip) }); }
    if (m.op === 'trash') frame({ op: 'reply', req: m.req, trashed: JSON.stringify(m.items) === JSON.stringify([{ id: 'o1/' + image.length }]) });
  }
});`;

test('cable helper: trusted without pairing, Live Photo copied with its video, delete goes to the device', { timeout: 10000 }, async t => {
  const saved = [];
  const library = {
    current: () => 'lib', hasFolder: () => true,
    importVerified: async (data, name, folder, hash, live) => { saved.push({ data, name, hash, live }); return 'local'; },
  };
  let indexed;
  const ready = new Promise(resolve => { indexed = resolve; });
  const events = [];
  const phone = new UsbPhone(library, (ev, data) => { events.push(ev); if (ev === 'phone:index') indexed(data); }, null);
  const child = spawn(process.execPath, ['-e', fake], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  phone.accept(stdio(child));
  const [item] = await ready;
  assert.equal(phone.status().connected, true);
  assert.equal(phone.status().permanent, true);
  assert.equal(item.live, video.length);
  assert.equal(await phone.transfer({ ids: [item.id], folder: '', mode: 'copy' }), 1);
  assert.deepEqual(saved, [{ data: image, name: 'IMG_1.HEIC', hash: sha(image), live: video }]);
  assert.equal(await phone.transfer({ ids: [item.id], mode: 'trash' }), 0);
  const gone = new Promise(resolve => child.once('exit', resolve));
  phone.disconnect();
  await gone;
  assert.equal(phone.status().connected, false);
});

test('videos: written straight into the library, watched from a temporary copy, corrupt ones rejected', { timeout: 10000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-usb-'));
  const lib = require('../src/main/library');
  lib.init({ cacheDir: path.join(dir, 'cache'), emit: () => {} });
  await lib.open(await lib.create(path.join(dir, 'a.library')));
  let indexed;
  const ready = new Promise(resolve => { indexed = resolve; });
  const events = [];
  const phone = new UsbPhone(lib, (ev, data) => { if (ev === 'phone:index' && data.length === 3) indexed(data); else events.push([ev, data]); }, null, path.join(dir, 'clips'));
  const child = spawn(process.execPath, ['-e', fake], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, CLIP: '1' } });
  t.after(() => child.kill());
  phone.accept(stdio(child));
  await ready;
  assert.equal(await phone.transfer({ ids: ['v1/9'], folder: '', mode: 'copy' }), 1);
  const [it] = lib.snapshot().items;
  assert.equal(it.name + '.' + it.ext, 'IMG_2.mov');
  assert.equal(fs.readFileSync(it.filePath, 'utf8'), 'long clip');
  assert(events.some(([ev, data]) => ev === 'phone:progress' && /视频 55%/.test(data)));
  await assert.rejects(phone.transfer({ ids: ['bad/9'], folder: '', mode: 'move' }), /校验失败/);
  const file = fileURLToPath(await phone.video('v1/9'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'long clip');
  const early = phone.video('bad/9'); // moved on before the request even went out
  phone.cancelVideo('bad/9');
  await assert.rejects(early, /已取消/);
  phone.disconnect();
  for (let i = 0; i < 40 && fs.existsSync(file); i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(fs.existsSync(file), false);
});

// Real device check, run by hand with an iPhone / iPad plugged in and unlocked:
//   $env:MAGPIE_USB_DEVICE=1; npm test
const exe = path.join(__dirname, '..', 'usb', 'bin', 'MagpieUsb.exe');
test('real device: list, thumbnail and a verified original', { skip: !process.env.MAGPIE_USB_DEVICE || !fs.existsSync(exe), timeout: 120000 }, async t => {
  let indexed;
  const ready = new Promise(resolve => { indexed = resolve; });
  const phone = new UsbPhone({}, (ev, data) => { if (ev === 'phone:index') indexed(data); }, null);
  const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  phone.accept(stdio(child));
  const items = await ready;
  assert.ok(items.length > 0, 'no photos: is the device unlocked and trusted?');
  const thumb = await phone.preview(items[0].id, false);
  assert.equal(thumb.subarray(0, 2).toString('hex'), 'ffd8');
  const { bytes, sha256 } = await phone.request('original', { id: items[0].id });
  assert.equal(bytes.length, items[0].size);
  assert.equal(sha(bytes), sha256);
  console.log('device photos:', items.length, 'live:', items.filter(i => i.live).length);
  phone.disconnect();
});
