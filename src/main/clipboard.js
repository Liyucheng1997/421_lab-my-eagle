// 系统剪贴板里的图片和文字。Electron 45 起 clipboard 换成了和网页一样的异步接口（read / write + ClipboardItem）。
const { clipboard, ClipboardItem, nativeImage } = require('electron');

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

const writeImage = (img) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([img.toPNG()], { type: 'image/png' }) })]);

module.exports = { readImage, readText, isEmpty, writeImage };
