// Magpie Link v1. The phone initiates TLS and pins the DER certificate from the QR.
const tls = require('node:tls');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const { FolderStore } = require('./folder-store');
const { randomBytes, X509Certificate, createHash } = require('node:crypto');
const QRCode = require('qrcode');
const selfsigned = require('selfsigned');

const secret = () => randomBytes(32).toString('base64url');
const hash = data => createHash('sha256').update(data).digest('hex');
const CHUNK = 4 * 1024 * 1024; // how much of a video a phone sends at a time
const MAX_IMAGE = 128 * 1024 * 1024;
const formats = /\.(jpe?g|png|gif|webp|heic|heif|avif|bmp|dng|tiff?)$/i;
const isVideo = name => /\.(mov|mp4|m4v|3gp|mkv|webm)$/i.test(name);
const viewable = /\.(jpe?g|png|gif|webp|avif|bmp|hei[cf])$/i; // what the viewer can show once HEIC is decoded
// Hyper-V/WSL/VM switches only exist inside this PC; a phone on Wi-Fi can never reach them.
const hostOnly = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|vboxnet|Docker|Loopback/i;
const unlikely = /virtual|vpn|tap|tun|tailscale|zerotier|radmin|hamachi/i;
function interfaces() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    list.filter(i => !i.internal && i.family === 'IPv4' && !i.address.startsWith('169.254.'))
      .map(i => ({ name, host: i.address })));
  const usable = all.filter(i => !hostOnly.test(i.name));
  return (usable.length ? usable : all)
    .sort((a,b) => Number(unlikely.test(a.name)) - Number(unlikely.test(b.name)));
}

function write(socket, data) {
  const json = Buffer.from(JSON.stringify(data));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(json.length);
  socket.write(Buffer.concat([size, json]));
}

// Read exact lengths without quadratic Buffer.concat on large images.
async function readFrames(socket, receive) {
  let target = Buffer.alloc(4), offset = 0, stage = 'length', header;
  for await (const chunk of socket) {
    socket.seen = Date.now(); // per chunk, so a long image transfer counts as alive
    let pos = 0;
    while (pos < chunk.length) {
      const n = chunk.copy(target, offset, pos, pos + target.length - offset);
      pos += n;
      offset += n;
      if (offset !== target.length) continue;
      offset = 0;
      if (stage === 'length') {
        const size = target.readUInt32BE();
        if (!size || size > 1024 * 1024) throw Error('消息过长');
        target = Buffer.allocUnsafe(size);
        stage = 'json';
        continue;
      }
      if (stage === 'json') {
        header = JSON.parse(target.toString());
        if (header.bytes) {
          if (!Number.isSafeInteger(header.bytes) || header.bytes < 1 || header.bytes > MAX_IMAGE || !socket.paired) throw Error('无效图片');
          target = Buffer.allocUnsafe(header.bytes);
          stage = 'payload';
          continue;
        }
      }
      receive(header, stage === 'payload' ? target : null);
      stage = 'length';
      target = Buffer.alloc(4);
    }
  }
}

class Phone {
  constructor(library, send, storage, clips) {
    this.library = library;
    this.send = send;
    this.storage = storage;
    this.clips = clips; // folder for videos being watched; emptied when the device goes away
    this.watched = new Map(); // id -> { url: Promise, file }
    this.clip = 0;
    this.pending = new Map();
    this.busy = false;
    this.seq = 0;
    this.sockets = new Set();
    this.photos = new Map();
  }
  status() {
    return { connected: !!this.peer, name: this.name, platform: this.platform, host: this.host,
      remembered: !!this.key, canTrash: !!this.canTrash, canVideo: !!this.canVideo, permanent: !!this.permanent, limited: !!this.limited };
  }
  notify() { this.send('phone:status', this.status()); }
  async start(host, saved) {
    const keys = saved || await selfsigned.generate([{ name: 'commonName', value: 'Magpie' }],
      { keySize: 2048, algorithm: 'sha256', days: 365 });
    const server = tls.createServer({ key: keys.private, cert: keys.cert, minVersion: 'TLSv1.2', handshakeTimeout: 8000 },
      socket => this.accept(socket));
    server.maxConnections = 8;
    server.on('connection', socket => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(saved?.port || 0, host, resolve);
    });
    this.server = server;
    this.host = host;
    this.credentials = { private: keys.private, cert: keys.cert, host, port: server.address().port };
    this.pin = new X509Certificate(keys.cert).fingerprint256.replaceAll(':', '').toLowerCase();
    this.key = saved?.key;
    this.name = saved?.name;
    this.notify();
  }
  async pair(host) {
    if (this.peer || this.busy || this.starting) throw Error('手机已连接或正在配对');
    this.starting = true;
    this.cancelled = false;
    try {
      if (!this.server || this.host !== host) {
        this.stop();
        await this.start(host);
        if (this.cancelled) { this.stop(); throw Error('已取消配对'); }
      }
      this.token = secret();
      this.expires = Date.now() + 120000;
      const code = { magpie: 1, host, port: this.credentials.port, pin: this.pin, token: this.token };
      return { qr: await QRCode.toDataURL(JSON.stringify(code), { width: 360, margin: 3 }), expires: this.expires };
    } finally { this.starting = false; }
  }
  disconnect() {
    clearInterval(this.heartbeat);
    this.peer?.destroy();
    this.peer = null;
    this.photos.clear();
    for (const id of [...this.watched.keys()]) this.dropClip(id);
    this.incoming = null;
    this.listing = this.again = false;
    for (const { reject } of this.pending.values()) reject(Error('手机已断开，请核对手机上的操作结果'));
    this.pending.clear();
    this.notify();
  }
  stop(forget = true) {
    clearInterval(this.heartbeat);
    this.server?.close();
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    this.host = this.name = this.token = this.key = null;
    if (forget) this.storage?.save(null);
    this.disconnect();
  }
  // `socket` is a TLS socket from a phone, or (trusted) the local USB helper's stdio.
  accept(socket) {
    socket.setNoDelay?.(true);
    socket.setTimeout?.(10000, () => socket.destroy());
    readFrames(socket, (m, bytes) => {
      if (!socket.paired) {
        const fresh = this.token && m.token === this.token && Date.now() < this.expires;
        if (m.op !== 'hello' || m.v !== 1 || (!socket.trusted && !fresh && (!this.key || m.key !== this.key))) throw Error('配对失败');
        if (this.peer) {
          if (fresh) throw Error('设备已连接');
          // Same paired phone coming back (e.g. Wi-Fi dropped while the screen was off) before the
          // old socket timed out here: the old one is dead, let the new one take over.
          this.disconnect();
        }
        this.token = null;
        if (fresh) this.key = secret();
        this.platform = m.platform === 'ios' ? 'ios' : 'android';
        this.canTrash = m.trash === true;
        this.permanent = m.permanent === true;
        this.canVideo = m.video === true || m.usb === true;
        this.name = String(m.name || this.platform).slice(0, 60);
        if (fresh) this.storage?.save({ ...this.credentials, key: this.key, name: this.name });
        socket.paired = true;
        this.peer = socket;
        socket.setTimeout?.(50000);
        clearInterval(this.heartbeat);
        // Our own pings reset Node's idle timeout, so check that the phone is actually answering.
        this.heartbeat = setInterval(() => {
          if (this.peer !== socket) return;
          // A pending request has its own timeout (the phone may be hashing photos before a delete).
          if (Date.now() - socket.seen > 45000 && !this.pending.size) return socket.destroy();
          write(socket, { op: 'ping' });
        }, 15000);
        write(socket, { op: 'welcome', key: this.key, name: os.hostname(), video: true });
        this.notify();
        this.refresh();
        return;
      }
      if (socket !== this.peer) return;
      if (m.op === 'pong') return;
      if (m.op === 'changed') return this.refresh();
      if (m.op === 'begin') {
        this.incoming = new Map();
        this.limited = m.limited === true;
        return;
      }
      if (m.op === 'page') {
        for (const item of m.items) {
          const { id, name, size, album, live } = item;
          if (!this.incoming || this.incoming.size >= 500000 || typeof id !== 'string' || !id || id.length > 256 ||
              typeof name !== 'string' || typeof album !== 'string' || !Number.isSafeInteger(size) ||
              (live !== undefined && !(Number.isSafeInteger(live) && live > 0 && live <= MAX_IMAGE))) throw Error('索引格式错误');
          // live: byte size of the Live Photo's MOV, which travels with the photo (USB helper only).
          const photo = live ? { id, name, size, album, live } : { id, name, size, album };
          // Optional, absent from older phone apps: time taken, time the file was saved (both ms), camera roll or not.
          for (const key of ['time', 'saved']) if (Number.isSafeInteger(item[key]) && item[key] > 0) photo[key] = item[key];
          if (typeof item.camera === 'boolean') photo.camera = item.camera;
          this.incoming.set(id, photo);
        }
        return this.partial();
      }
      if (m.op === 'end' && this.incoming) {
        this.photos = this.incoming;
        this.incoming = null;
        this.notify();
        this.send('phone:index', [...this.photos.values()]);
        if (this.loading) { this.loading = false; this.send('phone:progress', ''); }
        this.listing = false;
        if (this.again) this.refresh();
        return;
      }
      if (m.op === 'error') {
        this.listing = false;
        if (this.loading) { this.loading = false; this.send('phone:progress', ''); }
        this.photos.clear();
        this.send('phone:index', []);
        return this.send('phone:error', String(m.error));
      }
      if (m.op === 'progress') {
        // The device works on one request at a time: while it reports progress, none of the others is late.
        for (const p of this.pending.values()) p.touch();
        return this.pending.get(m.req)?.progress?.(m.done);
      }
      const pending = this.pending.get(m.req);
      if (!pending) return;
      this.pending.delete(m.req);
      if (m.error) pending.reject(Error(String(m.error)));
      else pending.resolve({ ...m, bytes });
    }).catch(() => socket.destroy()).finally(() => {
      if (socket === this.peer) {
        clearInterval(this.heartbeat);
        this.disconnect();
      }
    });
  }
  // First listing of a connection: show photos as they arrive (a freshly plugged iPhone can take minutes).
  // A later refresh keeps the old list on screen until the new one is complete.
  partial() {
    if (this.photos.size && this.photos !== this.incoming) return;
    this.photos = this.incoming;
    const now = Date.now();
    if (now - (this.shown || 0) < 500) return;
    this.shown = now;
    this.loading = true;
    this.send('phone:index', [...this.incoming.values()]);
    this.send('phone:progress', '正在读取相册… 已读到 ' + this.incoming.size + ' 项');
  }
  refresh() {
    if (!this.peer) return;
    if (this.listing) { this.again = true; return; }
    this.listing = true;
    this.again = false;
    write(this.peer, { op: 'list' });
  }
  tell(message) { if (this.peer) write(this.peer, message); }
  request(op, body, progress) {
    return new Promise((resolve, reject) => {
      if (!this.peer || this.pending.size >= 32) return reject(Error('手机离线或忙碌'));
      const req = ++this.seq;
      let timer;
      const touch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          this.pending.delete(req);
          reject(Error('手机响应超时，请核对手机上的操作结果'));
        }, op === 'trash' ? 180000 : 60000);
      };
      touch();
      this.pending.set(req, {
        op, id: body?.id, path: body?.path, touch, progress,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      write(this.peer, { op, req, ...body });
    });
  }
  // Full resolution for the viewer: the verified original, HEIC decoded at full size.
  // Formats Chromium cannot show (DNG, TIFF) and huge files stay on the large preview.
  async original(id) {
    const item = this.photos.get(id);
    if (!item) throw Error('照片已变动');
    if (!viewable.test(item.name) || item.size > 64 * 1024 * 1024) return this.preview(id, true);
    const { bytes, sha256 } = await this.request('original', { id });
    if (!bytes || bytes.length !== item.size || hash(bytes) !== sha256) throw Error('原图传输校验失败');
    return /\.hei[cf]$/i.test(item.name) ? this.heic.decodeBuffer(bytes, 0) : bytes;
  }
  async preview(id, large) {
    if (!this.photos.has(id)) throw Error('照片已变动');
    const { bytes } = await this.request(large ? 'preview' : 'thumb', { id });
    if (!bytes) throw Error('无法预览');
    return bytes;
  }
  // Videos go straight to disk, whatever their size. A phone sends them piece by piece, so previews get
  // their turn in between; the cable helper writes the file itself (see UsbPhone). Resolves to { sha256 }.
  async save(item, file, onPercent, clip) {
    const sum = createHash('sha256');
    const out = await fs.promises.open(file, 'w');
    let shown = -1;
    try {
      for (let at = 0; at < item.size;) {
        if (clip?.cancelled) throw Error('已取消');
        const length = Math.min(CHUNK, item.size - at);
        const { bytes, sha256 } = await this.request('chunk', { id: item.id, at, length });
        if (!bytes || bytes.length !== length || hash(bytes) !== sha256) throw Error('视频传输校验失败');
        await out.appendFile(bytes);
        sum.update(bytes);
        at += length;
        const percent = Math.min(99, Math.floor(at / item.size * 100));
        if (percent !== shown) onPercent?.(shown = percent);
      }
    } finally { await out.close(); }
    return { sha256: sum.digest('hex') };
  }
  async importVideo(lib, item, folder, onPercent) {
    let sha256;
    const local = await lib.importStreamed(item.name, folder, async file => {
      ({ sha256 } = await this.save(item, file, onPercent));
      return sha256;
    });
    return { local, sha256 };
  }
  // To watch a video it is copied off the device first (many videos keep their index at the end).
  // Resolves to a file: URL; the last few are kept for going back and forth.
  video(id) {
    const item = this.photos.get(id);
    if (!item || !isVideo(item.name)) return Promise.reject(Error('视频已变动，请刷新'));
    if (this.watched.has(id)) return this.watched.get(id).url;
    const file = path.join(this.clips, `${++this.clip}${path.extname(item.name).toLowerCase()}`);
    const clip = { file };
    const url = clip.url = (async () => {
      await fs.promises.mkdir(this.clips, { recursive: true });
      if (clip.cancelled) throw Error('已取消');
      await this.save(item, file, percent => this.send('phone:video', { id, percent }), clip);
      clip.ready = true;
      return pathToFileURL(file).href;
    })();
    this.watched.set(id, clip);
    url.catch(() => this.dropClip(id, clip));
    for (const old of this.watched.keys()) {
      if (this.watched.size <= 3) break;
      if (old !== id) this.dropClip(old);
    }
    return url;
  }
  dropClip(id, clip = this.watched.get(id)) {
    if (!clip) return;
    if (this.watched.get(id) === clip) this.watched.delete(id);
    fs.rm(clip.file, { force: true, maxRetries: 5, retryDelay: 400 }, () => {}); // may still be open in the player
  }
  // The viewer moved on before the video arrived.
  cancelVideo(id) {
    const clip = this.watched.get(id);
    if (!clip) return;
    if (clip.ready) return; // already here: keep it for going back
    clip.cancelled = true;
    this.watched.delete(id); // watching it again starts afresh
    this.cancelSave(clip.file);
  }
  cancelSave(file) { // the cable helper is writing this file itself: ask it to stop
    for (const [req, p] of this.pending) if (p.op === 'save' && p.path === file) this.tell({ op: 'cancel', req });
  }
  // The verified original, written to `file`. Setting job.cancelled stops a video between pieces.
  async fetchTo(item, file, onPercent, job) {
    if (isVideo(item.name)) return this.save(item, file, onPercent, job);
    const { bytes, sha256 } = await this.request('original', { id: item.id });
    if (!bytes || bytes.length !== item.size || hash(bytes) !== sha256) throw Error('原图传输校验失败');
    await fs.promises.writeFile(file, bytes);
  }
  // The verified original for a drag out of the window: { body, size }.
  async openFile(id) {
    const item = this.photos.get(id);
    if (!item) throw Error('照片已变动，请刷新');
    const say = text => { if (!this.busy) this.send('phone:progress', text); };
    try {
      say('正在读取 ' + item.name);
      if (!isVideo(item.name)) {
        const { bytes, sha256 } = await this.request('original', { id });
        if (!bytes || bytes.length !== item.size || hash(bytes) !== sha256) throw Error('原图传输校验失败');
        return { body: bytes, size: bytes.length };
      }
      const file = path.join(this.clips, `${++this.clip}.drag`);
      const drop = () => fs.rm(file, { force: true, maxRetries: 5, retryDelay: 400 }, () => {});
      try {
        await fs.promises.mkdir(this.clips, { recursive: true });
        await this.save(item, file, percent => say('正在读取 ' + item.name + ' · ' + percent + '%'));
        return { body: Readable.toWeb(fs.createReadStream(file).on('close', drop)), size: item.size };
      } catch (e) { drop(); throw e; }
    } finally { say(''); }
  }
  cleanUp() { try { fs.rmSync(this.clips, { recursive: true, force: true }); } catch {} } // a file may still be in use: next start gets it
  // Into the library's `folder`, or into `dir`, any folder on this computer.
  async transfer({ ids, folder, dir, mode }) {
    if (this.busy || !this.peer) throw Error('手机离线或有任务正在进行');
    if (!['copy','move','trash'].includes(mode) || !Array.isArray(ids) || !ids.length ||
        ids.length > 1000 || new Set(ids).size !== ids.length) throw Error('请每次选择 1 至 1000 张照片');
    if (mode !== 'copy' && !this.canTrash) throw Error('此设备不支持移入回收站');
    const peer = this.peer, lib = dir && mode !== 'trash' ? new FolderStore(dir) : this.library, root = lib.current();
    const check = () => {
      if (peer !== this.peer || !root || root !== lib.current()) throw Error('设备或素材库已切换');
      if (folder && !lib.hasFolder(folder)) throw Error('目标文件夹不存在');
    };
    this.busy = true;
    let copied = 0;
    try {
      const records = [];
      for (const id of ids) {
        check();
        const item = this.photos.get(id);
        if (!item) throw Error('照片已变动，请刷新');
        const record = { id };
        if (mode !== 'trash' && isVideo(item.name)) {
          const at = '正在保存 ' + (copied + 1) + ' / ' + ids.length;
          this.send('phone:progress', at);
          Object.assign(record, await this.importVideo(lib, item, folder, percent => this.send('phone:progress', at + ' · 视频 ' + percent + '%')));
          copied++;
        } else if (mode !== 'trash') {
          if (!formats.test(item.name) || item.size < 1 || item.size > MAX_IMAGE) throw Error('仅支持 128 MiB 以内的常用图片格式');
          this.send('phone:progress', '正在保存 ' + (copied + 1) + ' / ' + ids.length);
          const { bytes, sha256 } = await this.request('original', { id });
          check();
          if (!bytes || bytes.length !== item.size || hash(bytes) !== sha256) throw Error('原图传输校验失败');
          let live = null;
          if (item.live) {
            const video = await this.request('original', { id, part: 'live' });
            check();
            if (!video.bytes || video.bytes.length !== item.live || hash(video.bytes) !== video.sha256) throw Error('实况视频传输校验失败');
            live = video.bytes;
          }
          record.local = await lib.importVerified(bytes, item.name, folder, sha256, live);
          copied++;
          record.sha256 = sha256;
        }
        if (record.local) await lib.stamp?.(record.local, item.time, item.saved);
        records.push(record);
      }
      if (mode !== 'copy') {
        for (const r of records) {
          check();
          if (mode === 'move') await lib.verifySaved(r.local, r.sha256);
          delete r.local;
        }
        check();
        this.send('phone:progress', this.trashing || '请在手机上确认移入回收站');
        const result = await this.request('trash', { items: records });
        if (result.trashed !== true) throw Error('手机未确认删除');
        this.refresh();
      }
      return copied;
    } catch (e) {
      throw Error((copied ? '已保存 ' + copied + ' 项。' : '') + e.message);
    } finally {
      this.busy = false;
      this.send('phone:progress', '');
    }
  }
}

// Copying to the clipboard and dragging into other apps; the same for a phone and for the cable (usb.js).
function outgoing({ app, ipcMain, phone, kind }) {
  const { nativeImage } = require('electron');
  const { copyFiles } = require('./clipboard');
  const { Outbox } = require('./outbox');
  const box = new Outbox(phone, path.join(app.getPath('userData'), kind + '-out'));
  const blank = path.join(__dirname, '../../build/icon.png');
  let icon = null;
  // The window asks for this once the files are here and the mouse button is still down.
  ipcMain.on(kind + ':drag', (e, ids) => {
    const files = box.files(ids);
    if (files) e.sender.startDrag({ files, file: files[0], icon: icon || nativeImage.createFromPath(blank).resize({ width: 96 }) });
  });
  app.on('before-quit', () => box.cleanUp());
  return {
    take: async (ids, job) => {
      const files = await box.take(ids, job);
      if (!files) return false;
      // The thumbnail under the cursor; not worth waiting for.
      const thumb = await Promise.race([phone.preview(ids[0], false).catch(() => null), new Promise(r => setTimeout(r, 300, null))]);
      const image = thumb && nativeImage.createFromBuffer(Buffer.from(thumb));
      icon = image && !image.isEmpty() ? image.resize({ width: 96 }) : null;
      return true;
    },
    untake: job => box.cancel(job),
    copy: ids => box.copy(ids, copyFiles),
  };
}

function register({ app, ipcMain, safeStorage, library, send }) {
  const file = path.join(app.getPath('userData'), 'phone.bin');
  let revision = 0;
  const phone = new Phone(library, send, {
    async save(data) {
      const current = ++revision;
      try {
        fs.rmSync(file, { force: true });
        if (!data) return;
        const sealed = await safeStorage.encryptStringAsync(JSON.stringify(data));
        if (revision === current) fs.writeFileSync(file, sealed);
      } catch {
        send('phone:error', '无法更新本机配对记录，请检查设置目录权限');
      }
    }
  }, path.join(app.getPath('userData'), 'phone-videos'));
  phone.cleanUp();
  require('./device-files').serve('phone', phone);
  const out = outgoing({ app, ipcMain, phone, kind: 'phone' });
  phone.heic = require('./heic');
  const ready = (async () => {
    if (!fs.existsSync(file)) return;
    const saved = JSON.parse((await safeStorage.decryptStringAsync(fs.readFileSync(file))).result);
    if (interfaces().some(i => i.host === saved.host)) await phone.start(saved.host, saved);
  })().catch(e => console.warn('手机需要重新配对', e.message));
  const handlers = {
    state: () => ({ ...phone.status(), interfaces: interfaces(), items: [...phone.photos.values()] }),
    pair: host => {
      if (!interfaces().some(i => i.host === host)) throw Error('请选择可用的局域网地址');
      return phone.pair(host);
    },
    cancel: () => { phone.cancelled = true; phone.token = null; if (!phone.key) phone.stop(); },
    stop: () => phone.stop(),
    refresh: () => phone.refresh(),
    preview: (id, large) => phone.preview(id, large),
    original: id => phone.original(id),
    video: id => phone.video(id),
    cancelVideo: id => phone.cancelVideo(id),
    transfer: opts => phone.transfer(opts),
    ...out,
  };
  for (const [action, fn] of Object.entries(handlers)) {
    ipcMain.handle('phone:' + action, async (_, ...args) => { await ready; return fn(...args); });
  }
  app.on('before-quit', () => { phone.stop(false); phone.cleanUp(); });
}
module.exports = { Phone, isVideo, outgoing, register };
