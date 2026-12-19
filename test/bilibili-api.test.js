import test from 'node:test';
import assert from 'node:assert/strict';
import { withBackoff } from '../src/background/bilibili-api.js';

test('withBackoff 在重试等待期间收到中止信号立即拒绝', async () => {
  const controller = new AbortController();
  let calls = 0;
  const risk = new Error('risk control (http 412)');
  risk.code = 412;

  const pending = withBackoff(
    async () => {
      calls += 1;
      setTimeout(() => controller.abort(), 10);
      throw risk;
    },
    { baseDelayMs: 5000, signal: controller.signal },
  );

  const started = Date.now();
  await assert.rejects(pending, (err) => err?.name === 'AbortError');
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 1000);
});

test('withBackoff 在已中止的 signal 下不发起请求', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    withBackoff(
      async () => {
        calls += 1;
      },
      { signal: controller.signal },
    ),
    (err) => err?.name === 'AbortError',
  );
  assert.equal(calls, 0);
});
