import { loadConfig, saveConfig } from '../shared/config.js';

const $ = (id) => document.getElementById(id);

async function init() {
  try {
    const cfg = await loadConfig();
    $('llmBaseUrl').value = cfg.llmBaseUrl;
    $('llmApiKey').value = cfg.llmApiKey;
    $('llmModel').value = cfg.llmModel;
    renderEcho(cfg);
  } catch (err) {
    $('configEcho').textContent = `配置读取失败：${err.message}`;
    $('configEcho').style.color = '#e05252';
  }
}

function renderEcho(cfg) {
  const masked = cfg.llmApiKey ? `已配置（...${cfg.llmApiKey.slice(-4)}）` : '未配置';
  const state = cfg.llmBaseUrl && cfg.llmApiKey && cfg.llmModel ? '✓' : '⚠';
  $('configEcho').textContent =
    `${state} 当前生效：Base URL ${cfg.llmBaseUrl || '—'}　模型 ${cfg.llmModel || '—'}　Key ${masked}`;
  if (state === '⚠') $('configEcho').style.color = '#d97706';
}
$('save').addEventListener('click', async () => {
  const llmBaseUrl = $('llmBaseUrl').value.trim().replace(/\/+$/, '');
  const llmApiKey = $('llmApiKey').value.trim();
  const llmModel = $('llmModel').value.trim();
  if (!llmBaseUrl || !llmApiKey || !llmModel) {
    $('status').textContent = 'Base URL / API Key / 模型名 均为必填';
    $('status').style.color = '#e05252';
    return;
  }
  await saveConfig({ llmBaseUrl, llmApiKey, llmModel });
  $('status').textContent = '已保存';
  $('status').style.color = '#16a34a';
  renderEcho(await loadConfig());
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

init(); // 打开设置页即回显已保存的 LLM 配置到输入框

