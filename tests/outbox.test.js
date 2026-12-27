const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Phone } = require('../src/main/phone');
const { Outbox } = require('../src/main/outbox');

const sha = data => createHash('sha256').update(data).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-out-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = { a: Buffer.from('photo a'), b: Buffer.from('photo b!'), v: Buffer.alloc(9 << 20, 'clip') };
  const phone = new Phone({ current: () => null }, () => {}, null, path.join(root, 'clips'));
  phone.peer = {};
  phone.photos.set('a', { id: 'a', name: 'IMG_1.jpg', size: 7, album: 'x', time: 1700000000000 });
  phone.photos.set('b', { id: 'b', name: 'IMG_1.jpg', size: 8, album: 'y' }); // same name, another album
  phone.photos.set('v', { id: 'v', name: '视频.mp4', size: files.v.length, album: 'x' });
  const asked = [];
  phone.request = async (op, m) => {
    asked.push(op + ' ' + m.id);
    const bytes = op === 'chunk' ? files[m.id].subarray(m.at, m.at + m.length) : files[m.id];
    return { bytes, sha256: sha(bytes) };
  };
  return { box: new Outbox(phone, path.join(root, 'out')), phone, files, asked, root };
}

test('files other apps can open: original names and content, read from the phone only once', async t => {
  const { box, files, asked } = fixture(t);
  assert.equal(box.files(['a', 'b', 'v']), null);
  const list = await box.take(['a', 'b', 'v']);
  assert.deepEqual(list.map(f => path.basename(f)), ['IMG_1.jpg', 'IMG_1.jpg', '视频.mp4']);
  ['a', 'b', 'v'].forEach((id, i) => assert(fs.readFileSync(list[i]).equals(files[id])));
  assert.equal(fs.statSync(list[0]).mtimeMs, 1700000000000);
  const before = asked.length;
  assert.deepEqual(await box.take(['v', 'a']), [list[2], list[0]]);
  assert.deepEqual(box.files(['a']), [list[0]]);
  assert.equal(asked.length, before);
});

test('a corrupt or cancelled read leaves nothing behind', async t => {
  const { box, phone } = fixture(t);
  const real = phone.request;
  phone.request = async (op, m) => ({ ...(await real(op, m)), sha256: 'bad' });
  await assert.rejects(box.take(['a']), /校验失败/);
  phone.request = async (op, m) => { box.cancel('drag'); return real(op, m); }; // let go in the middle of a video
  assert.equal(await box.take(['v'], 'drag'), null);
  assert.deepEqual(fs.readdirSync(box.dir), []);
  phone.request = real;
  assert.equal((await box.take(['v'])).length, 1);
  await assert.rejects(box.take(['gone']), /已变动/);
});

test('the latest copy wins; quitting keeps only what is on the clipboard', async t => {
  const { box, root } = fixture(t);
  const board = [];
  const write = async files => { board.push(files); };
  assert.deepEqual(await Promise.all([box.copy(['v'], write), box.copy(['a'], write)]), [false, true]);
  assert.equal(board.length, 1);
  await box.take(['b']);
  box.cleanUp();
  assert(fs.existsSync(board[0][0]));
  assert.equal(fs.readdirSync(box.dir).length, 1);
  fs.mkdirSync(path.join(root, 'out', '1700000000000')); // from long ago
  new Outbox({ photos: new Map() }, path.join(root, 'out'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'out')), [path.basename(box.dir)]);
});
