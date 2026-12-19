import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVerdicts } from '../src/background/verdict-parse.js';
import { createClassifier } from '../src/background/classifier.js';
import { LlmError } from '../src/shared/llm-transport.js';

const config = {
  llmBaseUrl: 'https://llm.example/v1',
  llmApiKey: 'sk-test',
  llmModel: 'demo',
  miscFolderName: '杂项',
  miscFolderEnabled: false,
};

function makeClassifier(complete, overrides = {}) {
  const classifier = createClassifier({
    transport: { complete },
    enrichEntries: async (entries) => entries,
    ...overrides,
  });
  return {
    classify: (entries, titles, options = {}) =>
      classifier.classify(entries, titles, { config, ...options }),
  };
}

test('单条响应优先按对象解析并归一化类别', () => {
  const verdicts = parseVerdicts(
    '{"category":"1. 编程","reason":"教程"}',
    [{ title: 'A' }],
    ['编程', '音乐'],
  );
  assert.deepEqual(verdicts, [{ category: '编程', reason: '教程' }]);
});

test('单条响应返回数组时回退到数组解析', () => {
  const verdicts = parseVerdicts(
    '[{"序号":0,"category":"音乐","reason":"同歌手"}]',
    [{ title: 'A' }],
    ['编程', '音乐'],
  );
  assert.deepEqual(verdicts, [{ category: '音乐', reason: '同歌手' }]);
});

test('批量响应按序号对齐，缺失留空，越界丢弃', () => {
  const verdicts = parseVerdicts(
    '```json\n[{"序号":1,"category":"音乐","reason":"b"},{"序号":9,"category":"编程","reason":"x"}]\n```',
    [{ title: 'A' }, { title: 'B' }, { title: 'C' }],
    ['编程', '音乐'],
  );
  assert.deepEqual(verdicts, [
    { category: null, reason: '' },
    { category: '音乐', reason: 'b' },
    { category: null, reason: '' },
  ]);
});

test('歧义类别归一化为 null', () => {
  const verdicts = parseVerdicts(
    '{"category":"前端","reason":"含糊"}',
    [{ title: 'A' }],
    ['前端教程', '前端入门'],
  );
  assert.deepEqual(verdicts, [{ category: null, reason: '含糊' }]);
});

test('响应不含 JSON 时抛可拆分的解析错误', () => {
  assert.throws(
    () => parseVerdicts('抱歉，我无法分类', [{ title: 'A' }], ['编程']),
    (err) => /JSON|对象|数组/.test(err.message) && err.splittable === true,
  );
});

test('prompt 接收页面信号字段与秒制时长', async () => {
  let sentPrompt = '';
  const classifier = makeClassifier(async (_cfg, messages) => {
    sentPrompt = messages[0].content;
    return { content: '{"category":"编程","reason":"教程"}' };
  });
  await classifier.classify(
    [{
      title: 'A',
      bvid: 'BV1',
      playText: '12.3万',
      danmakuText: '1234',
      durationSeconds: 754,
    }],
    ['编程'],
  );
  assert.match(sentPrompt, /"播放量":"12\.3万"/);
  assert.match(sentPrompt, /"弹幕":"1234"/);
  assert.match(sentPrompt, /"时长秒":754/);
});

test('分类 signal 透传给 enrichEntries 与传输层', async () => {
  const controller = new AbortController();
  let enrichSignal;
  let transportSignal;
  const classifier = createClassifier({
    transport: {
      complete: async (_cfg, _messages, options) => {
        transportSignal = options.signal;
        return { content: '{"category":"编程","reason":"x"}' };
      },
    },
    enrichEntries: async (entries, { signal } = {}) => {
      enrichSignal = signal;
      return entries;
    },
  });
  await classifier.classify([{ title: 'A', bvid: 'BV1' }], ['编程'], {
    config,
    signal: controller.signal,
  });
  assert.equal(enrichSignal, controller.signal);
  assert.equal(transportSignal, controller.signal);
});

test('分类器把 enrichEntries 的降级告警透传给 onWarning', async () => {
  const warnings = [];
  const classifier = createClassifier({
    transport: { complete: async () => ({ content: '{"category":"编程","reason":"x"}' }) },
    enrichEntries: async (entries, { onWarning } = {}) => {
      onWarning?.({ code: 'enrich-view-failed', title: 'A', message: '详情获取失败' });
      return entries;
    },
  });
  const verdicts = await classifier.classify(
    [{ title: 'A', bvid: 'BV1' }],
    ['编程'],
    { config, onWarning: (warning) => warnings.push(warning) },
  );
  assert.deepEqual(verdicts, [{ category: '编程', reason: 'x' }]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, 'enrich-view-failed');
});

test('分类器把用户补充规则追加到 prompt 末尾', async () => {
  let sentPrompt = '';
  const classifier = makeClassifier(async (_cfg, messages) => {
    sentPrompt = messages[0].content;
    return { content: '{"category":"编程","reason":"教程"}' };
  });
  const verdicts = await classifier.classify(
    [{ title: 'A', bvid: 'BV1' }],
    ['编程'],
    { customPrompt: '优先按 UP 主归类' },
  );
  assert.deepEqual(verdicts, [{ category: '编程', reason: '教程' }]);
  assert.match(sentPrompt, /用户补充规则[\s\S]*优先按 UP 主归类$/);
});

test('瞬时错误对批量条目二分降级后成功', async () => {
  const calls = [];
  const classifier = makeClassifier(async (_cfg, messages) => {
    const prompt = messages[0].content;
    calls.push(prompt);
    if (prompt.includes('共 2 条')) {
      throw new LlmError('transient', 'LLM HTTP 502', { retryable: true, splittable: true });
    }
    return { content: '{"category":"音乐","reason":"降级"}' };
  });
  const verdicts = await classifier.classify(
    [{ title: 'A' }, { title: 'B' }],
    ['音乐'],
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(verdicts, [
    { category: '音乐', reason: '降级' },
    { category: '音乐', reason: '降级' },
  ]);
});

test('解析错误对批量条目二分降级后成功', async () => {
  const calls = [];
  const classifier = makeClassifier(async (_cfg, messages) => {
    const prompt = messages[0].content;
    calls.push(prompt);
    if (prompt.includes('共 2 条')) return { content: '不是 JSON' };
    return { content: '{"category":"音乐","reason":"降级"}' };
  });
  const verdicts = await classifier.classify(
    [{ title: 'A' }, { title: 'B' }],
    ['音乐'],
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(verdicts, [
    { category: '音乐', reason: '降级' },
    { category: '音乐', reason: '降级' },
  ]);
});

test('不可拆分的 HTTP 错误直接上抛，不拆分重试', async () => {
  let calls = 0;
  const classifier = makeClassifier(async () => {
    calls += 1;
    throw new LlmError('http', 'LLM HTTP 400: bad request', {
      status: 400,
      retryable: false,
      splittable: false,
    });
  });
  await assert.rejects(
    classifier.classify([{ title: 'A' }, { title: 'B' }], ['音乐']),
    (err) => err instanceof LlmError && err.kind === 'http',
  );
  assert.equal(calls, 1);
});

test('鉴权错误直接上抛，不拆分重试', async () => {
  let calls = 0;
  const classifier = makeClassifier(async () => {
    calls += 1;
    throw new LlmError('auth', 'LLM HTTP 401');
  });
  await assert.rejects(
    classifier.classify([{ title: 'A' }, { title: 'B' }], ['音乐']),
    (err) => err instanceof LlmError && err.kind === 'auth',
  );
  assert.equal(calls, 1);
});
