const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Phone } = require('../src/main/phone');
const { FolderStore, safeName } = require('../src/main/folder-store');

const sha = data => createHash('sha256').update(data).digest('hex');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-folder-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = { h: Buffer.from('heic'), v: Buffer.alloc(5 << 20, 'clip') }, motion = Buffer.from('motion');
  const phone = new Phone({ current: () => null }, () => {}, null, path.join(dir, 'clips')); // no library open: not needed here
  phone.peer = {};
  phone.canTrash = true;
  phone.refresh = () => {};
  phone.photos.set('h', { id: 'h', name: 'IMG_1.HEIC', size: 4, album: 'x', live: motion.length, time: 1700000000000 });
  phone.photos.set('v', { id: 'v', name: 'VID_2.mp4', size: files.v.length, album: 'x' });
  const trashed = [];
  phone.request = async (op, m) => {
    if (op === 'trash') { trashed.push(...m.items); return { trashed: true }; }
    const all = m.part === 'live' ? motion : files[m.id];
    const bytes = op === 'chunk' ? all.subarray(m.at, m.at + m.length) : all;
    return { bytes, sha256: sha(bytes) };
  };
  const out = path.join(dir, '输出');
  fs.mkdirSync(out);
  return { phone, out, trashed, files, motion };
}

test('copy and move into any folder: nothing overwritten, Live Photo pair kept together, taken time kept', async t => {
  const { phone, out, trashed, files, motion } = fixture(t);
  fs.writeFileSync(path.join(out, 'IMG_1.MOV'), 'mine'); // only the pair's second name is taken
  assert.equal(await phone.transfer({ ids: ['h', 'v'], dir: out, mode: 'copy' }), 2);
  assert.deepEqual(fs.readdirSync(out).sort(), ['IMG_1 (2).HEIC', 'IMG_1 (2).MOV', 'IMG_1.MOV', 'VID_2.mp4']);
  assert.equal(fs.readFileSync(path.join(out, 'IMG_1.MOV'), 'utf8'), 'mine');
  assert(fs.readFileSync(path.join(out, 'IMG_1 (2).MOV')).equals(motion));
  assert(fs.readFileSync(path.join(out, 'VID_2.mp4')).equals(files.v));
  assert.equal(fs.statSync(path.join(out, 'IMG_1 (2).HEIC')).mtimeMs, 1700000000000);
  assert.deepEqual(trashed, []);
  await phone.transfer({ ids: ['v'], dir: out, mode: 'move' });
  assert(fs.existsSync(path.join(out, 'VID_2 (2).mp4')));
  assert.deepEqual(trashed, [{ id: 'v', sha256: sha(files.v) }]);
});

test('a bad transfer leaves no file behind and deletes nothing on the phone', async t => {
  const { phone, out, trashed } = fixture(t);
  const real = phone.request;
  phone.request = async (op, m) => ({ ...(await real(op, m)), ...(op === 'chunk' && m.at ? { sha256: 'bad' } : {}) });
  await assert.rejects(phone.transfer({ ids: ['v'], dir: out, mode: 'move' }), /校验失败/);
  assert.deepEqual(fs.readdirSync(out), []);
  assert.deepEqual(trashed, []);
  await assert.rejects(phone.transfer({ ids: ['v'], dir: path.join(out, 'nope'), mode: 'copy' }), /找不到这个文件夹/);
  assert.equal(phone.busy, false);
});

test('names from the phone stay inside the folder', () => {
  assert.equal(safeName('../../a.jpg'), '.._.._a.jpg');
  assert.equal(safeName('a:b?.mp4'), 'a_b_.mp4');
  assert.equal(safeName('..'), '未命名');
  assert.throws(() => new FolderStore('relative'));
});

test('dragging out: verified original, and the temporary copy goes away', async t => {
  const { phone, files } = fixture(t);
  for (const id of ['h', 'v']) {
    const { body, size } = await phone.openFile(id);
    assert.equal(size, files[id].length);
    assert(Buffer.from(await new Response(body).arrayBuffer()).equals(files[id]));
  }
  for (let i = 0; i < 40 && fs.readdirSync(phone.clips).length; i++) await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(fs.readdirSync(phone.clips), []);
});
