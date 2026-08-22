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

// 撤销当前 Base URL origin 的访问授权（如不再使用的 api.deepseek.com）。
$('revoke').addEventListener('click', async () => {
  const raw = $('llmBaseUrl').value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(raw)) {
    $('revokeStatus').textContent = 'Base URL 非法';
    return;
  }
  const origin = new URL(raw).origin + '/*';
  const had = await chrome.permissions.contains({ origins: [origin] });
  if (!had) {
    $('revokeStatus').textContent = `未授予过 ${origin}`;
    return;
  }
  const ok = await chrome.permissions.remove({ origins: [origin] });
  $('revokeStatus').textContent = ok ? `已撤销 ${origin}` : '撤销失败';
});

init();
