// 用自己的 API Key 直接连 Claude API，不需要装 Claude Code，按用量计费。
// Key 用系统的加密存储（Windows DPAPI / Mac 钥匙串）加密后放在 userData/ai-key.bin，不交给界面，也不写进设置文件。
const { net, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk').default;

let file = null;
let key; // undefined = 还没读
let revision = 0; // 换 Key 后，旧会话要重开

function init(userDir) {
  file = path.join(userDir, 'ai-key.bin');
}

async function loadKey() {
  if (key !== undefined) return key;
  try {
    key = (await safeStorage.decryptStringAsync(fs.readFileSync(file))).result || null;
  } catch {
    key = null; // 没存过，或者换了电脑 / 用户解不开
  }
  return key;
}

const client = (apiKey) => new Anthropic({
  apiKey,
  authToken: null,
  baseURL: process.env.MAGPIE_API_URL || 'https://api.anthropic.com', // 测试时指向本地的假服务
  fetch: (url, init) => net.fetch(url, init), // 走系统代理；Node 自带的 fetch 不认系统代理
});

// 存之前先用不花钱的模型列表接口验证一下
async function setKey(value) {
  const next = String(value || '').trim();
  if (!next) {
    fs.rmSync(file, { force: true });
    key = null;
    revision++;
    return;
  }
  if (!/^[\x21-\x7e]+$/.test(next)) throw new Error('API Key 里有空格或中文，请重新复制');
  try {
    await client(next).models.list({ limit: 1 });
  } catch (e) {
    throw new Error(friendly(e));
  }
  const sealed = await safeStorage.encryptStringAsync(next);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, sealed, { mode: 0o600 });
  key = next;
  revision++;
}

function friendly(e) {
  const detail = String(e?.error?.error?.message || e?.message || e).slice(0, 300);
  if (e instanceof Anthropic.AuthenticationError || e?.type === 'authentication_error') return 'API Key 无效或已被停用，请在设置里重新填写。';
  if (e instanceof Anthropic.APIConnectionError) return '连不上 Claude API（api.anthropic.com），请检查网络或代理后再试。';
  if (e?.type === 'billing_error') return `API 账户的余额或付款有问题，请到 Claude 控制台查看。\n${detail}`;
  if (e instanceof Anthropic.PermissionDeniedError || e?.type === 'permission_error') return `这个 API Key 没有权限，或者当前地区不能使用。\n${detail}`;
  if (e instanceof Anthropic.RateLimitError || e?.type === 'rate_limit_error') return `请求太频繁或达到了用量上限，稍后再试。\n${detail}`;
  if (e?.type === 'overloaded_error') return 'Claude 现在太忙了，稍后再试。';
  return `Claude API 出错：${detail}`;
}

// 发一轮：messages 是完整的对话（只往后追加，思考内容原样带回）。返回 { stream, done }
async function send({ model, system, messages, onEvent }) {
  const apiKey = await loadKey();
  if (!apiKey) throw new Error('还没有填写 API Key，请到设置里填写。');
  // 个别正常内容会被安全分类器误拦，让服务端自动换一个模型重答；Haiku 不支持
  const fallback = /haiku/.test(model) ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
  const stream = client(apiKey).beta.messages.stream({
    model,
    max_tokens: 64000,
    system,
    messages,
    output_config: { effort: 'medium' },
    cache_control: { type: 'ephemeral' }, // 追问时图片和前文走缓存，便宜很多
    ...fallback,
  });
  const done = (async () => {
    for await (const ev of stream) onEvent(ev);
    return stream.finalMessage();
  })();
  return { stream, done };
}

module.exports = { init, loadKey, setKey, send, friendly, revision: () => revision, tail: () => (key ? key.slice(-4) : '') };
