// 把手机上的一张照片 / 一段视频直接拖到资源管理器（访达）里。
// 界面在拖动时给出一个 magpie-device:// 地址（Chromium 的 DownloadURL），松手后系统才来要内容：
// 这时从手机读出原件，核对好再交出去。
const { protocol } = require('electron');
const SCHEME = 'magpie-device';

// 必须在 app ready 之前调用
function declare() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, stream: true } }]);
}

const devices = new Map(); // phone / usb → Phone
function serve(kind, phone) {
  if (!devices.size) {
    protocol.handle(SCHEME, async request => {
      const url = new URL(request.url);
      const device = devices.get(url.hostname);
      try {
        if (!device) throw Error('设备已断开');
        const { body, size } = await device.openFile(decodeURIComponent(url.pathname.slice(1)));
        return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) } });
      } catch (e) {
        device?.send('phone:error', '没有拖出来：' + e.message);
        return new Response(null, { status: 500 });
      }
    });
  }
  devices.set(kind, phone);
}

module.exports = { declare, serve };
