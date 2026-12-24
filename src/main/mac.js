// 只在 Mac 上用的部分：系统菜单、剪贴板里的文件。
const { app, Menu } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');

// Mac 的 ⌘C / ⌘V / ⌘Q 等都由系统菜单提供，没有菜单的话输入框里连复制粘贴都不能用。
// 界面自己处理了的按键（preventDefault）不会再触发菜单。
function menu() {
  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 Magpie' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 Magpie' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 Magpie' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      role: 'window',
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'togglefullscreen', label: '全屏' },
        { type: 'separator' },
        { role: 'close', label: '关闭' },
      ],
    },
  ]);
}

// Electron 的 clipboard 只能放一个文件，多个文件要直接写系统剪贴板
const jxa = (script, args = []) => new Promise((resolve, reject) => {
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], { timeout: 8000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)));
});

function readClipboardFiles() {
  return jxa(`function run() {
    ObjC.import('AppKit');
    const list = ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.propertyListForType('NSFilenamesPboardType'));
    return JSON.stringify(list || []);
  }`).then((out) => JSON.parse(out).filter((p) => fs.existsSync(p))).catch(() => []);
}

async function copyFiles(paths) {
  const ok = await jxa(`function run(argv) {
    ObjC.import('AppKit');
    const board = $.NSPasteboard.generalPasteboard;
    // 不用 writeObjects：osascript 退出得快，多个文件常常只写进去第一个。整张列表一次写入，系统会自己补上 file-url
    board.declareTypesOwner($(['NSFilenamesPboardType']), $());
    return board.setPropertyListForType($(argv), 'NSFilenamesPboardType');
  }`, paths);
  if (String(ok).trim() !== 'true') throw new Error('复制文件失败');
}

module.exports = { menu, readClipboardFiles, copyFiles };
