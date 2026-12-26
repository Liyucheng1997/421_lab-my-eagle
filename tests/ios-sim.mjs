// 在 iPhone 模拟器里把手机端真正跑一遍，电脑这头用的是真实的 src/main/phone.js：
//   scripts/build-ios.sh simulator && node tests/ios-sim.mjs
// 配对、相册索引、预览、原件校验、实况照片、视频分段、相册变化、断线重连、核对后请求删除。截图存到 smoke/ios/。
// 系统的删除确认弹窗没法自动点，只验证它弹出来。
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { Phone, isVideo } = createRequire(import.meta.url)('../src/main/phone.js');
const ID = 'io.github.liyucheng1997.magpie.phone';
const app = path.resolve('dist/ios-simulator/Magpie.app');
const shots = path.resolve('smoke/ios');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-ios-'));
fs.mkdirSync(shots, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sim = (args, opts = {}) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 300000, ...opts });
const step = text => console.log('▶ ' + text);
const sha = data => createHash('sha256').update(data).digest('hex');
async function until(what, test, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = test(); if (v) return v; }
  throw Error('等不到：' + what);
}

// 挑一台最新系统的 iPhone
const all = Object.entries(JSON.parse(sim(['list', 'devices', 'available', '-j'])).devices)
  .filter(([runtime]) => /iOS/.test(runtime)).sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true }));
const [runtime, device] = all.flatMap(([r, list]) => list.filter(d => /^iPhone/.test(d.name)).map(d => [r, d]))[0];
const udid = device.udid;
step(`${device.name} · ${runtime.split('.').pop()}`);
if (device.state !== 'Booted') sim(['boot', udid]);
sim(['bootstatus', udid, '-b']);
const shot = name => sim(['io', udid, 'screenshot', path.join(shots, name + '.png')]);

// 素材：一张 JPG、一张 HEIC、一段录屏、一张实况照片
const media = name => path.join(tmp, name);
execFileSync('sips', ['-s', 'format', 'jpeg', 'ios/icon.png', '--out', media('IMG_9001.JPG')], { stdio: 'ignore' });
execFileSync('sips', ['-s', 'format', 'heic', 'ios/icon.png', '--out', media('IMG_9002.HEIC')], { stdio: 'ignore' });
const recorder = spawn('xcrun', ['simctl', 'io', udid, 'recordVideo', '--codec=h264', '--force', media('IMG_9003.MOV')], { stdio: 'ignore' });
await sleep(6000);
recorder.kill('SIGINT');
await new Promise(r => recorder.once('exit', r));
execFileSync('xcrun', ['swift', 'tests/make-live.swift', media('IMG_9001.JPG'), media('IMG_9003.MOV'), media('IMG_9004.JPG'), media('IMG_9004.MOV')], { stdio: 'inherit' });
sim(['addmedia', udid, media('IMG_9001.JPG'), media('IMG_9002.HEIC'), media('IMG_9003.MOV')]);
sim(['addmedia', udid, media('IMG_9004.JPG'), media('IMG_9004.MOV')]);

sim(['install', udid, app]);
sim(['privacy', udid, 'grant', 'photos', ID]);

const events = [];
const phone = new Phone({ current: () => 'test', hasFolder: () => true }, (ev, data) => {
  events.push([ev, data]);
  if (ev === 'phone:error') console.log('  手机报错：' + data);
}, null, media('clips'));
const launch = env => sim(['launch', '--terminate-running-process', udid, ID], { env: { ...process.env, ...env } });
const indexed = () => { const from = events.length; return until('相册索引', () => !phone.listing && events.slice(from).some(([ev]) => ev === 'phone:index')); };

try {
  step('配对和索引');
  await phone.pair('127.0.0.1');
  const code = { magpie: 1, host: '127.0.0.1', port: phone.credentials.port, pin: phone.pin, token: phone.token };
  let ready = indexed();
  launch({ SIMCTL_CHILD_MAGPIE_PAIR: JSON.stringify(code) });
  await ready;
  const status = phone.status();
  assert.deepEqual([status.platform, status.canTrash, status.canVideo, status.permanent, status.limited], ['ios', true, true, false, false]);
  const items = [...phone.photos.values()];
  console.table(items.map(({ id, ...i }) => i));
  assert(items.length >= 4, '照片太少');
  assert(items.every(i => i.size > 0 && i.name && i.album));
  const clip = items.find(i => isVideo(i.name)), stills = items.filter(i => !isVideo(i.name)), live = items.find(i => i.live);
  assert(clip, '没有视频');
  assert(live, '没有实况照片');
  await sleep(1500);
  shot('已连接');

  step('缩略图和大图');
  const jpegs = await Promise.all(items.slice(0, 8).map(i => phone.preview(i.id, false)));
  for (const data of jpegs) assert.equal(data.subarray(0, 3).toString('hex'), 'ffd8ff');
  const large = await phone.preview(stills[0].id, true);
  assert(large.length > jpegs[0].length);

  step('复制全部，逐个校验');
  const dir = media('out');
  fs.mkdirSync(dir);
  assert.equal(await phone.transfer({ ids: items.map(i => i.id), dir, mode: 'copy' }), items.length);
  const saved = fs.readdirSync(dir);
  assert.equal(saved.length, items.length + items.filter(i => i.live).length);
  // 没编辑过的应该和放进去的一个字节都不差
  const hashes = new Set(saved.map(f => sha(fs.readFileSync(path.join(dir, f)))));
  for (const name of ['IMG_9001.JPG', 'IMG_9002.HEIC', 'IMG_9003.MOV', 'IMG_9004.JPG', 'IMG_9004.MOV']) assert(hashes.has(sha(fs.readFileSync(media(name)))), name + ' 和原件不同');
  await assert.rejects(phone.request('chunk', { id: clip.id, at: clip.size, length: 1 }), /读取范围/);
  await assert.rejects(phone.request('original', { id: 'nope' }), /已变动/);

  step('相册变化会通知电脑');
  ready = indexed();
  execFileSync('sips', ['-s', 'format', 'jpeg', '-z', '300', '300', 'ios/icon.png', '--out', media('IMG_9005.JPG')], { stdio: 'ignore' });
  sim(['addmedia', udid, media('IMG_9005.JPG')]);
  await ready;
  await until('新照片', () => phone.photos.size === items.length + 1);

  step('重新打开后自动重连');
  ready = indexed();
  launch({});
  await ready;
  assert.equal(phone.photos.size, items.length + 1);

  step('电脑断开后自动重连');
  ready = indexed();
  phone.peer.destroy();
  await ready;

  step('切到后台仍然连着');
  sim(['launch', udid, 'com.apple.Preferences']);
  await sleep(45000);
  assert.equal(phone.status().connected, true);
  await phone.preview(stills[0].id, false);
  sim(['launch', udid, ID]);
  await sleep(2000);
  assert.equal(phone.status().connected, true);

  step('摘要不符时不删');
  await assert.rejects(phone.request('trash', { items: [{ id: stills[0].id, sha256: 'bad' }] }), /原图已变化/);
  step('核对通过后弹出系统确认');
  const file = saved.find(f => sha(fs.readFileSync(path.join(dir, f))) === sha(fs.readFileSync(media('IMG_9001.JPG'))));
  const target = items.find(i => i.name === file);
  phone.request('trash', { items: [{ id: target.id, sha256: sha(fs.readFileSync(media('IMG_9001.JPG'))) }] }).catch(() => {});
  await sleep(5000);
  assert.equal(phone.pending.size, 1, '没有等待确认');
  shot('删除确认');
  sim(['terminate', udid, ID]);
  await until('断开', () => !phone.status().connected);

  sim(['ui', udid, 'appearance', 'dark']);
  phone.stop();
  launch({});
  await sleep(4000);
  shot('重连中-深色');
  console.log('✔ 全部通过');
} catch (e) {
  shot('失败');
  console.error(sim(['spawn', udid, 'log', 'show', '--last', '3m', '--style', 'compact', '--predicate', 'process == "Magpie"']).split('\n').slice(-80).join('\n'));
  throw e;
} finally {
  phone.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
