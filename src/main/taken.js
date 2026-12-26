// 读照片、视频文件里自带的拍摄时间。只读文件开头（个别格式要读结尾或全文），不改文件。
//
// 结果是一段文字，不是毫秒数：相机写的是“当地时间几点”，不带时区。存成毫秒的话，
// 换个时区打开（人在国内和国外之间跑），半夜拍的照片会跳到前一天或后一天。
//   '2024-05-01T09:12:33'      当地时间（EXIF；苹果视频里带时区的，也只取当地的钟点）
//   '2024-05-01T07:12:33Z'     UTC（一般视频只记这个）
//   ''                         文件里没有
const fsp = require('fs').promises;

const HEAD = 128 * 1024;
const WHOLE_MAX = 64 * 1024 * 1024;
const MOOV_MAX = 16 * 1024 * 1024;
const VIDEO = new Set(['mp4', 'mov', 'm4v', '3gp']);
const TIFF = new Set(['tif', 'tiff', 'dng', 'cr2', 'nef', 'arw']);
const PHOTO = new Set(['jpg', 'jpeg', 'jfif', 'heic', 'heif', 'png', 'webp', 'avif', ...TIFF]);

const canRead = (ext) => VIDEO.has(ext) || PHOTO.has(ext);

// '2024:05:01 09:12:33' / '2024-05-01T09:12:33+02:00' → '2024-05-01T09:12:33'；全 0、不存在的日期不算
function wall(text) {
  const m = /^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(text || '').trim());
  if (!m || +m[1] < 1990 || +m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59) return '';
  const day = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  if (day.getUTCMonth() !== m[2] - 1 || day.getUTCDate() !== +m[3] || day > Date.now() + 86400000) return '';
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}`;
}

// EXIF：DateTimeOriginal（拍摄），没有就用 DateTimeDigitized。DateTime（0x132）是最后修改时间，修图软件会改，不用
function fromTiff(b) {
  const order = b.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return '';
  const le = order === 'II';
  const u16 = (o) => (o + 2 <= b.length ? (le ? b.readUInt16LE(o) : b.readUInt16BE(o)) : 0);
  const u32 = (o) => (o + 4 <= b.length ? (le ? b.readUInt32LE(o) : b.readUInt32BE(o)) : 0);
  const find = (dir, tag) => {
    const n = Math.min(u16(dir), 512);
    for (let i = 0, o = dir + 2; i < n; i++, o += 12) if (u16(o) === tag) return o;
    return 0;
  };
  if (u16(2) !== 42) return '';
  const link = find(u32(4), 0x8769);
  if (!link) return '';
  const dir = u32(link + 8);
  for (const tag of [0x9003, 0x9004]) {
    const o = find(dir, tag);
    const at = o && u32(o + 8);
    const t = at && wall(b.toString('latin1', at, at + 19));
    if (t) return t;
  }
  return '';
}

function fromExif(b) {
  for (let i = b.indexOf('Exif\0\0', 0, 'latin1'); i >= 0; i = b.indexOf('Exif\0\0', i + 6, 'latin1')) {
    const t = fromTiff(b.subarray(i + 6));
    if (t) return t;
  }
  return '';
}

// PNG 的 eXIf、WebP 的 EXIF 块里直接是 TIFF，前面没有 Exif\0\0
function fromChunk(b, name, skip) {
  for (let i = b.indexOf(name, 0, 'latin1'); i >= 0; i = b.indexOf(name, i + 4, 'latin1')) {
    const t = fromTiff(b.subarray(i + skip));
    if (t) return t;
  }
  return '';
}

function fromXmp(b) {
  const m = /(?:exif:DateTimeOriginal|photoshop:DateCreated)(?:>|=")([\d:T .+-]{16,35})/.exec(b.toString('latin1'));
  return m ? wall(m[1]) : '';
}

async function read(fh, at, length) {
  const b = Buffer.alloc(length);
  const { bytesRead } = await fh.read(b, 0, length, at);
  return b.subarray(0, bytesRead);
}

async function fromVideo(fh, size) {
  for (let at = 0; at + 8 <= size;) {
    const head = await read(fh, at, 16);
    if (head.length < 8) return '';
    let length = head.readUInt32BE(0);
    if (length === 1 && head.length === 16) length = Number(head.readBigUInt64BE(8));
    else if (length === 0) length = size - at;
    if (length < 8) return '';
    if (head.toString('latin1', 4, 8) === 'moov') {
      const b = await read(fh, at, Math.min(length, MOOV_MAX));
      // 苹果设备：com.apple.quicktime.creationdate，拍摄当地的时间；剪辑、导出后也不变
      if (b.includes('com.apple.quicktime.creationdate')) {
        const m = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:?\d\d/.exec(b.toString('latin1'));
        if (m && wall(m[0])) return wall(m[0]);
      }
      const i = b.indexOf('mvhd', 0, 'latin1');
      if (i < 0 || i + 16 > b.length) return '';
      const since1904 = b[i + 4] === 1 ? Number(b.readBigUInt64BE(i + 8)) : b.readUInt32BE(i + 8);
      const ms = (since1904 - 2082844800) * 1000;
      return ms > 631152000000 && ms < Date.now() + 86400000 ? new Date(ms).toISOString().replace(/\.\d+/, '') : '';
    }
    at += length;
  }
  return '';
}

// → 时间文字；'' 文件里没有；null 文件只在网盘上、还没下载到本机（读它会触发下载，所以不读）
async function readTaken(file, ext) {
  if (!canRead(ext)) return '';
  const st = await fsp.stat(file);
  if (st.size > 4096 && st.blocks === 0) return null;
  const fh = await fsp.open(file, 'r');
  try {
    if (VIDEO.has(ext)) return await fromVideo(fh, st.size);
    const head = await read(fh, 0, Math.min(HEAD, st.size));
    if (TIFF.has(ext)) return fromTiff(head) || fromXmp(head);
    // 扩展名不一定准（微信、浏览器存下来的 .jpg 可能是 PNG），看文件头
    if (head.toString('latin1', 1, 4) === 'PNG') return fromChunk(head, 'eXIf', 4) || fromXmp(head);
    let t = fromExif(head);
    if (t) return t;
    if (head.toString('latin1', 8, 12) === 'WEBP') {
      const tail = st.size > HEAD ? await read(fh, st.size - HEAD, HEAD) : head; // WebP 的 EXIF 在最后
      return fromChunk(tail, 'EXIF', 8) || fromExif(tail) || fromXmp(tail);
    }
    if (head.toString('latin1', 4, 8) === 'ftyp' && st.size > HEAD && st.size <= WHOLE_MAX) {
      t = fromExif(await read(fh, 0, st.size)); // HEIC / AVIF 的 EXIF 可以放在文件任何位置
      if (t) return t;
    }
    return fromXmp(head);
  } finally {
    await fh.close();
  }
}

module.exports = { readTaken, canRead, wall };
