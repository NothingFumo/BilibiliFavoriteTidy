import { loadConfig, saveConfig } from '../shared/config.js';

const $ = (id) => document.getElementById(id);

async function init() {
  try {
    const cfg = await loadConfig();
    $('llmBaseUrl').value = cfg.llmBaseUrl;
    $('llmApiKey').value = cfg.llmApiKey;
    $('llmModel').value = cfg.llmModel;
    $('batchMode').value = String(cfg.batchSize > 1 ? 40 : 1);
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
  const batchSize = Number($('batchMode').value);
  await saveConfig({ llmBaseUrl, llmApiKey, llmModel, batchSize });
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
  setTest('wait', '测试中…（真实补全，最长 90 秒）');
  const t0 = Date.now();
  // 90s 超时，与分类路径一致
  const signal = AbortSignal.timeout(90_000);
  try {
    // 标准 OpenAI 兼容探测：不设 max_tokens、开启推理（若模型支持），
    // 完整走一次真实生成——比 max_tokens:1 的 ping 更接近实际分类链路
    const resp = await fetch(`${llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${llmApiKey}` },
      body: JSON.stringify({
        model: llmModel,
        messages: [{ role: 'user', content: "How many r's are in the word 'strawberry'?" }],
        temperature: 0,
        reasoning: { enabled: true },
      }),
      signal,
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
    if (resp.status === 429) {
      setTest('fail', 'HTTP 429：触发限流，渠道可用但当前配额/频率受限');
      return;
    }
    if (!resp.ok) {
      const body = (await resp.text()).slice(0, 160);
      setTest('fail', `HTTP ${resp.status}（${ms}ms）：${body}`);
      return;
    }
    const json = await resp.json();
    const msg = json.choices?.[0]?.message;
    if (!msg || typeof msg.content !== 'string') {
      setTest('fail', `响应缺少 choices[0].message.content：${JSON.stringify(json).slice(0, 120)}`);
      return;
    }
    const reasoningNote = msg.reasoning_content || msg.reasoning ? '（含推理输出）' : '';
    setTest('ok', `✓ 连接成功（${ms}ms，模型 ${json.model ?? llmModel}）${reasoningNote}`);
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      setTest('fail', `超时（90s 无完整响应）：端点过慢或上游不可用`);
    } else {
      setTest('fail', `网络失败：${err.message}`);
    }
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

