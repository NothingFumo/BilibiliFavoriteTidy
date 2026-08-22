import { loadConfig, saveConfig, ensureLlmOriginAllowed } from '../shared/config.js';

async function init() {
  const cfg = await loadConfig();
  $('llmBaseUrl').value = cfg.llmBaseUrl;
  $('llmApiKey').value = cfg.llmApiKey;
  $('llmModel').value = cfg.llmModel;
  $('confidenceThreshold').value = cfg.confidenceThreshold;
  $('batchSize').value = cfg.batchSize;
  $('miscFolderEnabled').checked = cfg.miscFolderEnabled;
  $('miscFolderName').value = cfg.miscFolderName;
}

$('save').addEventListener('click', async () => {
  await saveConfig({
    llmBaseUrl: $('llmBaseUrl').value.trim().replace(/\/+$/, ''),
    llmApiKey: $('llmApiKey').value.trim(),
    llmModel: $('llmModel').value.trim(),
    confidenceThreshold: Number($('confidenceThreshold').value) || 0.6,
    batchSize: Number($('batchSize').value) || 40,
    miscFolderEnabled: $('miscFolderEnabled').checked,
    miscFolderName: $('miscFolderName').value.trim() || '杂项',
  });
  $('status').textContent = '已保存';
  setTimeout(() => { $('status').textContent = ''; }, 2000);
});

$('test').addEventListener('click', async () => {
  // 用户必须显式填写三项；不再有任何预置厂商端点，杜绝误授权 deepseek 等。
  const llmBaseUrl = $('llmBaseUrl').value.trim().replace(/\/+$/, '');
  const llmApiKey = $('llmApiKey').value.trim();
  const llmModel = $('llmModel').value.trim();
  if (!llmBaseUrl || !llmApiKey || !llmModel) {
    $('testStatus').textContent = '失败：Base URL / API Key / 模型名 均为必填';
    return;
  }
  await saveConfig({ llmBaseUrl, llmApiKey, llmModel });
  try {
    await ensureLlmOriginAllowed(llmBaseUrl);
  } catch (err) {
    $('testStatus').textContent = `失败：${err.message}`;
    return;
  }
  $('testStatus').textContent = '测试中…';
  const resp = await chrome.runtime.sendMessage({ type: 'testLlm' });
  $('testStatus').textContent = resp.ok ? `连接成功（模型 ${resp.model}）` : `失败：${resp.error}`;
});

// 已授权端点清单 + 一键全部撤销（清理历史误授权，如 api.deepseek.com）。
async function renderGrants() {
  const all = await chrome.permissions.getAll();
  const origins = (all.origins ?? []).filter((o) => !o.startsWith('https://api.bilibili.com') && !o.startsWith('https://www.bilibili.com') && !o.startsWith('https://space.bilibili.com'));
  const box = $('grants');
  box.textContent = '';
  $('grantCount').textContent = String(origins.length);
  if (!origins.length) box.textContent = '（无）';
  for (const o of origins) {
    const row = document.createElement('div');
    row.textContent = o;
    box.append(row);
  }
  return origins;
}

$('revokeAll').addEventListener('click', async () => {
  const origins = await renderGrants();
  if (!origins.length) { $('revokeStatus').textContent = '没有可撤销的授权'; return; }
  const ok = await chrome.permissions.remove({ origins });
  $('revokeStatus').textContent = ok ? `已撤销 ${origins.length} 个` : '撤销失败';
  if (ok) await renderGrants();
});

init().then(renderGrants);

