// 在 iPhone 模拟器里把手机端真正跑一遍，电脑这头用的是真实的 src/main/phone.js：
//   scripts/build-ios.sh simulator && node tests/ios-sim.mjs [transfer | link | trash]
//   transfer  索引、预览、照片 / 实况 / 视频的复制和校验、相册变化
//   link      重开应用、断线后自动重连，切到后台仍然连着
//   trash     核对原件、弹出系统的删除确认（弹窗没法自动点，只验证它弹出来）
// 不带参数就全部跑；CI 上三组各用一台机器同时跑。截图存到 smoke/ios/。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { Phone, isVideo } = createRequire(import.meta.url)('../src/main/phone.js');
const parts = process.argv[2] ? [process.argv[2]] : ['transfer', 'link', 'trash'];
assert(parts.every(p => ['transfer', 'link', 'trash'].includes(p)));
const ID = 'io.github.liyucheng1997.magpie.phone';
const app = path.resolve('dist/ios-simulator/Magpie.app');
const shots = path.resolve('smoke/ios');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-ios-'));
const media = name => path.join(tmp, name);
fs.mkdirSync(shots, { recursive: true });
const started = Date.now();
const step = text => console.log(`▶ ${((Date.now() - started) / 1000).toFixed(0).padStart(3)}s  ${text}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = data => createHash('sha256').update(data).digest('hex');
const fileSha = file => sha(fs.readFileSync(file));
// 每条命令都有时限：模拟器偶尔会卡死，宁可报错也别干等。用异步的，电脑这头才能同时应答手机
const run = async (cmd, args, seconds = 240, opts = {}) => { // CI 的 Mac 只有 3 个核，刚开机时一条命令也可能要一两分钟
  try { return (await promisify(execFile)(cmd, args, { encoding: 'utf8', timeout: seconds * 1000, killSignal: 'SIGKILL', maxBuffer: 64 << 20, ...opts })).stdout; }
  catch (e) { throw Error(`${[cmd, ...args].join(' ').slice(0, 200)}\n${e.killed ? '超过 ' + seconds + ' 秒' : e.stderr || e.message}`); }
};
const sim = (args, seconds, opts) => run('xcrun', ['simctl', ...args], seconds, opts);
async function until(what, test, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) { const v = test(); if (v) return v; }
  throw Error('等不到：' + what);
}

// 挑一台 iPhone。有 iOS 18 就用它：在 CI 的机器上比 iOS 26 快得多；MAGPIE_IOS=26 可以指定
const wanted = new RegExp(`iOS-${process.env.MAGPIE_IOS || 18}-`);
const [runtime, device] = Object.entries(JSON.parse(await sim(['list', 'devices', 'available', '-j'])).devices)
  .filter(([r]) => /iOS/.test(r)).sort(([a], [b]) => wanted.test(b) - wanted.test(a) || b.localeCompare(a, 'en', { numeric: true }))
  .flatMap(([r, list]) => list.filter(d => /^iPhone/.test(d.name)).map(d => [r, d]))[0];
const udid = device.udid;
const shot = name => sim(['io', udid, 'screenshot', path.join(shots, name + '.png')], 90);
step(`启动 ${device.name} · ${runtime.split('.').pop()}`);
// simctl 的授权在新系统上不一定算数（应用看到的仍是“还没问过”），所以再直接改这台模拟器的权限记录
async function allowPhotos() {
  await sim(['privacy', udid, 'grant', 'photos', ID]);
  const db = path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', udid, 'data/Library/TCC/TCC.db');
  const sql = text => run('sqlite3', ['-cmd', '.timeout 5000', db, text]);
  const rows = () => sql(`SELECT service, client_type, auth_value, auth_reason, auth_version, flags FROM access WHERE client = '${ID}'`);
  console.log('  授权记录：' + (await rows()).trim().replaceAll('\n', '  '));
  await sql(`DELETE FROM access WHERE client = '${ID}' AND service = 'kTCCServicePhotos';
    INSERT INTO access (service, client, client_type, auth_value, auth_reason, auth_version, flags) VALUES ('kTCCServicePhotos', '${ID}', 0, 2, 2, 2, 0)`);
  console.log('  改为：' + (await rows()).trim().replaceAll('\n', '  '));
  await sim(['spawn', udid, 'launchctl', 'stop', 'com.apple.tccd']).catch(e => console.log('  ' + e.message)); // 让它重新读
}
// 模拟器的照片服务 assetsd 在慢机器上偶尔会停住，连 addmedia 都没反应。重启它再来
const restartPhotos = () => sim(['spawn', udid, 'launchctl', 'kill', 'SIGKILL', 'user/501/com.apple.assetsd'], 60)
  .catch(() => run('pkill', ['-9', '-f', 'RuntimeRoot.*assetsd'])).catch(e => console.log('  ' + e.message));
async function add(...files) {
  try { await sim(['addmedia', udid, ...files], 90); }
  catch { console.log('  ⚠ 模拟器的照片服务没有回应，重启它'); await restartPhotos(); await sleep(3000); await sim(['addmedia', udid, ...files]); }
}
// 卡住时看看两边各停在哪
async function stacks() {
  for (const [name, pattern, keep] of [['Magpie', 'Magpie.app/Magpie', /Magpie|PHAsset|xpc|PhotoLibrary/], ['assetsd', 'RuntimeRoot.*assetsd', /PhotoLibrary|xpc|mutex|psynch|semaphore|sqlite|CoreData/]]) {
    const pid = (await run('pgrep', ['-f', pattern]).catch(() => '')).trim().split('\n')[0];
    if (!pid) { console.log(`  ${name} 没在运行`); continue; }
    const text = await run('sample', [pid, '1', '-mayDie'], 90).catch(String);
    console.log(`  ---- ${name} ${pid}\n` + text.split('\n').slice(0, 1500).filter(l => /Thread_/.test(l) || keep.test(l)).map(l => l.slice(0, 170)).slice(0, 110).join('\n'));
  }
}
const makeMedia = async () => {
  await run('sips', ['-s', 'format', 'jpeg', 'ios/icon.png', '--out', media('IMG_9001.JPG')]);
  if (!parts.includes('transfer')) return;
  await run('sips', ['-s', 'format', 'heic', 'ios/icon.png', '--out', media('IMG_9002.HEIC')]);
  await run('sips', ['-s', 'format', 'jpeg', '-z', '300', '300', 'ios/icon.png', '--out', media('IMG_9005.JPG')]);
  await run('xcrun', ['swiftc', '-O', '-parse-as-library', 'tests/make-media.swift', '-o', media('make-media')]);
  await run(media('make-media'), [...['IMG_9001.JPG', 'IMG_9003.MOV', 'IMG_9004.JPG', 'IMG_9004.MOV'].map(media)]);
};
await makeMedia(); // 不和启动模拟器抢 CPU
step('素材好了，等模拟器启动');
await sim(['bootstatus', udid, '-b'], 400);
step('装应用、放素材');
await sim(['install', udid, app]);
await allowPhotos();
await add(...['IMG_9001.JPG', 'IMG_9002.HEIC', 'IMG_9003.MOV'].map(media).filter(f => fs.existsSync(f)));
if (parts.includes('transfer')) await add(media('IMG_9004.JPG'), media('IMG_9004.MOV'));

const events = [];
const phone = new Phone({ current: () => 'test', hasFolder: () => true }, (ev, data) => {
  events.push([ev, data]);
  if (ev === 'phone:error') console.log('  手机报错：' + data);
}, null, media('clips'));
const launch = env => sim(['launch', '--terminate-running-process', udid, ID], 240, { env: { ...process.env, ...env } });
const indexed = (seconds = 120) => { const from = events.length; return until('相册索引', () => !phone.listing && events.slice(from).some(([ev]) => ev === 'phone:index'), seconds); };

// 模拟器相册里实际有多少项（直接数数据库），用来分清是素材没放进去，还是应用没看到
const inLibrary = async () => Number(await run('sqlite3', ['-readonly', '-cmd', '.timeout 5000',
  path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', udid, 'data/Media/PhotoData/Photos.sqlite'), 'SELECT count(*) FROM ZASSET WHERE ZTRASHEDSTATE = 0']));

async function transfer(items) {
  const clip = items.find(i => isVideo(i.name)), stills = items.filter(i => !isVideo(i.name));
  assert(clip?.size > 4 << 20, '没有够大的视频');
  assert(items.some(i => i.live), '没有实况照片');
  step('缩略图和大图');
  const jpegs = await Promise.all(items.slice(0, 8).map(i => phone.preview(i.id, false)));
  for (const data of jpegs) assert.equal(data.subarray(0, 3).toString('hex'), 'ffd8ff');
  assert((await phone.preview(stills[0].id, true)).length > (await phone.preview(stills[0].id, false)).length);

  step('复制全部，逐个校验');
  const dir = media('out');
  fs.mkdirSync(dir);
  assert.equal(await phone.transfer({ ids: items.map(i => i.id), dir, mode: 'copy' }), items.length);
  const saved = fs.readdirSync(dir);
  assert.equal(saved.length, items.length + items.filter(i => i.live).length);
  // 没编辑过的应该和放进去的一个字节都不差
  const hashes = new Set(saved.map(f => fileSha(path.join(dir, f))));
  for (const name of ['IMG_9001.JPG', 'IMG_9002.HEIC', 'IMG_9003.MOV', 'IMG_9004.JPG', 'IMG_9004.MOV']) assert(hashes.has(fileSha(media(name))), name + ' 和原件不同');
  await assert.rejects(phone.request('chunk', { id: clip.id, at: clip.size, length: 1 }), /读取范围/);
  await assert.rejects(phone.request('original', { id: 'nope' }), /已变动/);

  step('相册变化会通知电脑');
  const before = await inLibrary();
  await add(media('IMG_9005.JPG'));
  step(`  已放入新照片，相册 ${before} → ${await inLibrary()} 项`);
  const added = () => phone.photos.size === items.length + 1;
  const notes = async () => console.log((await sim(['spawn', udid, 'log', 'show', '--last', '10m', '--style', 'compact', '--predicate', 'process == "Magpie" AND eventMessage CONTAINS "magpie:"'])).trim());
  // 新照片要自己出现。照片服务停住时，列表也必须照常读完（少了新照片而已），服务恢复后再补上
  const appears = async (what, test) => {
    try { return await until(what, test, 45); } catch {}
    console.log(`  ⚠ ${what}还没出现。看看列表读得完吗`);
    await stacks();
    const ready = indexed(40);
    phone.refresh();
    await ready;
    step('  列表照常读完，重启照片服务');
    await restartPhotos();
    await until(what, test, 120);
  };
  try {
    await appears('新照片', added);
    step('  电脑自动看到了');
    // 刚放进去、系统还没处理完就让电脑刷新：曾经卡在“正在读取相册…”
    for (let n = 1; n <= 8; n++) {
      const file = media(`IMG_91${n}0.JPG`), name = path.basename(file);
      await run('sips', ['-s', 'format', 'jpeg', '-z', String(200 + n * 100), '320', 'ios/icon.png', '--out', file]);
      const adding = add(file);
      phone.refresh();
      await adding;
      phone.refresh();
      await appears(`第 ${n} 张新照片`, () => [...phone.photos.values()].some(i => i.name === name));
      const { sha256 } = await phone.request('original', { id: [...phone.photos.values()].find(i => i.name === name).id });
      assert.equal(sha256, fileSha(file));
      step(`  第 ${n} 张`);
    }

    // 故意让照片服务停住：列表仍要读完，只少这一张；恢复后自己补上
    const file = media('IMG_9200.JPG'), has = () => [...phone.photos.values()].some(i => i.name === 'IMG_9200.JPG'), count = phone.photos.size;
    await run('sips', ['-s', 'format', 'jpeg', '-z', '640', '320', 'ios/icon.png', '--out', file]);
    const pids = (await run('pgrep', ['-f', 'RuntimeRoot.*assetsd'])).trim().split('\n');
    await add(file);
    await run('kill', ['-STOP', ...pids]);
    try {
      const stalled = Date.now(), ready = indexed(60);
      phone.refresh();
      await ready;
      step(`  照片服务停住时，列表 ${((Date.now() - stalled) / 1000).toFixed(1)} 秒读完，${phone.photos.size} 项${has() ? '（新照片赶在停住前读到了）' : '，暂缺新照片'}`);
      assert(phone.photos.size >= count);
    } finally { await run('kill', ['-CONT', ...pids]); }
    await until('恢复后补上新照片', has, 90);
    step('  恢复后自己补上了');
  } finally { await notes(); }
}

async function link(items) {
  step('重新打开后自动重连');
  let ready = indexed();
  await launch({});
  await ready;
  assert.equal(phone.photos.size, items.length);

  step('电脑断开后自动重连');
  ready = indexed();
  phone.peer.destroy();
  await ready;

  step('切到后台 35 秒，仍然连着'); // 没有保活的话，几秒到半分钟就会被冻结
  await sim(['launch', udid, 'com.apple.Preferences']);
  const peer = phone.peer;
  await sleep(35000);
  await phone.preview(items[0].id, false);
  assert.equal(phone.peer, peer);
  await sim(['launch', udid, ID]);
  await sleep(1500);
  assert.equal(phone.status().connected, true);

  step('电脑关了：深色界面');
  await sim(['ui', udid, 'appearance', 'dark']);
  phone.stop();
  await sleep(3000);
  await shot('重连中-深色');
}

async function trash(items) {
  const expected = fileSha(media('IMG_9001.JPG'));
  let target;
  for (const i of items.filter(i => i.size === fs.statSync(media('IMG_9001.JPG')).size)) if ((await phone.request('original', { id: i.id })).sha256 === expected) target = i;
  assert(target, '找不到测试照片');
  step('摘要不符时不删');
  await assert.rejects(phone.request('trash', { items: [{ id: target.id, sha256: 'bad' }] }), /原图已变化/);
  step('核对通过后弹出系统确认');
  phone.request('trash', { items: [{ id: target.id, sha256: expected }] }).catch(() => {});
  await sleep(8000);
  assert.equal(phone.pending.size, 1, '没有等待确认');
  await shot('删除确认');
}

let ok = false;
try {
  step('配对和索引');
  await phone.pair('127.0.0.1');
  const code = { magpie: 1, host: '127.0.0.1', port: phone.credentials.port, pin: phone.pin, token: phone.token };
  const ready = indexed(240);
  await launch({ SIMCTL_CHILD_MAGPIE_PAIR: JSON.stringify(code) });
  await ready;
  const s = phone.status(), items = [...phone.photos.values()];
  assert.deepEqual([s.platform, s.canTrash, s.canVideo, s.permanent, s.limited], ['ios', true, true, false, false]);
  console.table(items.map(({ id, ...i }) => i));
  assert(items.length && items.every(i => i.size > 0 && i.name && i.album));
  await sleep(1000);
  await shot('已连接');
  for (const part of parts) await { transfer, link, trash }[part]([...phone.photos.values()]);
  step('✔ 全部通过');
  ok = true;
} catch (e) {
  console.error(e);
  await shot('失败').catch(() => {});
  const log = await sim(['spawn', udid, 'log', 'show', '--last', '3m', '--style', 'compact', '--predicate', 'process == "Magpie"'], 60).catch(String);
  console.error(log.split('\n').slice(-80).join('\n'));
} finally {
  phone.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
