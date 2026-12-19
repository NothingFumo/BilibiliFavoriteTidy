import test from 'node:test';
import assert from 'node:assert/strict';
import { createFolderCatalog } from '../src/panel/catalog.js';
import { createTidyRunner } from '../src/panel/tidy-run.js';
import { createMemoryFavlistPage } from './helpers/memory-favpage.js';

function setup({
  pages,
  folders = [],
  classify,
  moveFailures = 0,
  alreadyAbsentKeys = [],
  openError = null,
  limitTitles = [],
} = {}) {
  const page = createMemoryFavlistPage({
    pages,
    folders,
    moveFailures,
    alreadyAbsentKeys,
    openError,
    limitTitles,
  });
  const catalog = createFolderCatalog({
    readFolders: async () => folders,
    createFolder: (title) => page.createFolder(title),
  });
  const events = [];
  const runner = createTidyRunner({
    page,
    catalog,
    classify: async (entries, titles, options) => {
      const result = await classify(entries, titles, options);
      return Array.isArray(result) ? { verdicts: result, warnings: [] } : result;
    },
    onEvent: (event) => events.push(event),
  });
  return { page, catalog, runner, folders, events };
}

test('模型判定被移动到现有收藏夹', async () => {
  const { page, runner } = setup({
    pages: [[
      { title: 'A', bvid: 'BV1', up: 'U1' },
      { title: 'B', bvid: 'BV2', up: 'U2' },
    ]],
    folders: [
      { title: '源夹', media_count: 5 },
      { title: '音乐', media_count: 0 },
    ],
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
  assert.deepEqual(result.folderCounts, { 源夹: 3, 音乐: 2 });
});

test('目标夹即源夹时留原地跳过，不调用页面移动且计数不变', async () => {
  const { page, runner } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [{ title: '源夹', media_count: 3 }],
    classify: async () => [{ category: '源夹', reason: '同类' }],
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.moved, 0);
  assert.equal(result.counts.skipped, 1);
  assert.equal(result.entries[0].outcome, 'skipped');
  assert.equal(result.entries[0].reason, '目标夹即源夹');
  assert.deepEqual(page.calls.filter(([kind]) => kind === 'move'), []);
  assert.deepEqual(result.folderCounts, { 源夹: 3 });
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

test('中止时分类请求被取消且不计 classify-failed 告警', async () => {
  let classifyStarted;
  let rejectClassify;
  const started = new Promise((resolve) => {
    classifyStarted = resolve;
  });
  const { runner } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: () => new Promise((_resolve, reject) => {
      rejectClassify = reject;
      classifyStarted();
    }),
  });

  const handle = runner.start({ source: { id: 1, title: '源夹' } });
  await started;
  handle.abort();
  rejectClassify(Object.assign(new Error('已中止'), { name: 'AbortError' }));
  const result = await handle.done;

  assert.equal(result.status, 'aborted');
  assert.equal(result.counts.moved, 0);
  assert.equal(result.warnings.some((warning) => warning.code === 'classify-failed'), false);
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

test('详情降级告警写入报告并在整理日志提示', async () => {
  const { runner, events } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: async () => ({
      verdicts: [{ category: '音乐', reason: '同歌手' }],
      warnings: [{
        code: 'enrich-view-failed',
        bvid: 'BV1',
        title: 'A',
        message: '详情获取失败：risk control (http 412)',
      }],
    }),
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.counts.moved, 1);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].code, 'enrich-view-failed');
  assert.ok(events.some((event) => event.type === 'log' && /详情获取失败/.test(event.text)));
});

test('同页多条失效视频都参与分类并全部移入普通类别', async () => {
  const { page, runner } = setup({
    pages: [[
      { title: '已失效视频', up: '', dead: true },
      { title: '已失效视频', up: '', dead: true },
      { title: '已失效视频', up: '', dead: true },
    ]],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: async (entries) => entries.map(() => ({ category: '音乐', reason: '按收藏时间' })),
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.moved, 3);
  assert.deepEqual(
    result.entries.map((item) => [item.dead, item.outcome, item.target]),
    [
      [true, 'moved', '音乐'],
      [true, 'moved', '音乐'],
      [true, 'moved', '音乐'],
    ],
  );
  assert.deepEqual(
    page.calls.filter(([kind]) => kind === 'createFolder'),
    [],
  );
});

test('失效视频无法归类时留原地且不会无限重试', async () => {
  const { page, runner } = setup({
    pages: [[
      { title: '已失效视频', up: '', dead: true },
      { title: '已失效视频', up: '', dead: true },
      { title: '已失效视频', up: '', dead: true },
    ]],
    folders: [{ title: '音乐', media_count: 0 }],
    classify: async (entries) => entries.map(() => ({ category: null, reason: '无信号' })),
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.skipped, 3);
  assert.equal(result.counts.moved, 0);
  assert.deepEqual(
    page.calls.filter(([kind]) => kind === 'move'),
    [],
  );
});

test('条目已不在源夹时记留地报告、只扣源夹且不增加目标计数', async () => {
  const { page, runner } = setup({
    pages: [[{ title: 'A', bvid: 'BV1', up: 'U1' }]],
    folders: [
      { title: '源夹', media_count: 1 },
      { title: '音乐', media_count: 0 },
    ],
    alreadyAbsentKeys: ['BV1'],
    classify: async () => [{ category: '音乐', reason: '同歌手' }],
  });

  const result = await runner.start({ source: { id: 1, title: '源夹' } }).done;

  assert.equal(result.status, 'completed');
  assert.equal(result.counts.moved, 0);
  assert.equal(result.counts.skipped, 1);
  assert.equal(result.counts.failed, 0);
  assert.equal(result.entries[0].outcome, 'skipped');
  assert.equal(result.entries[0].reason, '条目已不在源夹');
  assert.deepEqual(result.folderCounts, { 源夹: 0, 音乐: 0 });
  assert.equal(page.folders.find((folder) => folder.title === '音乐').media_count, 0);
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
