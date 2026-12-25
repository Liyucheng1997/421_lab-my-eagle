const test = require('node:test');
const assert = require('node:assert/strict');
const tls = require('node:tls');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { Phone } = require('../src/main/phone');

const bytes = Buffer.from('magpie original');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const photo = { id: 'opaque:v1', album: '相机', name: '月亮.jpg', size: bytes.length };
const opts = { ids: [photo.id], mode: 'move', folder: 'dest' };

function fixture() {
  const calls = [];
  const library = {
    current: () => 'test.library', hasFolder: folder => folder === 'dest',
    importVerified: async (data, name, folder, hash) => {
      assert.deepEqual([data, name, folder, hash], [bytes, photo.name, 'dest', sha256]);
      calls.push('save');
      return 'local';
    },
    verifySaved: async () => { calls.push('verify'); },
  };
  const phone = new Phone(library, () => {});
  phone.peer = {};
  phone.refresh = () => calls.push('refresh');
  phone.canTrash = true;
  phone.photos.set(photo.id, photo);
  phone.request = async (op, body) => {
    calls.push(op);
    if (op === 'original') return { bytes, sha256 };
    assert.deepEqual(body.items, [{ id: photo.id, sha256 }]);
    return { trashed: true };
  };
  return { phone, calls, library };
}

test('copy leaves the source alone, move verifies the saved file before trash', async () => {
  const { phone, calls } = fixture();
  await phone.transfer({ ...opts, mode: 'copy' });
  assert.deepEqual(calls, ['original','save']);
  calls.length = 0;
  assert.equal(await phone.transfer(opts), 1);
  assert.deepEqual(calls, ['original','save','verify','trash','refresh']);
});

test('bad digest, partial batches, library changes and disk errors never send trash', async () => {
  for (const fail of ['digest','batch','library','disk','unsupported']) {
    const { phone, calls, library } = fixture();
    if (fail === 'disk') library.verifySaved = async () => { throw Error('disk'); };
    if (fail === 'unsupported') phone.canTrash = false;
    if (fail === 'digest') phone.request = async op => { calls.push(op); return { bytes, sha256: 'bad' }; };
    if (fail === 'library') library.importVerified = async () => { library.current = () => 'switched'; return 'local'; };
    const ids = fail === 'batch' ? [photo.id, 'missing'] : [photo.id];
    await assert.rejects(phone.transfer({ ...opts, ids }));
    assert.equal(calls.includes('trash'), false, fail);
    assert.equal(phone.busy, false);
  }
});

test('TLS pairing, iOS capability negotiation, fragmented binary preview and one-use QR', { timeout: 10000 }, async t => {
  let index;
  const indexed = new Promise(resolve => { index = resolve; });
  const phone = new Phone({}, (ev, data) => { if (ev === 'phone:index') index(data); });
  await phone.pair('127.0.0.1');
  t.after(() => phone.stop());
  const token = phone.token;
  async function connect() {
    const client = tls.connect({ host: phone.host, port: phone.credentials.port, ca: phone.credentials.cert, servername: 'Magpie' });
    await once(client, 'secureConnect');
    assert.equal(client.getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase(), phone.pin);
    client.resume();
    return client;
  }
  function frame(m) {
    const data = Buffer.from(JSON.stringify(m));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    return Buffer.concat([head, data]);
  }
  const client = await connect();
  const hello = frame({ op:'hello', platform:'ios', name:'iPhone', v:1, token, trash:false });
  client.write(Buffer.concat([hello, frame({op:'begin',limited:true}), frame({op:'page',items:[photo]}), frame({op:'end'})]));
  assert.deepEqual(await indexed, [photo]);
  assert.equal(phone.status().platform, 'ios');
  assert.equal(phone.status().limited, true);
  assert.equal(phone.status().canTrash, false);
  const preview = phone.preview(photo.id, true);
  const data = Buffer.concat([frame({req:phone.seq,bytes:bytes.length}), bytes]);
  client.write(data.subarray(0, 2));
  client.write(data.subarray(2, -3));
  client.write(data.subarray(-3));
  assert.deepEqual(await preview, bytes);
  const closed = once(phone.peer, 'close');
  client.end();
  await closed;
  const replay = await connect();
  const rejected = once(replay, 'close');
  replay.write(hello);
  await rejected;
  assert.equal(phone.status().connected, false);
});

test('a remembered phone reconnecting replaces its stale socket', { timeout: 10000 }, async t => {
  const phone = new Phone({}, () => {});
  await phone.pair('127.0.0.1');
  t.after(() => phone.stop());
  const frame = m => {
    const data = Buffer.from(JSON.stringify(m));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    return Buffer.concat([head, data]);
  };
  const connect = async () => {
    const client = tls.connect({ host: phone.host, port: phone.credentials.port, ca: phone.credentials.cert, servername: 'Magpie' });
    await once(client, 'secureConnect');
    return client;
  };
  const welcome = async client => {
    const [chunk] = await once(client, 'data');
    return JSON.parse(chunk.subarray(4, 4 + chunk.readUInt32BE()).toString());
  };
  const first = await connect();
  first.write(frame({ op: 'hello', v: 1, platform: 'android', name: 'Mate', token: phone.token, trash: true, permanent: true }));
  const { key } = await welcome(first);
  assert.equal(phone.status().permanent, true);
  const stale = phone.peer;
  // The phone's Wi-Fi dropped silently; it comes back with its key while the old socket still looks alive.
  const second = await connect();
  second.write(frame({ op: 'hello', v: 1, platform: 'android', name: 'Mate', key, trash: true }));
  assert.equal((await welcome(second)).op, 'welcome');
  assert.notEqual(phone.peer, stale);
  assert.equal(phone.status().connected, true);
  assert.equal(stale.destroyed, true);
  first.destroy();
  second.destroy();
});

test('viewer original: verified bytes, HEIC decoded at full size, DNG falls back to the large preview', async () => {
  const phone = new Phone({}, () => {});
  const heic = Buffer.from('heic bytes'), jpeg = Buffer.from('jpeg bytes');
  const files = { 'a.JPG': jpeg, 'b.HEIC': heic, 'c.DNG': jpeg };
  for (const [name, data] of Object.entries(files)) phone.photos.set(name, { id: name, name, size: data.length, album: 'x' });
  let bad = false;
  phone.request = async (op, { id }) => {
    if (op === 'preview') return { bytes: Buffer.from('preview of ' + id) };
    return { bytes: files[id], sha256: bad ? 'nope' : createHash('sha256').update(files[id]).digest('hex') };
  };
  phone.heic = { decodeBuffer: async (data, max) => Buffer.from('decoded ' + data + ' max ' + max) };
  assert.deepEqual(await phone.original('a.JPG'), jpeg);
  assert.equal(String(await phone.original('b.HEIC')), 'decoded heic bytes max 0');
  assert.equal(String(await phone.original('c.DNG')), 'preview of c.DNG');
  bad = true;
  await assert.rejects(phone.original('a.JPG'), /校验/);
});

test('phone videos: fetched piece by piece into a file, cancelled on request, bad pieces rejected', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-phone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const video = Buffer.alloc(9 * 1024 * 1024 + 5, 'video'); // three pieces
  const item = { id: 'v', name: 'VID_1.mp4', size: video.length, album: '相机' };
  const events = [], asked = [];
  const phone = new Phone({}, (ev, data) => events.push([ev, data]), null, path.join(dir, 'clips'));
  phone.photos.set(item.id, item);
  let bad = false;
  phone.request = async (op, { id, at, length }) => {
    assert.deepEqual([op, id], ['chunk', 'v']);
    asked.push(at);
    const bytes = video.subarray(at, at + length);
    return { bytes, sha256: bad ? 'nope' : createHash('sha256').update(bytes).digest('hex') };
  };
  const file = fileURLToPath(await phone.video('v'));
  assert(fs.readFileSync(file).equals(video));
  assert.deepEqual(asked, [0, 4 << 20, 8 << 20]);
  assert.deepEqual(events.map(([ev, d]) => [ev, d.percent]), [['phone:video', 44], ['phone:video', 88], ['phone:video', 99]]);
  phone.cancelVideo('v'); // already here: stays for going back
  assert.equal(fileURLToPath(await phone.video('v')), file);

  const out = path.join(dir, 'saved.mp4');
  assert.equal((await phone.save(item, out)).sha256, createHash('sha256').update(video).digest('hex'));
  phone.dropClip('v');
  asked.length = 0;
  const real = phone.request;
  phone.request = async (...args) => { phone.cancelVideo('v'); return real(...args); };
  await assert.rejects(phone.video('v'), /已取消/);
  assert.equal(asked.length, 1); // nothing more is read
  phone.request = real;
  bad = true;
  await assert.rejects(phone.video('v'), /校验失败/);
});
