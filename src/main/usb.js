// iPhone / iPad by cable. A small helper reads the device: usb/MagpieUsb.cs through Windows Portable Devices,
// usb/MagpieUsb.swift through ImageCaptureCore on a Mac. Both live in usb/bin (packaged: resources/usb) and
// speak Magpie Link v1 on stdio, so the same Phone logic (index, previews, verified copy / move / delete)
// serves it. The helper waits for an Apple device and exits when it is unplugged; we start it again.
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { Duplex } = require('node:stream');
const { Phone, isVideo, outgoing } = require('./phone');

// The helper's stdout/stdin as one stream, the shape Phone.accept reads frames from and writes to.
function stdio(child) {
  const stream = new Duplex({
    read() { child.stdout.resume(); },
    write(chunk, _enc, done) { child.stdin.write(chunk, done); },
    final(done) { child.stdin.end(); done(); },
    destroy(err, done) { try { child.kill(); } catch {} done(err); },
  });
  child.stdout.on('data', data => { if (!stream.push(data)) child.stdout.pause(); });
  child.stdout.on('end', () => stream.push(null));
  child.stdin.on('error', () => stream.destroy());
  stream.trusted = true; // a local process we started, not a network peer: no QR pairing
  return stream;
}

class UsbPhone extends Phone {
  constructor(library, send, heic, clips) {
    super(library, send, null, clips);
    this.heic = heic;
    this.trashing = '正在从设备删除…';
  }
  // The device only keeps small (160 px) thumbnails, so the large preview decodes the original.
  async preview(id, large) {
    if (!large) return super.preview(id, false);
    const item = this.photos.get(id);
    if (!item) throw Error('照片已变动');
    if (isVideo(item.name) || item.size > 64 * 1024 * 1024) return super.preview(id, false);
    const { bytes } = await this.request('original', { id });
    if (!bytes) throw Error('无法预览');
    return /\.hei[cf]$/i.test(item.name) ? this.heic.decodeBuffer(bytes, 2048) : bytes;
  }
  // The helper writes the file itself (it runs on this computer), so size does not matter.
  save(item, file, onPercent) {
    let shown = -1;
    return this.request('save', { id: item.id, path: file }, done => {
      const percent = Math.min(99, Math.floor(done / item.size * 100));
      if (percent !== shown) onPercent?.(shown = percent);
    });
  }
}

function register({ app, ipcMain, library, send }) {
  const helper = process.platform === 'win32' ? 'MagpieUsb.exe' : 'MagpieUsb';
  const exe = app.isPackaged ? path.join(process.resourcesPath, 'usb', helper)
    : path.join(__dirname, '..', '..', 'usb', 'bin', helper);
  const phone = new UsbPhone(library, (ev, data) => send(ev.replace(/^phone:/, 'usb:'), data), require('./heic'), path.join(app.getPath('userData'), 'usb-videos'));
  phone.cleanUp();
  require('./device-files').serve('usb', phone);
  const cache = path.join(app.getPath('userData'), 'usb-cache'); // what each device's photos are, to reconnect fast
  let child = null, timer = null, quitting = false;
  function run() {
    const started = Date.now();
    // Test hook: MAGPIE_USB_FAKE=<script> runs a stand-in device helper (Node) instead of the real one.
    child = process.env.MAGPIE_USB_FAKE
      ? spawn(process.execPath, [process.env.MAGPIE_USB_FAKE], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
      : spawn(exe, [cache], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const current = child;
    const stream = stdio(current);
    phone.accept(stream);
    let done = false;
    const again = () => {
      if (done) return;
      done = true;
      if (child === current) child = null;
      stream.destroy();
      // A helper that dies right away (missing, crashing) is retried slowly.
      if (!quitting) timer = setTimeout(run, Date.now() - started < 5000 ? 15000 : 2000);
    };
    current.on('exit', again);
    current.on('error', again);
  }
  if (process.env.MAGPIE_USB_FAKE || (['win32', 'darwin'].includes(process.platform) && fs.existsSync(exe))) run();
  const handlers = {
    state: () => ({ ...phone.status(), items: [...phone.photos.values()] }),
    refresh: () => phone.refresh(),
    preview: (id, large) => phone.preview(id, large),
    original: id => phone.original(id),
    video: id => phone.video(id),
    cancelVideo: id => phone.cancelVideo(id),
    transfer: opts => phone.transfer(opts),
    ...outgoing({ app, ipcMain, phone, kind: 'usb' }),
  };
  for (const [action, fn] of Object.entries(handlers)) ipcMain.handle('usb:' + action, (_, ...args) => fn(...args));
  app.on('before-quit', () => {
    quitting = true;
    clearTimeout(timer);
    child?.kill();
    phone.cleanUp();
  });
}

module.exports = { UsbPhone, stdio, register };
