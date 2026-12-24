// Mac 版的应用内更新。electron-updater 在 Mac 上要求苹果开发者签名，Magpie 没有，所以自己做：
//   从 GitHub Releases 下载 dmg → 核对 GitHub 给出的 SHA-256 → 取出里面的 Magpie.app，核对签名完整、应用标识和版本号
//   → 退出后由一段小脚本把旧的换成新的，再打开。哪一步不对都保留现在这份。
const { app, net } = require('electron');
const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }, (err, out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().split('\n').pop())) : resolve(String(out).trim())));
});

const dir = () => path.join(app.getPath('userData'), 'updates');
const bundle = () => path.resolve(app.getPath('exe'), '../../..'); // …/Magpie.app/Contents/MacOS/Magpie
let ready = null; // { app, dmg }：准备好、等着换上的新版

// 直接在 dmg 里打开、被系统隔离到临时位置、或没有写权限时，换不了自己
function supported() {
  const cur = bundle();
  if (!cur.endsWith('.app') || cur.startsWith('/Volumes/') || cur.includes('/AppTranslocation/')) return false;
  try {
    fs.accessSync(path.dirname(cur), fs.constants.W_OK);
    fs.accessSync(cur, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function download(asset, file, onProgress) {
  const want = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '')?.[1].toLowerCase();
  if (!want) throw new Error('这个版本没有校验值，不能自动更新');
  const res = await net.fetch(asset.browser_download_url);
  if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
  const total = asset.size || Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const out = await fs.promises.open(file, 'w');
  let done = 0;
  let shown = -1;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      await out.write(chunk);
      done += chunk.length;
      const percent = total ? Math.min(99, Math.floor((done / total) * 100)) : 0;
      if (percent !== shown) onProgress((shown = percent));
    }
  } finally {
    await out.close();
  }
  if (hash.digest('hex') !== want) throw new Error('下载的安装包校验不通过，已丢弃');
}

async function prepare(asset, version, onProgress) {
  ready = null;
  fs.rmSync(dir(), { recursive: true, force: true });
  fs.mkdirSync(dir(), { recursive: true });
  const dmg = path.join(dir(), `Magpie-${version}-mac.dmg`);
  const mount = path.join(dir(), 'dmg');
  const next = path.join(dir(), 'Magpie.app');
  try {
    await download(asset, dmg, onProgress);
    fs.mkdirSync(mount);
    await run('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount]);
    try {
      await run('/usr/bin/ditto', [path.join(mount, 'Magpie.app'), next]);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', mount, '-force']).catch(() => {});
    }
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
    const info = (app_, key) => run('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, path.join(app_, 'Contents/Info.plist')]);
    if ((await info(next, 'CFBundleIdentifier')) !== (await info(bundle(), 'CFBundleIdentifier'))) throw new Error('安装包里不是 Magpie');
    if ((await info(next, 'CFBundleShortVersionString')) !== version) throw new Error('安装包的版本号不对');
    ready = { app: next, dmg };
  } catch (e) {
    fs.rmSync(dir(), { recursive: true, force: true });
    throw e;
  }
}

// 等 Magpie 退出后换上新版。换不了（比如系统不允许改动应用）就放回旧的，并打开 dmg 让用户自己拖
const SWAP = `
pid=$1; next=$2; cur=$3; old=$4; dmg=$5; reopen=$6
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i+1)); [ $i -gt 300 ] && exit 1
  sleep 0.2
done
ok=
if mv "$cur" "$old"; then
  if mv "$next" "$cur"; then ok=1; else rm -rf "$cur"; mv "$old" "$cur"; fi
fi
if [ "$ok" ]; then rm -rf "$old" "$dmg"; elif [ "$reopen" = 1 ]; then open "$dmg"; fi
[ "$reopen" = 1 ] && open "$cur"
exit 0
`;

// 在 will-quit 里调用：reopen 为 true 时换完重新打开
function swapOnQuit(reopen) {
  if (!ready) return;
  const { app: next, dmg } = ready;
  ready = null;
  spawn('/bin/sh', ['-c', SWAP, 'magpie-update', String(process.pid), next, bundle(), path.join(dir(), 'old.app'), dmg, reopen ? '1' : '0'], { detached: true, stdio: 'ignore', cwd: '/' }).unref();
}

module.exports = { supported, prepare, swapOnQuit };
