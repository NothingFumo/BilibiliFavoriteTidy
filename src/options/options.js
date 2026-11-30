import { loadConfig, saveConfig } from '../shared/config.js';
import { createLlmTransport } from '../shared/llm-transport.js';

const $ = (id) => document.getElementById(id);
const transport = createLlmTransport();

function formConfig() {
  return {
    llmBaseUrl: $('llmBaseUrl').value.trim().replace(/\/+$/, ''),
    llmApiKey: $('llmApiKey').value.trim(),
    llmModel: $('llmModel').value.trim(),
  };
}

function explain(result) {
  switch (result.kind) {
    case 'auth':
      return 'API Key 无效或无权限，请核对 Key 与模型名';
    case 'not-found':
      return '端点路径不存在，确认 Base URL 是否以 /v1 结尾';
    case 'rate-limit':
      return '触发限流，渠道可用但当前配额/频率受限';
    case 'timeout':
      return '超时（90 秒无完整响应）：端点过慢或上游不可用';
    case 'network':
      return `网络失败：${result.message}`;
    default:
      return result.message;
  }
}

async function init() {
  try {
    const config = await loadConfig();
    $('llmBaseUrl').value = config.llmBaseUrl;
    $('llmApiKey').value = config.llmApiKey;
    $('llmModel').value = config.llmModel;
    $('batchMode').value = String(config.batchSize > 1 ? 40 : 1);
  } catch (err) {
    $('configEcho').textContent = `配置读取失败：${err.message}`;
    $('configEcho').style.color = '#e05252';
  }
}

function renderEcho(config) {
  const masked = config.llmApiKey ? `已配置（...${config.llmApiKey.slice(-4)}）` : '未配置';
  const ok = config.llmBaseUrl && config.llmApiKey && config.llmModel;
  $('configEcho').textContent =
    `${ok ? '✓' : '⚠'} 当前生效：Base URL ${config.llmBaseUrl || '—'}　模型 ${config.llmModel || '—'}　Key ${masked}`;
  $('configEcho').style.color = ok ? '' : '#d97706';
}

function setTest(kind, text) {
  const el = $('testStatus');
  el.textContent = text;
  el.style.color = kind === 'ok' ? '#16a34a' : kind === 'fail' ? '#e05252' : 'inherit';
}

$('save').addEventListener('click', async () => {
  const config = formConfig();
  if (!config.llmBaseUrl || !config.llmApiKey || !config.llmModel) {
    $('status').textContent = 'Base URL / API Key / 模型名 均为必填';
    $('status').style.color = '#e05252';
    return;
  }
  const batchSize = Number($('batchMode').value);
  await saveConfig({ ...config, batchSize });
  $('status').textContent = '已保存';
  $('status').style.color = '#16a34a';
  renderEcho(await loadConfig());
  setTimeout(() => {
    $('status').textContent = '';
  }, 2000);
});

$('test').addEventListener('click', async () => {
  const config = formConfig();
  if (!config.llmBaseUrl || !config.llmApiKey || !config.llmModel) {
    setTest('fail', '失败：Base URL / API Key / 模型名 均为必填');
    return;
  }

  const button = $('test');
  button.disabled = true;
  setTest('wait', '测试中…（真实补全，最长 90 秒）');
  try {
    const result = await transport.probe(config);
    if (result.ok) {
      const reasoningNote = result.reasoning ? '（含推理输出）' : '';
      setTest('ok', `✓ 连接成功（${result.latencyMs}ms，模型 ${result.model ?? config.llmModel}）${reasoningNote}`);
    } else {
      setTest('fail', explain(result));
    }
  } finally {
    button.disabled = false;
  }
});

init();
