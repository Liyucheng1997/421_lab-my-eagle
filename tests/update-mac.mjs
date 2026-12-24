// Mac 应用内更新的实测（CI 用，会替换传进来的应用）：node tests/update-mac.mjs /Applications/Magpie.app
// 做一个 99.0.0 的假新版 dmg，由本地服务器冒充 GitHub Releases：先给错的校验值，再给对的，看应用有没有真的换掉并重新打开。
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const target = path.resolve(process.argv[2]);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-update-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const versionOf = (p) => sh('/usr/libexec/PlistBuddy', '-c', 'Print CFBundleShortVersionString', path.join(p, 'Contents/Info.plist'));
const running = () => {
  try {
    return sh('/usr/bin/pgrep', '-f', `^${target}/Contents/MacOS/Magpie`).split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
const step = (name) => console.log('✔ ' + name);

const before = versionOf(target);
const next = path.join(tmp, 'new', 'Magpie.app');
fs.mkdirSync(path.dirname(next));
sh('/usr/bin/ditto', target, next);
sh('/usr/libexec/PlistBuddy', '-c', 'Set CFBundleShortVersionString 99.0.0', path.join(next, 'Contents/Info.plist'));
sh('/usr/bin/codesign', '--force', '--sign', '-', next);
const dmg = path.join(tmp, 'Magpie-99.0.0-mac.dmg');
// GitHub 的 Mac 机器上 hdiutil create 时好时坏（磁盘映像被系统占用等），隔几秒再试；错误原因会打印出来
for (let i = 1; ; i++) {
  try {
    sh('/usr/bin/hdiutil', 'create', '-ov', '-srcfolder', path.dirname(next), '-format', 'UDRO', '-volname', 'Magpie', dmg);
    break;
  } catch (e) {
    if (i === 5) throw e;
    console.log(`﹣ 第 ${i} 次做 dmg 没成功，稍后再试`);
    await sleep(5000);
  }
}
const good = createHash('sha256');
for await (const c of fs.createReadStream(dmg)) good.update(c);
let digest = 'sha256:' + '0'.repeat(64);
const right = 'sha256:' + good.digest('hex');

const server = http.createServer((req, res) => {
  const base = `http://127.0.0.1:${server.address().port}`;
  if (req.url === '/latest.json') return res.end(JSON.stringify({ tag_name: 'v99.0.0', html_url: base, body: '测试', assets: [{ name: path.basename(dmg), size: fs.statSync(dmg).size, digest, browser_download_url: `${base}/dmg` }] }));
  fs.createReadStream(dmg).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const child = spawn(path.join(target, 'Contents/MacOS/Magpie'), ['--remote-debugging-port=9334'], {
  env: { ...process.env, MAGPIE_USER_DATA: path.join(tmp, 'data'), MAGPIE_UPDATE_URL: `http://127.0.0.1:${server.address().port}` }, stdio: 'ignore',
});
let ws, seq = 0;
const waiting = new Map();
const js = (expression) => new Promise((resolve, reject) => {
  waiting.set(++seq, (m) => (m.result?.exceptionDetails ? reject(Error(m.result.exceptionDetails.exception?.description)) : resolve(m.result.result.value)));
  ws.send(JSON.stringify({ id: seq, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});
async function until(state) {
  for (let i = 0; i < 120; i++) {
    const s = await js('mag.update.status()');
    if (s.state === state) return s;
    if (s.state === 'error' && state !== 'error') throw Error(s.message);
    await sleep(500);
  }
  throw Error('等不到 ' + state);
}

try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    page = await fetch('http://127.0.0.1:9334/json').then((r) => r.json()).then((l) => l.find((t) => t.url.includes('index.html')), () => null);
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
  };
  await sleep(1500);

  await js('mag.update.check()');
  assert.match((await until('error')).message, /校验不通过/);
  assert.equal(versionOf(target), before);
  assert(!fs.existsSync(path.join(tmp, 'data/updates')));
  step('校验值不对：丢弃，不动现在的版本');

  digest = right;
  js('mag.update.check()').catch(() => {});
  assert.equal((await until('downloaded')).version, '99.0.0');
  step('下载、校验、取出新版');

  const old = child.pid;
  js('mag.update.install()').catch(() => {});
  let pids = [];
  for (let i = 0; i < 80; i++) {
    await sleep(500);
    pids = running();
    if (versionOf(target).startsWith('99') && pids.length && !pids.includes(old)) break;
  }
  assert.equal(versionOf(target), '99.0.0');
  assert(pids.length && !pids.includes(old), '没有重新打开');
  sh('/usr/bin/codesign', '--verify', '--deep', '--strict', target);
  await sleep(1000);
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'data/updates')).filter((f) => f.endsWith('.app') || f.endsWith('.dmg')), []);
  step(`${before} → 99.0.0，已换上并重新打开，没有留下旧文件`);
  for (const p of running()) process.kill(p);
  console.log('更新实测通过');
  process.exit(0);
} catch (e) {
  console.error('✖', e);
  child.kill('SIGKILL');
  process.exit(1);
}
