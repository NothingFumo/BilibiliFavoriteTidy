// 共享 LLM 传输：分类链路与设置页「测试连接」共用同一份超时、重试与错误分类。
// 只负责一次对话补全，不认识 prompt、解析、缓存或收藏夹。

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_RETRY_DELAYS = [3000, 6000];

export class LlmError extends Error {
  constructor(kind, message, { status, retryable = false, splittable = false } = {}) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    this.status = status;
    this.retryable = retryable;
    this.splittable = splittable;
  }
}

function missingConfig(config) {
  return [
    !config?.llmBaseUrl && 'Base URL',
    !config?.llmApiKey && 'API Key',
    !config?.llmModel && '模型名',
  ].filter(Boolean);
}

function endpointOf(baseUrl) {
  return `${String(baseUrl ?? '').replace(/\/+$/, '')}/chat/completions`;
}

function httpError(status, body) {
  const detail = String(body ?? '').slice(0, 200);
  let kind = 'http';
  if (status === 401 || status === 403) kind = 'auth';
  else if (status === 404) kind = 'not-found';
  else if (status === 429) kind = 'rate-limit';
  else if (RETRYABLE_STATUS.has(status)) kind = 'transient';
  const retryable = RETRYABLE_STATUS.has(status);
  return new LlmError(kind, `LLM HTTP ${status}: ${detail}`, {
    status,
    retryable,
    splittable: retryable || status === 400 || status === 413,
  });
}

export function createLlmTransport({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelays = DEFAULT_RETRY_DELAYS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  function waitWithSignal(ms, signal) {
    if (!signal) return sleep(ms);
    if (signal.aborted) return Promise.reject(new LlmError('aborted', '已中止'));
    return new Promise((resolve, reject) => {
      let timer;
      const onAbort = () => {
        clearTimeout(timer);
        reject(new LlmError('aborted', '已中止'));
      };
      timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function once(config, messages, { signal, timeoutMs: requestTimeoutMs = timeoutMs } = {}) {
    const missing = missingConfig(config);
    if (missing.length) {
      throw new LlmError(
        'unconfigured',
        `LLM 未配置（缺 ${missing.join('、')}）：请点面板右上角「设置」填写后保存`,
      );
    }

    const endpoint = endpointOf(config.llmBaseUrl);
    if (!/^https?:\/\//.test(endpoint)) {
      throw new LlmError(
        'invalid-url',
        `Base URL 无效（当前：${config.llmBaseUrl ? `「${config.llmBaseUrl}」` : '为空'}）：需以 https:// 开头的完整地址（如 https://xxx/v1）。请到「设置」修正`,
      );
    }

    const timeoutSignal = AbortSignal.timeout(requestTimeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.llmApiKey}`,
        },
        body: JSON.stringify({
          model: config.llmModel,
          messages,
          temperature: 0,
          reasoning: { enabled: true },
        }),
        signal: requestSignal,
      });
    } catch (err) {
      if (signal?.aborted) throw new LlmError('aborted', '已中止');
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new LlmError('timeout', `LLM 请求超时（${Math.round(requestTimeoutMs / 1000)} 秒无响应）`, {
          retryable: true,
          splittable: true,
        });
      }
      if (err instanceof TypeError) {
        throw new LlmError('network', `无法连接 LLM 端点 ${config.llmBaseUrl}`, {
          retryable: true,
          splittable: true,
        });
      }
      throw new LlmError('internal', String(err?.message ?? err));
    }

    if (!response.ok) {
      let body = '';
      try {
        body = await response.text();
      } catch {
        // 保持空 body，错误码仍然可诊断
      }
      throw httpError(response.status, body);
    }

    const json = await response.json();
    const message = json.choices?.[0]?.message ?? {};
    return {
      content: typeof message.content === 'string' ? message.content : '',
      model: json.model ?? config.llmModel,
      reasoning: Boolean(message.reasoning_content || message.reasoning),
      raw: json,
    };
  }

  async function complete(config, messages, options = {}) {
    let lastError;
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      if (options.signal?.aborted) throw new LlmError('aborted', '已中止');
      if (attempt > 0) await waitWithSignal(retryDelays[attempt - 1], options.signal);
      try {
        return await once(config, messages, options);
      } catch (err) {
        lastError = err;
        if (!(err instanceof LlmError) || !err.retryable) break;
        if (options.signal?.aborted) break;
      }
    }
    throw lastError;
  }

  async function probe(config) {
    const startedAt = Date.now();
    try {
      const result = await complete(config, [
        { role: 'user', content: "How many r's are in the word 'strawberry'?" },
      ]);
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        model: result.model,
        reasoning: result.reasoning,
        content: result.content,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        kind: err instanceof LlmError ? err.kind : 'internal',
        message: String(err?.message ?? err),
      };
    }
  }

  return { complete, probe };
}
