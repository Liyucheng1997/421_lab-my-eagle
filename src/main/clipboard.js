// 系统剪贴板里的图片和文字。Electron 45 起 clipboard 换成了和网页一样的异步接口（read / write + ClipboardItem）。
const { execFile } = require('child_process');
const { clipboard, ClipboardItem, nativeImage } = require('electron');
const mac = require('./mac');

// 剪贴板里的图片，统一成 PNG；没有图片返回 null
async function readImage() {
  for (const item of await clipboard.read()) {
    const type = item.types.find((t) => t === 'image/png') || item.types.find((t) => t.startsWith('image/') && t !== 'image/svg+xml');
    if (!type) continue;
    const buf = Buffer.from(await (await item.getType(type)).arrayBuffer());
    if (type === 'image/png') return buf;
    const img = nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) return img.toPNG();
  }
  return null;
}

const readText = () => clipboard.readText();

const isEmpty = async () => !(await clipboard.read()).some((item) => item.types.length);

const writePng = (png) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
const writeImage = (img) => writePng(img.toPNG());

// 复制文件，和在资源管理器里按 Ctrl+C 一样。路径从标准输入传：写在命令行里，几百个文件就超长了
function copyFiles(paths) {
  if (process.platform === 'darwin') return mac.copyFiles(paths);
  const script = `$ErrorActionPreference='Stop'; $r=New-Object IO.StreamReader([Console]::OpenStandardInput(),[Text.Encoding]::UTF8); Set-Clipboard -LiteralPath $r.ReadToEnd().Split([char]10)`;
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, (err) => (err ? reject(new Error('没能写入剪贴板，请重试')) : resolve()));
    child.stdin.on('error', () => {});
    child.stdin.end(paths.join('\n'));
  });
}

module.exports = { readImage, readText, isEmpty, writeImage, writePng, copyFiles };
