// 把手机上的照片和视频存到电脑上任意一个文件夹。用法和素材库（library.js）里 Phone.transfer 用到的那几个
// 函数一样，所以复制、移动时的校验流程两边共用。这里的“编号”就是文件的完整路径。
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createHash } = require('node:crypto');

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}

// 手机传来的名字不能带路径，也不能有 Windows 不认的字符
function safeName(name) {
  const clean = path.basename(String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).replace(/[. ]+$/, '');
  return !clean || /^\.+$/.test(clean) ? '未命名' : clean;
}

class FolderStore {
  constructor(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw Error('找不到这个文件夹');
    this.dir = dir;
  }
  current() { return this.dir; }
  hasFolder() { return true; }
  // 已经有同名文件时加 (2)、(3)…，绝不覆盖；实况照片的两个文件用同一个名字
  async free(name, exts = []) {
    const { name: base, ext } = path.parse(safeName(name));
    const taken = file => fsp.access(path.join(this.dir, file)).then(() => true, () => false);
    for (let k = 1; ; k++) {
      const stem = k > 1 ? `${base} (${k})` : base;
      const files = [ext, ...exts].map(e => stem + e);
      if (!(await Promise.all(files.map(taken))).some(Boolean)) return files.map(f => path.join(this.dir, f));
    }
  }
  // 先写成 .part，内容核对过再改成正式的名字，中途失败不留半个文件
  async put(file, write, expected) {
    const part = file + '.part';
    try {
      const sha = (await write(part)) || expected;
      if ((await hashFile(part)) !== sha) throw Error('电脑上的文件校验失败');
      await fsp.link(part, file).catch(async e => { // link 遇到同名文件会报错，不会覆盖
        if (e.code === 'EEXIST' || fs.existsSync(file)) throw Error('同名文件已存在，请重试');
        await fsp.rename(part, file); // U 盘等不支持硬链接
      });
    } finally { await fsp.rm(part, { force: true }).catch(() => {}); }
    return file;
  }
  async importVerified(bytes, name, _folder, expected, live) {
    const [file, motion] = await this.free(name, live ? ['.MOV'] : []);
    await this.put(file, async part => { await fsp.writeFile(part, bytes); }, expected);
    if (live) await this.put(motion, async part => { await fsp.writeFile(part, live); }, createHash('sha256').update(live).digest('hex'));
    return file;
  }
  async importStreamed(name, _folder, write) {
    const [file] = await this.free(name);
    return this.put(file, write);
  }
  async verifySaved(file, expected) {
    if ((await hashFile(file).catch(() => '')) !== expected) throw Error('电脑上的文件校验失败');
  }
  // 文件时间用拍摄时间，按日期排序才对
  async stamp(file, time, saved) {
    const ms = time || saved;
    if (ms > 0) await fsp.utimes(file, new Date(ms), new Date(ms)).catch(() => {});
  }
}

module.exports = { FolderStore, safeName };
