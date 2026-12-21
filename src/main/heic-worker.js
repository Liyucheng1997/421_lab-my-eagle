// HEIC / HEIF 解码（苹果照片）：libheif 的 wasm 版本跑在独立线程里，不卡主进程
const { parentPort } = require('worker_threads');
const fs = require('fs');
const decode = require('heic-decode');

parentPort.on('message', async ({ id, file, buffer: given }) => {
  try {
    const buffer = given ? Buffer.from(given) : await fs.promises.readFile(file);
    const { width, height, data } = await decode({ buffer });
    // RGBA → BGRA，nativeImage.createFromBitmap 在 Windows 上要 BGRA
    const out = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < out.length; i += 4) {
      const r = out[i];
      out[i] = out[i + 2];
      out[i + 2] = r;
    }
    parentPort.postMessage({ id, width, height, data: out.buffer }, [out.buffer]);
  } catch (e) {
    parentPort.postMessage({ id, error: e.message || String(e) });
  }
});
