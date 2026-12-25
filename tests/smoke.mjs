// 把打好包的应用真正跑一遍：
//   Mac      node tests/smoke.mjs /Applications/Magpie.app
//   Windows  node tests/smoke.mjs dist/win-unpacked/Magpie.exe
// 用独立的配置目录和临时素材库，但会改系统剪贴板、发送真实按键，适合在 CI 里跑。截图存到 smoke/。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const MAC = process.platform === 'darwin';
const appPath = path.resolve(process.argv[2]);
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

// 假装接了一台 iPhone：小程序把这个文件夹当成设备（一张实况照片、一张截图、一段视频）
const device = path.join(tmp, 'device', '202602__');
fs.mkdirSync(device, { recursive: true });
if (MAC) {
  execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', path.resolve('build/icon.png'), '--out', path.join(device, 'IMG_0001.HEIC')], { stdio: 'ignore' });
  fs.writeFileSync(path.join(device, 'IMG_0001.MOV'), 'motion');
  fs.copyFileSync(path.resolve('build/icon.png'), path.join(device, 'IMG_0002.PNG'));
  fs.writeFileSync(path.join(device, 'IMG_0003.MOV'), Buffer.alloc(3 << 20, 'clip'));
}

let child, ws, seq = 0;
// 假的 Claude API：验证 Key、流式回答、追问时带上前文
const calls = [];
const apiServer = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.headers.authorization !== 'Bearer sk-ant-good') {
    res.writeHead(401, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid API key' } }));
  }
  if (req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data: [], has_more: false, first_id: null, last_id: null }));
  }
  const r = JSON.parse(body);
  calls.push(r);
  const text = `第${calls.length}次回答`;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  ev({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: r.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
  ev({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } });
  ev({ type: 'content_block_stop', index: 0 });
  ev({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  for (const c of text) ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: c } });
  if (r.messages.at(-1).content.at(-1).text === '慢慢说') return; // 一直不结束，用来测“停止”
  ev({ type: 'content_block_stop', index: 1 });
  ev({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  ev({ type: 'message_stop' });
  res.end();
});
await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));

const waiting = new Map();
const errors = [];

async function launch() {
  child = spawn(MAC ? path.join(appPath, 'Contents/MacOS/Magpie') : appPath, ['--remote-debugging-port=9333'], {
    env: { ...process.env, MAGPIE_USER_DATA: path.join(tmp, 'data'), ...(MAC ? { USERPROFILE: home, MAGPIE_USB_FOLDER: path.dirname(device) } : {}), MAGPIE_API_URL: `http://127.0.0.1:${apiServer.address().port}` }, stdio: 'inherit',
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
  if (MAC) try { execFileSync('/usr/sbin/screencapture', ['-x', path.join(shots, `${name}-screen.png`)]); } catch {}
}
async function quit() {
  const gone = new Promise((r) => child.once('exit', r));
  if (MAC) keystroke('q');
  else js('window.close()').catch(() => {});
  assert.notEqual(await Promise.race([gone, sleep(15000).then(() => 'timeout')]), 'timeout', '没有正常退出');
}
const step = async (name, fn, only = true) => {
  if (!only) return console.log('﹣ ' + name + '（只在 Mac 上测）');
  await fn();
  console.log('✔ ' + name);
};

try {
  await launch();
  await step('启动，显示欢迎页', async () => {
    const info = await js('mag.app.info()');
    assert.equal(info.platform, process.platform);
    assert(info.packaged);
    assert.equal(await js('document.documentElement.dataset.os || null'), MAC ? 'mac' : null);
    assert(await js(`!!document.querySelector('.welcome-card')`));
    await shot('1-welcome');
  });

  const src = path.join(tmp, 'src');
  fs.mkdirSync(src);
  const png = path.resolve('build/icon.png');
  const files = [MAC ? "it's a \"test\" 喜鹊.png" : "it's a test 喜鹊.png", 'cafe\u0301.png'].map((n) => path.join(src, n)); // é 是拆开的写法
  for (const f of files) fs.copyFileSync(png, f);
  const heic = path.join(src, 'photo.heic');
  let hasHeic = MAC;
  if (MAC) try { execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', '/System/Library/CoreServices/DefaultDesktop.heic', '-Z', '1200', '--out', heic], { stdio: 'ignore' }); } catch { hasHeic = false; }
  if (MAC && !fs.existsSync(heic)) {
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
  await step('复制图片，再粘贴导入', async () => {
    await js(`mag.lib.snapshot().then((s) => mag.items.copyImage(s.items[0].id))`);
    const [id] = await js('mag.import.clipboard(null)');
    const it = (await js('mag.lib.snapshot()')).items.find((i) => i.id === id);
    assert.equal(it.ext, 'png');
    assert.match(it.name, /^截图/);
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
  }, MAC);
  await step('用 API Key 对话：验证、存 Key、流式回答、追问、停止', async () => {
    await js(`mag.settings.set({ aiSource: 'api' })`);
    assert.equal((await js('mag.ai.status()')).error, 'no-key');
    await assert.rejects(js(`mag.ai.setKey('sk-ant-bad')`), /API Key 无效/);
    const st = await js(`mag.ai.setKey(' sk-ant-good\\n')`);
    assert(st.ok && st.keyTail === 'good', JSON.stringify(st));
    assert(!fs.readFileSync(path.join(tmp, 'data/ai-key.bin')).includes('sk-ant-good'), 'Key 没有加密');
    const talk = (text, extra = '') => js(`new Promise((resolve) => {
      const off = mag.ai.onEvent((e) => { if (e.kind === 'done' || e.kind === 'error') { off(); resolve(e); } });
      mag.ai.ask({ root: 'phone:test', id: 'smoke', text: ${JSON.stringify(text)}, ${extra} });
      ${text === '慢慢说' ? `setTimeout(() => mag.ai.stop('phone:test', 'smoke'), 1500);` : ''}
    })`);
    const image = `image: { type: 'image/jpeg', data: new Uint8Array([1, 2, 3]) }, context: '- 名称：测试'`;
    assert.equal((await talk('这是什么', image)).text, '第1次回答');
    assert.equal(await js(`mag.ai.needsImage('phone:test', 'smoke')`), false);
    assert.equal((await talk('再说说')).text, '第2次回答');
    assert.equal(calls[0].messages[0].content[0].type, 'image');
    assert.deepEqual(calls[1].messages.map((m) => m.role), ['user', 'assistant', 'user']);
    assert.deepEqual(calls[1].messages[0], calls[0].messages[0]);
    assert.equal(calls[1].messages[1].content[0].signature, 'sig');
    const stopped = await talk('慢慢说');
    assert.equal(stopped.error, '已停止');
    assert.equal(stopped.messages.length, 6);
    await js(`mag.settings.set({ aiModel: 'claude-haiku-5-5' })`);
    assert.equal(await js(`mag.ai.needsImage('phone:test', 'smoke')`), true);
    await talk('换个模型');
    assert.equal(calls.at(-1).model, 'claude-haiku-5-5');
    assert.equal(calls.at(-1).fallbacks, undefined);
  });
  await step('手机配对二维码', async () => {
    const st = await js('mag.phone.state()');
    assert(st.interfaces.length);
    assert.match((await js(`mag.phone.pair(${JSON.stringify(st.interfaces[0].host)})`)).qr, /^data:image/);
    await js('mag.phone.cancel()');
  });

  await step('数据线小程序：列出照片和视频、缩略图、原图、导入、删除、移动', async () => {
    let st;
    for (let i = 0; i < 20 && !st?.items?.length; i++) {
      await sleep(300);
      st = await js('mag.usb.state()');
    }
    assert(st.connected && st.items.length === 3, JSON.stringify(st));
    const live = st.items.find((i) => i.name === 'IMG_0001.HEIC');
    assert.equal(live.live, 6);
    assert.equal(live.album, '2026 年 2 月');
    const clip = st.items.find((i) => i.name === 'IMG_0003.MOV');
    assert.equal(clip.live, undefined);
    for (const it of st.items) if (it !== clip) assert.equal(await js(`mag.usb.preview(${JSON.stringify(it.id)}, false).then((b) => b[0] === 0xff && b[1] === 0xd8)`), true);
    assert(await js(`mag.usb.original(${JSON.stringify(live.id)}).then((b) => b.length > 100)`));
    assert.equal(await js(`mag.usb.transfer({ ids: ${JSON.stringify(st.items.map((i) => i.id))}, folder: '', mode: 'copy' })`), 3);
    const lib = (await js('mag.lib.snapshot()')).items;
    assert.equal(lib.find((i) => i.name === 'IMG_0001').liveExt, 'mov');
    const original = fs.readFileSync(path.join(device, 'IMG_0003.MOV'));
    assert(fs.readFileSync(lib.find((i) => i.name === 'IMG_0003').filePath).equals(original), '视频内容不对');
    assert(fs.readFileSync(fileURLToPath(await js(`mag.usb.video(${JSON.stringify(clip.id)})`))).equals(original), '播放用的视频内容不对');
    const out = path.join(tmp, '输出');
    fs.mkdirSync(out);
    await js(`mag.usb.transfer({ ids: ${JSON.stringify([live.id, clip.id])}, dir: ${JSON.stringify(out)}, mode: 'copy' })`); // 电脑上任意一个文件夹
    assert.deepEqual(fs.readdirSync(out).sort(), ['IMG_0001.HEIC', 'IMG_0001.MOV', 'IMG_0003.MOV']);
    assert(fs.readFileSync(path.join(out, 'IMG_0003.MOV')).equals(original));
    await js(`mag.usb.transfer({ ids: [${JSON.stringify(live.id)}], mode: 'trash' })`);
    assert.deepEqual(fs.readdirSync(device).sort(), ['IMG_0002.PNG', 'IMG_0003.MOV']); // 实况照片的视频一起删
    await sleep(500);
    const now = (await js('mag.usb.state()')).items.find((i) => i.name === clip.name); // 重新列过，编号变了
    await js(`mag.usb.transfer({ ids: [${JSON.stringify(now.id)}], folder: '', mode: 'move' })`);
    assert.deepEqual(fs.readdirSync(device), ['IMG_0002.PNG']);
    assert.equal((await js('mag.lib.snapshot()')).items.filter((i) => i.name === 'IMG_0003').length, 2);
  }, MAC);
  await step('打开素材库界面', async () => {
    await cdp('Page.reload'); // 页面里的 location.reload() 会被主进程的 will-navigate 拦下
    await sleep(4000);
    assert(!(await js(`!!document.querySelector('.welcome')`)), '还停在欢迎页');
    assert(await js(`document.querySelectorAll('.card, .item, [data-id]').length`) > 0);
    // 左上角三个按钮的位置不能压到界面上的按钮
    if (MAC) assert(await js(`document.querySelector('.lib-switch').getBoundingClientRect().left >= 80`));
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
  }, MAC);
  await step('预览', async () => {
    await js(`document.activeElement.blur()`);
    const { x, y } = await js(`(() => { const r = [...document.querySelectorAll('.card[data-id]')].find((c) => c.querySelector('img')).getBoundingClientRect(); /* 第一格可能是视频 */ return { x: r.x + 40, y: r.y + 40 }; })()`);
    for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
    await sleep(1500);
    assert(await js(`!!document.querySelector('.viewer img.main')`), '预览没有打开');
    if (MAC) assert(await js(`document.querySelector('.viewer [data-a=close]').getBoundingClientRect().left >= 80`));
    await shot('3-viewer');
  });
  await step('退出', quit);
  await launch();
  await step('重新打开，记得上次的素材库', async () => {
    assert((await js('mag.lib.snapshot()')).items.length >= 4);
    assert((await js('mag.ai.status()')).ok, '重开后 API Key 读不出来');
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
