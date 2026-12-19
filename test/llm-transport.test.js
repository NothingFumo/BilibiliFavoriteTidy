import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmTransport, LlmError } from '../src/shared/llm-transport.js';

const config = { llmBaseUrl: 'https://llm.example/v1', llmApiKey: 'sk-test', llmModel: 'demo' };
const messages = [{ role: 'user', content: 'hello' }];

function okResponse({ content = 'ok', model = 'demo', reasoning = false } = {}) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        model,
        choices: [{ message: { content, ...(reasoning ? { reasoning_content: 'thought' } : {}) } }],
      };
    },
    async text() {
      return '';
    },
  };
}

test('缺少配置时不发起请求', async () => {
  let calls = 0;
  const transport = createLlmTransport({
    fetchImpl: async () => {
      calls += 1;
      return okResponse();
    },
  });
  await assert.rejects(
    transport.complete({ ...config, llmApiKey: '' }, messages),
    (err) => err instanceof LlmError && err.kind === 'unconfigured',
  );
  assert.equal(calls, 0);
});

test('Base URL 无协议时拒绝', async () => {
  const transport = createLlmTransport({ fetchImpl: async () => okResponse() });
  await assert.rejects(
    transport.complete({ ...config, llmBaseUrl: 'llm.example/v1' }, messages),
    (err) => err instanceof LlmError && err.kind === 'invalid-url',
  );
});

test('401 不重试也不拆分', async () => {
  let calls = 0;
  const transport = createLlmTransport({
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 401, text: async () => 'denied', json: async () => ({}) };
    },
  });
  await assert.rejects(
    transport.complete(config, messages),
    (err) => err instanceof LlmError &&
      err.kind === 'auth' &&
      err.retryable === false &&
      err.splittable === false,
  );
  assert.equal(calls, 1);
});

test('HTTP 400/413 标记为可拆分不可重试，422 不可拆分', async () => {
  const cases = [
    [400, { retryable: false, splittable: true }],
    [413, { retryable: false, splittable: true }],
    [422, { retryable: false, splittable: false }],
    [503, { retryable: true, splittable: true }],
  ];
  for (const [status, expected] of cases) {
    const transport = createLlmTransport({
      retryDelays: [],
      fetchImpl: async () => ({ ok: false, status, text: async () => 'err', json: async () => ({}) }),
    });
    await assert.rejects(
      transport.complete(config, messages),
      (err) => err instanceof LlmError &&
        err.status === status &&
        err.retryable === expected.retryable &&
        err.splittable === expected.splittable,
    );
  }
});

test('5xx 按退避重试后成功', async () => {
  let calls = 0;
  const transport = createLlmTransport({
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) {
        return { ok: false, status: 502, text: async () => 'bad gateway', json: async () => ({}) };
      }
      return okResponse({ content: 'three' });
    },
  });
  const result = await transport.complete(config, messages);
  assert.equal(result.content, 'three');
  assert.equal(calls, 3);
});

test('网络层 TypeError 会重试', async () => {
  let calls = 0;
  const transport = createLlmTransport({
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return okResponse();
    },
  });
  const result = await transport.complete(config, messages);
  assert.equal(result.content, 'ok');
  assert.equal(calls, 2);
});

test('超时归类为 timeout', async () => {
  const transport = createLlmTransport({
    timeoutMs: 20,
    retryDelays: [],
    fetchImpl: async (_url, { signal }) =>
      new Promise((_, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('timeout', 'TimeoutError'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }),
  });
  await assert.rejects(
    transport.complete(config, messages),
    (err) => err instanceof LlmError &&
      err.kind === 'timeout' &&
      err.retryable === true &&
      err.splittable === true,
  );
});

test('重试等待期间外部中止立即结束', async () => {
  const controller = new AbortController();
  let calls = 0;
  const transport = createLlmTransport({
    retryDelays: [5000],
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 503, text: async () => 'busy' };
    },
  });
  setTimeout(() => controller.abort(), 10);
  const started = Date.now();
  await assert.rejects(
    transport.complete(config, messages, { signal: controller.signal }),
    (err) => err instanceof LlmError && err.kind === 'aborted',
  );
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 1000);
});

test('外部中止归类为 aborted 且不再重试', async () => {
  const controller = new AbortController();
  let calls = 0;
  const transport = createLlmTransport({
    sleep: async () => {},
    fetchImpl: async (_url, { signal }) => {
      calls += 1;
      controller.abort();
      return new Promise((_, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  });
  await assert.rejects(
    transport.complete(config, messages, { signal: controller.signal }),
    (err) => err instanceof LlmError && err.kind === 'aborted',
  );
  assert.equal(calls, 1);
});

test('探针返回模型与推理标记', async () => {
  const transport = createLlmTransport({
    fetchImpl: async () => okResponse({ content: 'three', model: 'demo-2', reasoning: true }),
  });
  const result = await transport.probe(config);
  assert.equal(result.ok, true);
  assert.equal(result.model, 'demo-2');
  assert.equal(result.reasoning, true);
});
