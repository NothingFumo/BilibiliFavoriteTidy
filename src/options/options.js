import { loadConfig, saveConfig } from '../shared/config.js';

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
  const llmBaseUrl = $('llmBaseUrl').value.trim().replace(/\/+$/, '');
  const llmApiKey = $('llmApiKey').value.trim();
  const llmModel = $('llmModel').value.trim();
  if (!llmBaseUrl || !llmApiKey || !llmModel) {
    $('testStatus').textContent = '失败：Base URL / API Key / 模型名 均为必填';
    return;
  }
  await saveConfig({ llmBaseUrl, llmApiKey, llmModel });
  $('testStatus').textContent = '测试中…';
  const t0 = Date.now();
  try {
    // 直接在页面上下文请求：结果与 SW 相同，但错误信息不经过消息通道，绝不无声。
    const resp = await fetch(`${llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${llmApiKey}` },
      body: JSON.stringify({ model: llmModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
    });
    const ms = Date.now() - t0;
    if (!resp.ok) {
      const body = (await resp.text()).slice(0, 160);
      $('testStatus').textContent = `HTTP ${resp.status}（${ms}ms）：${body}`;
      return;
    }
    const json = await resp.json();
    const got = json.choices?.[0]?.message?.content;
    $('testStatus').textContent = `连接成功（${ms}ms，模型 ${json.model ?? llmModel}${got != null ? '，返回正常' : ''}）`;
  } catch (err) {
    $('testStatus').textContent = `网络失败：${err.message}。多为端点不带 CORS 头（扩展无该域权限时被浏览器拦截），请换支持 CORS 的端点或本地代理。`;
  }
});

