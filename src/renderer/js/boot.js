// 先按设置定好深浅色，避免启动时白屏闪一下
try {
  var t = localStorage.getItem('magpie-theme') || 'system';
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (dark) document.documentElement.dataset.theme = 'dark';
} catch (e) {}
