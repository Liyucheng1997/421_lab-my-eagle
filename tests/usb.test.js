const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { UsbPhone, stdio } = require('../src/main/usb');

const sha = data => createHash('sha256').update(data).digest('hex');
const image = Buffer.from('heic original'), video = Buffer.from('live photo motion');

// A stand-in for MagpieUsb.exe: same stdio framing, one Live Photo.
const fake = `
const frame = (m, data) => { if (data) m.bytes = data.length; const j = Buffer.from(JSON.stringify(m)); const h = Buffer.alloc(4); h.writeUInt32BE(j.length); process.stdout.write(Buffer.concat([h, j, data || Buffer.alloc(0)])); };
const image = Buffer.from('heic original'), video = Buffer.from('live photo motion');
const sha = d => require('crypto').createHash('sha256').update(d).digest('hex');
frame({ op: 'hello', v: 1, platform: 'ios', name: 'Apple iPad', trash: true, permanent: true });
let buf = Buffer.alloc(0);
process.stdin.on('data', d => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
    const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0))); buf = buf.subarray(4 + buf.readUInt32BE(0));
    if (m.op === 'list') { frame({ op: 'begin' }); frame({ op: 'page', items: [{ id: 'o1/' + image.length, name: 'IMG_1.HEIC', size: image.length, album: '2026 年 2 月', live: video.length }] }); frame({ op: 'end' }); }
    if (m.op === 'original') { const d = m.part === 'live' ? video : image; frame({ req: m.req, sha256: sha(d) }, d); }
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
