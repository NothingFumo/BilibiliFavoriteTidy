import { loadConfig, saveConfig } from '../shared/config.js';

const $ = (id) => document.getElementById(id);

// 预置服务商（端点均返回 CORS 头，扩展可直连；Browser-Copilot 同款思路）。
const PROVIDERS = {
  deepseek:   { baseUrl: 'https://api.deepseek.com/v1',      model: 'deepseek-chat' },
  siliconflow:{ baseUrl: 'https://api.siliconflow.cn/v1',    model: 'Qwen/Qwen2.5-7B-Instruct' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1',     model: 'openai/gpt-4o-mini' },
  custom:     { baseUrl: '',                                 model: '' },
};

function applyProvider(key, { force = false } = {}) {
  const p = PROVIDERS[key] ?? PROVIDERS.custom;
  $('baseUrlNote').textContent = key === 'custom' ? '（完全自定义）' : `（${p.baseUrl}）`;
  if (force || !$('llmBaseUrl').value) $('llmBaseUrl').value = p.baseUrl;
}

async function init() {
  const cfg = await loadConfig();
  // 根据已存 Base URL 反推服务商选项。
  let provider = 'custom';
  for (const [k, p] of Object.entries(PROVIDERS)) {
    if (p.baseUrl && cfg.llmBaseUrl.startsWith(p.baseUrl)) { provider = k; break; }
  }
  $('provider').value = provider;
  if (provider !== 'custom') $('llmModel').placeholder = PROVIDERS[provider].model;
  applyProvider(provider);
  $('llmBaseUrl').value = cfg.llmBaseUrl;
  $('llmApiKey').value = cfg.llmApiKey;
  $('llmModel').value = cfg.llmModel;
  $('confidenceThreshold').value = cfg.confidenceThreshold;
  $('batchSize').value = cfg.batchSize;
  $('miscFolderEnabled').checked = cfg.miscFolderEnabled;
  $('miscFolderName').value = cfg.miscFolderName;
}

$('provider').addEventListener('change', () => {
  const p = PROVIDERS[$('provider').value];
  $('llmBaseUrl').value = p.baseUrl;
  $('llmModel').value = p.model;
  $('llmModel').placeholder = p.model || '';
  applyProvider($('provider').value);
});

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
    setTest('fail', '失败：Base URL / API Key / 模型名 均为必填');
    return;
  }
  await saveConfig({ llmBaseUrl, llmApiKey, llmModel });
  const btn = $('test');
  btn.disabled = true;
  setTest('wait', '测试中…');
  const t0 = Date.now();
  try {
    const resp = await fetch(`${llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${llmApiKey}` },
      body: JSON.stringify({ model: llmModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
    });
    const ms = Date.now() - t0;
    if (resp.status === 401 || resp.status === 403) {
      setTest('fail', `HTTP ${resp.status}：API Key 无效或无权限，请核对 Key 与模型名`);
      return;
    }
    if (resp.status === 404) {
      setTest('fail', `HTTP 404：端点路径不存在，确认 Base URL 是否以 /v1 结尾（当前 ${llmBaseUrl}）`);
      return;
    }
    if (!resp.ok) {
      const body = (await resp.text()).slice(0, 160);
      setTest('fail', `HTTP ${resp.status}（${ms}ms）：${body}`);
      return;
    }
    const json = await resp.json();
    setTest('ok', `✓ 连接成功（${ms}ms，模型 ${json.model ?? llmModel}）`);
  } catch (err) {
    setTest('fail', `网络失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

function setTest(kind, text) {
  const el = $('testStatus');
  el.textContent = text;
  el.style.color = kind === 'ok' ? '#16a34a' : kind === 'fail' ? '#e05252' : 'inherit';
}

