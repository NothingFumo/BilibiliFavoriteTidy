import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerdictService, verdictFingerprint } from '../src/background/verdict-service.js';
import { createVerdictStore } from '../src/shared/verdict-store.js';
import { resolveCategory } from '../src/shared/categories.js';

const baseConfig = {
  llmBaseUrl: 'https://llm.example/v1',
  llmModel: 'demo',
  miscFolderEnabled: false,
  miscFolderName: '杂项',
};

function createService({ store, classifier, loadConfig = async () => baseConfig }) {
  return createVerdictService({ store, classifier, loadConfig });
}

function memoryStorage() {
  let data = {};
  return {
    async get(key) {
      return { [key]: data[key] };
    },
    async set(patch) {
      Object.assign(data, structuredClone(patch));
    },
  };
}

test('第二次分类命中缓存，不再调用分类器并标记来源', async () => {
  const store = createVerdictStore({ storage: memoryStorage(), resolveCategory });
  let calls = 0;
  const classifier = {
    async classify(entries) {
      calls += 1;
      return entries.map(() => ({ category: '编程', reason: '教程' }));
    },
  };
  const service = createService({ store, classifier });

  const first = await service.classify([{ bvid: 'BV1', title: 'A' }], ['编程']);
  assert.deepEqual(first, {
    verdicts: [{ category: '编程', reason: '教程' }],
    warnings: [],
  });
  assert.equal(calls, 1);

  const second = await service.classify([{ bvid: 'BV1', title: 'A' }], ['编程']);
  assert.equal(calls, 1);
  assert.deepEqual(second, {
    verdicts: [{ category: '编程', reason: '教程（缓存）' }],
    warnings: [],
  });
});

test('指纹变化时旧缓存不命中，重新分类并覆盖记录', async () => {
  const store = createVerdictStore({ storage: memoryStorage(), resolveCategory });
  const config = { ...baseConfig };
  let calls = 0;
  const classifier = {
    async classify(entries) {
      calls += 1;
      return entries.map(() => ({ category: '编程', reason: `模型${calls}` }));
    },
  };
  const service = createService({
    store,
    classifier,
    loadConfig: async () => ({ ...config }),
  });

  await service.classify([{ bvid: 'BV1' }], ['编程']);
  config.llmModel = 'm2';
  const changed = await service.classify([{ bvid: 'BV1' }], ['编程']);
  assert.equal(calls, 2);
  assert.deepEqual(changed.verdicts, [{ category: '编程', reason: '模型2' }]);

  const hitAgain = await service.classify([{ bvid: 'BV1' }], ['编程']);
  assert.equal(calls, 2);
  assert.deepEqual(hitAgain.verdicts, [{ category: '编程', reason: '模型2（缓存）' }]);
});

test('缓存指纹对端点、模型、杂项配置与提示词变化敏感', () => {
  const base = {
    llmBaseUrl: 'https://llm.example/v1',
    llmModel: 'm1',
    miscFolderEnabled: false,
    miscFolderName: '杂项',
  };
  assert.equal(verdictFingerprint(base, '规则'), verdictFingerprint({ ...base }, '规则'));
  assert.notEqual(verdictFingerprint(base, '规则'), verdictFingerprint(base, '规则2'));
  assert.notEqual(
    verdictFingerprint(base, '规则'),
    verdictFingerprint({ ...base, llmModel: 'm2' }, '规则'),
  );
  assert.notEqual(
    verdictFingerprint(base, '规则'),
    verdictFingerprint({ ...base, llmBaseUrl: 'https://other.example/v1' }, '规则'),
  );
  assert.notEqual(
    verdictFingerprint(base, '规则'),
    verdictFingerprint({ ...base, miscFolderEnabled: true }, '规则'),
  );
  assert.notEqual(
    verdictFingerprint(base, '规则'),
    verdictFingerprint({ ...base, miscFolderName: '其他' }, '规则'),
  );
});

test('只把未命中条目交给分类器，并按下标合并结果、记录新判定', async () => {
  const expectedFingerprint = verdictFingerprint(baseConfig, '优先按 UP 主');
  const classified = [];
  const recorded = [];
  const lookups = [];
  const store = {
    async lookup(bvids, _titles, fingerprint) {
      lookups.push(fingerprint);
      return bvids.map((bvid) => (bvid === 'BV1'
        ? { category: '音乐', reason: '同歌手' }
        : null));
    },
    async record(entries, verdicts, titles, fingerprint) {
      recorded.push({ entries, verdicts, titles, fingerprint });
    },
  };
  const classifier = {
    async classify(entries, titles, options) {
      classified.push({
        entries,
        titles,
        config: options.config,
        customPrompt: options.customPrompt,
        hasOnWarning: typeof options.onWarning === 'function',
      });
      return [{ category: '编程', reason: '教程' }];
    },
  };
  const service = createService({ store, classifier });

  const result = await service.classify(
    [{ bvid: 'BV1' }, { bvid: 'BV2' }],
    ['音乐', '编程'],
    { customPrompt: '优先按 UP 主' },
  );

  assert.deepEqual(result.verdicts, [
    { category: '音乐', reason: '同歌手（缓存）' },
    { category: '编程', reason: '教程' },
  ]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(classified, [{
    entries: [{ bvid: 'BV2' }],
    titles: ['音乐', '编程'],
    config: baseConfig,
    customPrompt: '优先按 UP 主',
    hasOnWarning: true,
  }]);
  assert.deepEqual(lookups, [expectedFingerprint]);
  assert.deepEqual(recorded, [{
    entries: [{ bvid: 'BV2' }],
    verdicts: [{ category: '编程', reason: '教程' }],
    titles: ['音乐', '编程'],
    fingerprint: expectedFingerprint,
  }]);
});

test('一次 classify 只读取一次配置并交给分类器同一快照', async () => {
  const config = { ...baseConfig, miscFolderEnabled: true, miscFolderName: '杂项' };
  let loads = 0;
  let received;
  const store = {
    async lookup() {
      return [null];
    },
    async record() {},
  };
  const classifier = {
    async classify(entries, _titles, options) {
      received = options.config;
      return entries.map(() => ({ category: '编程', reason: 'x' }));
    },
  };
  const service = createVerdictService({
    store,
    classifier,
    loadConfig: async () => {
      loads += 1;
      return config;
    },
  });

  await service.classify([{ bvid: 'BV1' }], ['编程']);

  assert.equal(loads, 1);
  assert.equal(received, config);
});

test('全部命中缓存时分类器不被调用', async () => {
  let calls = 0;
  const store = {
    async lookup() {
      return [{ category: '音乐', reason: '' }];
    },
    async record() {
      throw new Error('不应记录');
    },
  };
  const classifier = {
    async classify() {
      calls += 1;
      return [];
    },
  };
  const service = createService({ store, classifier });
  const result = await service.classify([{ bvid: 'BV1' }], ['音乐']);
  assert.deepEqual(result.verdicts, [{ category: '音乐', reason: '（缓存）' }]);
  assert.deepEqual(result.warnings, []);
  assert.equal(calls, 0);
});

test('分类器失败直接上抛且不写缓存', async () => {
  let recorded = false;
  const store = {
    async lookup() {
      return [null];
    },
    async record() {
      recorded = true;
    },
  };
  const classifier = {
    async classify() {
      throw new Error('LLM 超时');
    },
  };
  const service = createService({ store, classifier });
  await assert.rejects(service.classify([{ bvid: 'BV1' }], ['音乐']), /LLM 超时/);
  assert.equal(recorded, false);
});

test('空条目直接返回空结果', async () => {
  let touched = false;
  const store = {
    async lookup() {
      touched = true;
      return [];
    },
    async record() {},
  };
  const classifier = { async classify() { touched = true; return []; } };
  const service = createVerdictService({
    store,
    classifier,
    loadConfig: async () => {
      touched = true;
      return baseConfig;
    },
  });
  assert.deepEqual(await service.classify([], ['音乐']), { verdicts: [], warnings: [] });
  assert.equal(touched, false);
});

test('分类请求的 signal 透传给分类器', async () => {
  const controller = new AbortController();
  let received;
  const store = {
    async lookup() {
      return [null];
    },
    async record() {},
  };
  const classifier = {
    async classify(entries, _titles, { signal }) {
      received = signal;
      return entries.map(() => ({ category: '编程', reason: 'x' }));
    },
  };
  const service = createService({ store, classifier });
  await service.classify([{ bvid: 'BV1' }], ['编程'], { signal: controller.signal });
  assert.equal(received, controller.signal);
});

test('分类器上报的详情降级告警进入返回值并透传给调用方', async () => {
  const forwarded = [];
  const store = {
    async lookup() {
      return [null];
    },
    async record() {},
  };
  const classifier = {
    async classify(entries, _titles, { onWarning }) {
      onWarning({ code: 'enrich-view-failed', bvid: 'BV1', message: '详情获取失败' });
      return entries.map(() => ({ category: '编程', reason: 'x' }));
    },
  };
  const service = createService({ store, classifier });
  const result = await service.classify([{ bvid: 'BV1' }], ['编程'], {
    onWarning: (warning) => forwarded.push(warning),
  });
  assert.deepEqual(result.warnings, [
    { code: 'enrich-view-failed', bvid: 'BV1', message: '详情获取失败' },
  ]);
  assert.deepEqual(forwarded, result.warnings);
});
