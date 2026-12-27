const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);
const on = (ch) => (fn) => {
  const h = (_e, data) => fn(data);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('mag', {
  phone: {
    state: () => invoke('phone:state'),
    pair: host => invoke('phone:pair', host),
    cancel: () => invoke('phone:cancel'),
    stop: () => invoke('phone:stop'),
    refresh: () => invoke('phone:refresh'),
    preview: (id, large) => invoke('phone:preview', id, large),
    original: id => invoke('phone:original', id),
    video: id => invoke('phone:video', id), // → file: URL
    cancelVideo: id => invoke('phone:cancelVideo', id),
    onVideo: on('phone:video'), // { id, percent } while it is being read
    transfer: opts => invoke('phone:transfer', opts),
    copy: ids => invoke('phone:copy', ids), // → false when a newer copy replaced it
    take: (ids, job) => invoke('phone:take', ids, job), // read to this computer, ready for drag; → false when cancelled
    untake: job => invoke('phone:untake', job),
    drag: ids => ipcRenderer.send('phone:drag', ids),
    onStatus: on('phone:status'),
    onIndex: on('phone:index'),
    onProgress: on('phone:progress'),
    onError: on('phone:error'),
  },
  // iPhone / iPad by cable: same shape as phone, without pairing.
  usb: {
    state: () => invoke('usb:state'),
    refresh: () => invoke('usb:refresh'),
    preview: (id, large) => invoke('usb:preview', id, large),
    original: id => invoke('usb:original', id),
    video: id => invoke('usb:video', id), // → file: URL
    cancelVideo: id => invoke('usb:cancelVideo', id),
    onVideo: on('usb:video'), // { id, percent } while it is being read
    transfer: opts => invoke('usb:transfer', opts),
    copy: ids => invoke('usb:copy', ids), // → false when a newer copy replaced it
    take: (ids, job) => invoke('usb:take', ids, job), // read to this computer, ready for drag; → false when cancelled
    untake: job => invoke('usb:untake', job),
    drag: ids => ipcRenderer.send('usb:drag', ids),
    onStatus: on('usb:status'),
    onIndex: on('usb:index'),
    onProgress: on('usb:progress'),
    onError: on('usb:error'),
  },
  app: {
    info: () => invoke('app:info'),
    openExternal: (url) => invoke('app:openExternal', url),
    setOverlay: (dark) => ipcRenderer.send('app:overlay', dark),
    pathForFile: (file) => webUtils.getPathForFile(file),
    copyPng: (bytes) => invoke('app:copyPng', bytes),
    onNav: on('app:nav'),
  },
  // 选一个文件夹，返回路径；取消返回 null
  pickFolder: (title, from) => invoke('app:pickFolder', title, from),
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch),
  },
  lib: {
    startup: () => invoke('lib:startup'),
    recent: () => invoke('lib:recent'),
    open: (dir) => invoke('lib:open', dir),
    create: (opts) => invoke('lib:create', opts),
    reveal: () => invoke('lib:reveal'),
    snapshot: () => invoke('lib:snapshot'),
    onItems: on('lib:items'),
    onMeta: on('lib:meta'),
    onTaken: on('lib:taken'),
    onLoading: on('lib:loading'),
  },
  import: {
    paths: (paths, opts) => invoke('import:paths', paths, opts),
    dialog: (opts) => invoke('import:dialog', opts),
    url: (url, opts) => invoke('import:url', url, opts),
    clipboard: (folderId) => invoke('import:clipboard', folderId),
    buffer: (buf, name, opts) => invoke('import:buffer', buf, name, opts),
    onProgress: on('import:progress'),
  },
  items: {
    update: (ids, patch) => invoke('items:update', ids, patch),
    derived: (id, d) => invoke('items:derived', id, d),
    trash: (ids) => invoke('items:trash', ids),
    restore: (ids) => invoke('items:restore', ids),
    destroy: (ids) => invoke('items:destroy', ids),
    open: (id) => invoke('items:open', id),
    reveal: (id) => invoke('items:reveal', id),
    exportTo: (ids) => invoke('items:export', ids),
    copyFiles: (ids) => invoke('items:copyFiles', ids),
    copyImage: (id) => invoke('items:copyImage', id),
    decode: (id, max) => invoke('items:decode', id, max),
    mergeLive: (imageId, videoId) => invoke('items:mergeLive', imageId, videoId),
    splitLive: (id) => invoke('items:splitLive', id),
    startDrag: (ids) => ipcRenderer.send('items:startDrag', ids),
  },
  folders: {
    create: (name, parentId) => invoke('folders:create', name, parentId),
    update: (id, patch) => invoke('folders:update', id, patch),
    remove: (id) => invoke('folders:delete', id),
    move: (id, targetId, position) => invoke('folders:move', id, targetId, position),
  },
  tags: {
    rename: (from, to) => invoke('tags:rename', from, to),
    remove: (tag) => invoke('tags:delete', tag),
    star: (tag, on) => invoke('tags:star', tag, on),
  },
  ai: {
    status: () => invoke('ai:status'),
    setKey: (key) => invoke('ai:setKey', key),
    history: (root, id) => invoke('ai:history', root, id),
    record: (root, id) => invoke('ai:record', root, id),
    list: (root) => invoke('ai:list', root),
    clear: (root, id) => invoke('ai:clear', root, id),
    needsImage: (root, id) => invoke('ai:needsImage', root, id),
    ask: (req) => invoke('ai:ask', req),
    stop: (root, id) => invoke('ai:stop', root, id),
    busy: (root, id) => invoke('ai:busy', root, id),
    onEvent: on('ai:event'),
  },
  update: {
    status: () => invoke('update:status'),
    check: () => invoke('update:check'),
    install: () => invoke('update:install'),
    onStatus: on('update:status'),
  },
});
