import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerdictStore } from '../src/shared/verdict-store.js';
import { resolveCategory } from '../src/shared/categories.js';

function memoryStorage(initial = {}) {
  let data = structuredClone(initial);
  return {
    async get(key) {
      return { [key]: data[key] };
    },
    async set(patch) {
      Object.assign(data, structuredClone(patch));
    },
    dump() {
      return structuredClone(data);
    },
  };
}

test('命中现有收藏夹的判定会被保存并按改名归一化', async () => {
  const storage = memoryStorage();
  const store = createVerdictStore({ storage, resolveCategory });
  const entries = [{ bvid: 'BV1' }];
  await store.record(entries, [{ category: '1. 编程', reason: '教程' }], ['编程']);

  const hit = await store.lookup('BV1', ['编程']);
  assert.equal(hit.category, '编程');
  assert.equal(hit.reason, '教程');
  assert.ok(hit.cachedAt > 0);
});

test('新类别不写入缓存', async () => {
  const storage = memoryStorage();
  const store = createVerdictStore({ storage, resolveCategory });
  await store.record([{ bvid: 'BV2' }], [{ category: '纪录片', reason: '新类别' }], ['编程']);
  assert.deepEqual(storage.dump(), {});
  assert.equal(await store.lookup('BV2', ['编程']), null);
});

test('收藏夹被删除后旧缓存不会命中', async () => {
  const storage = memoryStorage();
  const store = createVerdictStore({ storage, resolveCategory });
  await store.record([{ bvid: 'BV3' }], [{ category: '编程', reason: '' }], ['编程']);
  assert.equal(await store.lookup('BV3', ['音乐']), null);
});

test('歧义归一化视为未命中', async () => {
  const storage = memoryStorage();
  const store = createVerdictStore({ storage, resolveCategory });
  await store.record([{ bvid: 'BV4' }], [{ category: '前端', reason: '' }], ['前端教程', '前端入门']);
  assert.deepEqual(storage.dump(), {});
});

test('存储读取失败降级为未命中并告警', async () => {
  const warnings = [];
  const store = createVerdictStore({
    storage: {
      async get() {
        throw new Error('storage unavailable');
      },
      async set() {},
    },
    resolveCategory,
    warn: (message) => warnings.push(message),
  });
  assert.equal(await store.lookup('BV5', ['编程']), null);
  assert.equal(warnings.length, 1);
});

test('存储写入失败不抛错', async () => {
  const warnings = [];
  const store = createVerdictStore({
    storage: {
      async get() {
        return {};
      },
      async set() {
        throw new Error('quota exceeded');
      },
    },
    resolveCategory,
    warn: (message) => warnings.push(message),
  });
  await store.record([{ bvid: 'BV6' }], [{ category: '编程', reason: '' }], ['编程']);
  assert.equal(warnings.length, 1);
});

test('超过上限时按 cachedAt 淘汰最旧条目', async () => {
  let clock = 0;
  const storage = memoryStorage();
  const store = createVerdictStore({
    storage,
    resolveCategory,
    maxEntries: 2,
    now: () => (clock += 1),
  });
  for (const bvid of ['BV1', 'BV2', 'BV3']) {
    await store.record([{ bvid }], [{ category: '编程', reason: '' }], ['编程']);
  }
  assert.equal(await store.lookup('BV1', ['编程']), null);
  assert.notEqual(await store.lookup('BV3', ['编程']), null);
});

test('无 bvid 的条目不写缓存', async () => {
  const storage = memoryStorage();
  const store = createVerdictStore({ storage, resolveCategory });
  await store.record([{ title: '无 BV' }], [{ category: '编程', reason: '' }], ['编程']);
  assert.deepEqual(storage.dump(), {});
});
