// 其他应用（聊天软件、Word、PS…）粘贴或接收拖放时，只认电脑上真实存在的文件。
// 所以手机上的照片和视频要先读成临时文件，核对好，再交给剪贴板或系统拖放。读过的留着，下次马上能用。
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { safeName } = require('./folder-store');

const LIMIT = 2 * 1024 ** 3; // 临时文件最多占这么多，超过就从最早的删起
const DAY = 24 * 3600 * 1000;

class Outbox {
  constructor(phone, root) {
    this.phone = phone;
    this.root = root;
    this.dir = path.join(root, String(Date.now()));
    this.ready = new Map(); // 照片 → { file, size }，最近用过的在后面
    this.kept = new Set(); // 正在剪贴板里的文件：随时可能被粘贴，不能删
    this.queue = Promise.resolve();
    this.jobs = new Map();
    this.seq = 0;
    // 上次退出时留在剪贴板里的，过一天再清
    try {
      for (const name of fs.readdirSync(root)) if (!(Date.now() - Number(name) < DAY)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    } catch {}
  }
  key(id) {
    const item = this.phone.photos.get(id);
    if (!item) throw Error('照片已变动，请刷新');
    return [this.phone.name, id, item.name, item.size, item.time, item.saved].join('\n');
  }
  // 都已经在电脑上时返回路径，否则返回 null
  files(ids) {
    try {
      const list = ids.map(id => this.ready.get(this.key(id))?.file);
      return list.length && list.every(f => f && fs.existsSync(f)) ? list : null;
    } catch { return null; }
  }
  // 把这些照片读到电脑上，返回路径。同一时间只读一批；cancel(job) 之后返回 null
  take(ids, job) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000) return Promise.reject(Error('请每次选择 1 至 1000 项'));
    const token = { cancelled: false };
    if (job) this.jobs.set(job, token);
    const run = this.queue.then(() => this.read(ids, token)).finally(() => job && this.jobs.delete(job));
    this.queue = run.catch(() => {});
    return run;
  }
  cancel(job) {
    const token = this.jobs.get(job);
    if (!token) return;
    token.cancelled = true;
    if (token.file) this.phone.cancelSave(token.file);
  }
  async read(ids, token) {
    const { phone } = this, files = [];
    const say = text => { if (!phone.busy) phone.send('phone:progress', text); };
    try {
      for (const id of ids) {
        if (token.cancelled) return null;
        const key = this.key(id), item = phone.photos.get(id), had = this.ready.get(key);
        this.ready.delete(key);
        if (had && fs.existsSync(had.file)) {
          this.ready.set(key, had);
          files.push(had.file);
          continue;
        }
        const at = '正在读取' + (ids.length > 1 ? ' ' + (files.length + 1) + ' / ' + ids.length : '') + ' · ' + item.name;
        say(at);
        // 每个文件单独一个文件夹，才能都用原来的名字
        const dir = path.join(this.dir, String(++this.seq)), file = path.join(dir, safeName(item.name));
        await fsp.mkdir(dir, { recursive: true });
        try {
          token.file = file;
          await phone.fetchTo(item, file, percent => say(at + ' · ' + percent + '%'), token);
          const { size } = await fsp.stat(file);
          if (size !== item.size) throw Error('文件不完整，请重试');
        } catch (e) {
          await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
          if (token.cancelled) return null;
          throw e;
        } finally { token.file = null; }
        const ms = item.time || item.saved;
        if (ms > 0) await fsp.utimes(file, new Date(ms), new Date(ms)).catch(() => {});
        this.ready.set(key, { file, size: item.size });
        files.push(file);
      }
      this.trim(new Set(files));
      return token.cancelled ? null : files;
    } finally { say(''); }
  }
  trim(using) {
    let total = 0;
    for (const { size } of this.ready.values()) total += size;
    for (const [key, { file, size }] of this.ready) {
      if (total <= LIMIT) break;
      if (using.has(file) || this.kept.has(file)) continue;
      this.ready.delete(key);
      total -= size;
      fs.rm(path.dirname(file), { recursive: true, force: true }, () => {});
    }
  }
  // 读好后放进剪贴板。又复制了别的，前一次还没读完就不用读了；返回是否真的放进去了
  async copy(ids, write) {
    this.cancel('copy:' + this.copies);
    const job = 'copy:' + (this.copies = (this.copies || 0) + 1);
    const files = await this.take(ids, job);
    if (!files || job !== 'copy:' + this.copies) return false;
    await write(files);
    this.kept = new Set(files);
    return true;
  }
  // 退出时只留下剪贴板里的，关掉 Magpie 之后也还能粘贴
  cleanUp() {
    for (const { file } of this.ready.values()) if (!this.kept.has(file)) try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch {}
    try { fs.rmdirSync(this.dir); } catch {} // 里面还有文件时不会删
  }
}

module.exports = { Outbox };
