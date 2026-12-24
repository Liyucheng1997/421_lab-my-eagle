// 在 Mac 上把打好包的应用真正跑一遍：node tests/smoke-mac.mjs /Applications/Magpie.app
// 用独立的配置目录和临时素材库，但会改系统剪贴板、发送真实按键，适合在 CI 里跑。截图存到 smoke/。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const appPath = process.argv[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-smoke-'));
const shots = path.resolve('smoke');
fs.mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const osa = (s) => execFileSync('/usr/bin/osascript', ['-e', s], { encoding: 'utf8', timeout: 20000 }).trim();
const keystroke = (key) => osa(`tell application "System Events" to keystroke "${key}" using command down`);

// 一个假的 claude，只看能不能找到并运行
const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
fs.writeFileSync(path.join(home, '.local/bin/claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n', { mode: 0o755 });

let child, ws, seq = 0;
const waiting = new Map();
const errors = [];

async function launch() {
  child = spawn(path.join(appPath, 'Contents/MacOS/Magpie'), ['--remote-debugging-port=9333'], {
    env: { ...process.env, MAGPIE_USER_DATA: path.join(tmp, 'data'), USERPROFILE: home }, stdio: 'inherit',
  });
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    page = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.includes('index.html')), () => null);
  }
  assert(page, '应用没有启动');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (!m.id) return;
    const { resolve, reject } = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) reject(Error(m.error.message)); else resolve(m.result);
  };
  await cdp('Runtime.enable');
  await sleep(1500);
}
const cdp = (method, params = {}) => new Promise((resolve, reject) => {
  waiting.set(++seq, { resolve, reject });
  ws.send(JSON.stringify({ id: seq, method, params }));
});
async function js(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  try { execFileSync('/usr/sbin/screencapture', ['-x', path.join(shots, `${name}-screen.png`)]); } catch {}
}
async function quit() {
  const gone = new Promise((r) => child.once('exit', r));
  keystroke('q');
  assert.notEqual(await Promise.race([gone, sleep(15000).then(() => 'timeout')]), 'timeout', '⌘Q 没有退出');
}
const step = async (name, fn) => {
  await fn();
  console.log('✔ ' + name);
};

try {
  await launch();
  await step('启动，显示欢迎页', async () => {
    const info = await js('mag.app.info()');
    assert.equal(info.platform, 'darwin');
    assert(info.packaged);
    assert.equal(await js('document.documentElement.dataset.os'), 'mac');
    assert(await js(`!!document.querySelector('.welcome-card')`));
    await shot('1-welcome');
  });

  const src = path.join(tmp, 'src');
  fs.mkdirSync(src);
  const png = path.resolve('build/icon.png');
  const files = ["it's a \"test\" 喜鹊.png", 'cafe\u0301.png'].map((n) => path.join(src, n)); // é 是拆开的写法
  for (const f of files) fs.copyFileSync(png, f);
  const heic = path.join(src, 'photo.heic');
  let hasHeic = true;
  try { execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', '/System/Library/CoreServices/DefaultDesktop.heic', '-Z', '1200', '--out', heic], { stdio: 'ignore' }); } catch { hasHeic = false; }
  if (!hasHeic || !fs.existsSync(heic)) {
    try { execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', png, '--out', heic], { stdio: 'ignore' }); hasHeic = fs.existsSync(heic); } catch { hasHeic = false; }
  }

  const lib = path.join(tmp, '素材.library');
  await step('新建素材库、导入文件', async () => {
    await js(`mag.lib.create({ dir: ${JSON.stringify(lib)} })`);
    const ids = await js(`mag.import.paths(${JSON.stringify(files)}, {})`);
    assert.equal(ids.length, 2);
    const names = (await js('mag.lib.snapshot()')).items.map((i) => i.name);
    assert(names.includes('caf\u00e9'), '文件名没有统一成 NFC');
  });
  await step('复制文件到系统剪贴板，再粘贴导入', async () => {
    await js(`mag.lib.snapshot().then((s) => mag.items.copyFiles(s.items.map((i) => i.id)))`);
    assert.equal((await js('mag.import.clipboard(null)')).length, 2);
    assert.equal((await js('mag.lib.snapshot()')).items.length, 4);
  });
  if (hasHeic) await step('HEIC 解码', async () => {
    const [id] = await js(`mag.import.paths([${JSON.stringify(heic)}], {})`);
    assert((await js(`mag.items.decode(${JSON.stringify(id)}, 0).then((r) => r.width)`)) > 0);
  });
  else console.log('﹣ HEIC 解码：这台机器造不出样张，跳过');
  await step('找到并运行 Claude Code', async () => {
    const st = await js('mag.ai.status()');
    assert(st.ok, JSON.stringify(st));
    assert.match(st.version, /9\.9\.9/);
  });
  await step('手机配对二维码', async () => {
    const st = await js('mag.phone.state()');
    assert(st.interfaces.length);
    assert.match((await js(`mag.phone.pair(${JSON.stringify(st.interfaces[0].host)})`)).qr, /^data:image/);
    await js('mag.phone.cancel()');
  });

  await step('打开素材库界面', async () => {
    await js('location.reload()').catch(() => {});
    await sleep(4000);
    assert(await js(`document.querySelectorAll('.card, .item, [data-id]').length`) > 0);
    // 左上角三个按钮的位置不能压到界面上的按钮
    assert(await js(`document.querySelector('.lib-switch').getBoundingClientRect().left >= 80`));
    await shot('2-library');
  });
  await step('⌘A 全选素材、⌘V 粘贴进搜索框', async () => {
    osa(`tell application "System Events" to set frontmost of (first process whose unix id is ${child.pid}) to true`);
    await sleep(800);
    keystroke('a');
    await sleep(500);
    const n = await js(`document.querySelectorAll('.card.selected, .card.sel, [data-id].selected, [data-id].sel').length`);
    assert(n >= 4, `选中了 ${n} 个`);
    execFileSync('/usr/bin/pbcopy', { input: 'magpie' });
    keystroke('f');
    await sleep(300);
    keystroke('v');
    await sleep(500);
    assert.equal(await js(`document.querySelector('.search input').value`), 'magpie');
    keystroke('a');
    keystroke('x');
    await sleep(500);
    assert.equal(await js(`document.querySelector('.search input').value`), '');
  });
  await step('预览', async () => {
    await js(`document.activeElement.blur()`);
    const { x, y } = await js(`(() => { const r = document.querySelector('[data-id]').getBoundingClientRect(); return { x: r.x + 40, y: r.y + 40 }; })()`);
    for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
    await sleep(1500);
    assert(await js(`document.querySelector('.viewer [data-a=close]').getBoundingClientRect().left >= 80`));
    await shot('3-viewer');
  });
  await step('⌘Q 退出', quit);
  await launch();
  await step('重新打开，记得上次的素材库', async () => {
    assert((await js('mag.lib.snapshot()')).items.length >= 4);
    await quit();
  });
  assert.deepEqual(errors, [], '界面有报错');
  console.log('\n全部通过');
} catch (e) {
  console.error('✖', e);
  if (errors.length) console.error('界面报错：', errors);
  try { await shot('failure'); } catch {}
  child?.kill('SIGKILL');
  process.exit(1);
}
process.exit(0);
