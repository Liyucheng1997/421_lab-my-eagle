// 生成应用图标：npm run icon（用 Electron 渲染 SVG → PNG，再打包成多尺寸 ICO）
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect x="64" y="64" width="896" height="896" rx="208" fill="#0071e3"/>
  <g transform="rotate(-10 512 540)">
    <rect x="236" y="270" width="470" height="470" rx="64" fill="#ffffff" opacity="0.38"/>
  </g>
  <rect x="318" y="300" width="470" height="470" rx="64" fill="#ffffff"/>
  <circle cx="660" cy="420" r="46" fill="#0071e3"/>
  <path d="M370 700 L500 520 Q512 503 526 518 L600 600 L640 560 Q654 545 668 560 L738 640 L738 706 Q738 718 726 718 L382 718 Q366 718 370 700 Z" fill="#0071e3"/>
</svg>`;

function ico(pngs) {
  // ICO 文件头 + 目录 + 直接内嵌 PNG（Vista 以后都支持）
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, buf }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(buf.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += buf.length;
  });
  return Buffer.concat([head, dir, ...pngs.map((p) => p.buf)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  const html = `<html><body style="margin:0;background:transparent">${SVG.replace('<svg ', '<svg width="1024" height="1024" ')}</body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 500));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const out = path.join(__dirname, '../build');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), img.resize({ width: 512, height: 512, quality: 'best' }).toPNG());
  fs.writeFileSync(path.join(out, 'icon.svg'), SVG);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  fs.writeFileSync(path.join(out, 'icon.ico'), ico(sizes.map((size) => ({ size, buf: img.resize({ width: size, height: size, quality: 'best' }).toPNG() }))));
  // iPhone 端：圆角由系统裁，图要铺满、不能透明
  const full = SVG.replace('viewBox="0 0 1024 1024"', 'viewBox="64 64 896 896"').replace(' rx="208"', '');
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;overflow:hidden;background:#0071e3">${full.replace('<svg ', '<svg width="1024" height="1024" ')}</body></html>`));
  await new Promise((r) => setTimeout(r, 500));
  fs.writeFileSync(path.join(__dirname, '../ios/icon.png'), (await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })).resize({ width: 1024, height: 1024 }).toPNG());
  console.log('icon written');
  app.quit();
});
