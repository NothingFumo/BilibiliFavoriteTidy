import test from 'node:test';
import assert from 'node:assert/strict';
import { createFolderCatalog } from '../src/panel/catalog.js';
import { createTidyRunner } from '../src/panel/tidy-run.js';
import { createMemoryFavlistPage } from './helpers/memory-favpage.js';

function setup({
  pages,
  folders = [],
  cacheHits = {},
  classify,
  moveFailures = 0,
  openError = null,
  limitTitles = [],
} = {}) {
  const page = createMemoryFavlistPage({ pages, folders, moveFailures, openError, limitTitles });
  const catalog = createFolderCatalog({
    readFolders: async () => folders,
    createFolder: (title) => page.createFolder(title),
  });
  const cache = {
    lookups: [],
    async lookup(bvid, titles) {
      this.lookups.push([bvid, [...titles]]);
      return cacheHits[bvid] ?? null;
    },
  };
  const runner = createTidyRunner({ page, catalog, cache, classify });
  return { page, catalog, cache, runner, folders };
}

test('缓存命中与模型判定都被移动到现有收藏夹', async () => {
  const { page, cache, runner } = setup({
    pages: [[
      { title: 'A', bvid: 'BV1', up: 'U1' },
      { title: 'B', bvid: 'BV2', up: 'U2' },
    ]],
    folders: [{ title: '音乐', media_count: 0 }],
    cacheHits: { BV1: { category: '音乐', reason: '同歌手' } },
    classify: async (entries) => entries.map(() => ({ category: '音乐', reason: '模型' })),
  });

  const handle = runner.start({ source: { id: 1, title: '源夹' } });
  const result = await handle.done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.moved, 2);
  assert.equal(result.counts.failed, 0);
  assert.deepEqual(page.calls.filter(([kind]) => kind === 'move'), [
    ['move', 'BV1', '音乐'],
    ['move', 'BV2', '音乐'],
  ]);
  assert.equal(cache.lookups[0][0], 'BV1');
  assert.deepEqual(cache.lookups[1][1], ['音乐']);
});

test('新类别自动建夹后移动', async () => {
  const { page, runner } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [],
    classify: async () => [{ category: '纪录片', reason: '新类别' }],
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.deepEqual(result.foldersCreated, ['纪录片']);
  assert.deepEqual(page.calls.find(([kind]) => kind === 'createFolder'), ['createFolder', '纪录片']);
  assert.deepEqual(page.calls.find(([kind]) => kind === 'move'), ['move', 'BV1', '纪录片']);
});

test('中止返回已处理部分且不抛异常', async () => {
  let handle;
  let calls = 0;
  const { runner } = setup({
    pages: [[
      { title: 'A', bvid: 'BV1', up: 'U1' },
      { title: 'B', bvid: 'BV2', up: 'U2' },
    ]],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: async (entries) => {
      calls += 1;
      if (calls === 2) handle.abort();
      return entries.map(() => ({ category: '音乐', reason: '' }));
    },
  });

  handle = runner.start({ source: { id: 1, title: '源夹' } });
  const result = await handle.done;

  assert.equal(result.status, 'aborted');
  assert.equal(result.counts.moved, 1);
  assert.equal(result.entries.length, 1);
});

test('分类失败按留原地处理，整轮继续', async () => {
  const { runner } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: async () => {
      throw new Error('LLM 超时');
    },
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.skipped, 1);
  assert.equal(result.counts.moved, 0);
  assert.equal(result.entries[0].outcome, 'skipped');
});

test('目标夹满 1000 条时切到序号夹', async () => {
  const { page, runner } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [{ title: '编程', media_count: 1000 }],
    classify: async () => [{ category: '编程', reason: '' }],
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.deepEqual(result.foldersCreated, ['编程·1']);
  assert.deepEqual(page.calls.find(([kind]) => kind === 'move'), ['move', 'BV1', '编程·1']);
});

test('翻页后继续处理下一页', async () => {
  const { page, runner } = setup({
    pages: [
      [{ title: 'A', bvid: 'BV1', up: 'U1' }],
      [{ title: 'B', bvid: 'BV2', up: 'U2' }],
    ],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: async (entries) => entries.map(() => ({ category: '音乐', reason: '' })),
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.counts.moved, 2);
  assert.deepEqual(page.calls.filter(([kind]) => kind === 'nextPage'), [['nextPage', 1]]);
});

test('打开收藏页失败时 done 拒绝', async () => {
  const { runner } = setup({
    pages: [[]],
    folders: [],
    classify: async () => [],
    openError: new Error('未找到收藏夹页面'),
  });
  const handle = runner.start({ source: { id: 1, title: '源夹' } });
  await assert.rejects(handle.done, /未找到收藏夹页面/);
});

test('收藏夹上限时留原地并只告警一次，现有夹继续移动', async () => {
  const categories = {
    BV1: { category: '纪录片', reason: '新类别' },
    BV2: { category: '音乐', reason: '现有' },
    BV3: { category: '科普', reason: '新类别' },
  };
  const { page, runner } = setup({
    pages: [[
      { title: 'A', bvid: 'BV1', up: 'U1' },
      { title: 'B', bvid: 'BV2', up: 'U2' },
      { title: 'C', bvid: 'BV3', up: 'U3' },
    ]],
    folders: [{ title: '音乐', media_count: 0 }],
    limitTitles: ['纪录片'],
    classify: async (entries) => entries.map((entry) => categories[entry.bvid]),
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.moved, 1);
  assert.equal(result.counts.skipped, 2);
  assert.equal(result.warnings.filter((warning) => warning.code === 'folder-limit').length, 1);
  assert.deepEqual(
    page.calls.filter(([kind]) => kind === 'createFolder'),
    [['createFolder', '纪录片']],
  );
  assert.deepEqual(
    page.calls.filter(([kind]) => kind === 'move'),
    [['move', 'BV2', '音乐']],
  );
});
