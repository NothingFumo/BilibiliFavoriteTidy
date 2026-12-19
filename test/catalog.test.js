import test from 'node:test';
import assert from 'node:assert/strict';
import { createFolderCatalog } from '../src/panel/catalog.js';

function setup({
  folders = [],
  limit = 1000,
  limitFor = [],
  limitAll = false,
  failFor = [],
  warn,
} = {}) {
  const created = [];
  let current = folders.map((folder) => ({ ...folder }));
  const catalog = createFolderCatalog({
    readFolders: async () => current.map((folder) => ({ ...folder })),
    warn,
    createFolder: async (title) => {
      created.push(title);
      if (limitAll || limitFor.includes(title)) {
        const err = new Error(`收藏夹数量已达上限，无法新建「${title}」`);
        err.code = 'limit';
        throw err;
      }
      if (failFor.includes(title)) throw new Error('未找到新建收藏夹入口');
      if (current.some((folder) => folder.title === title)) return { created: false };
      current.push({ title, media_count: 0 });
      return { created: true };
    },
    limit,
  });
  return { catalog, created };
}

test('已有且未满的类别直接复用', async () => {
  const { catalog, created } = setup({ folders: [{ title: '编程', media_count: 10 }] });
  await catalog.refresh();
  assert.deepEqual(await catalog.resolve('编程'), {
    title: '编程',
    created: false,
    base: '编程',
    seq: 0,
  });
  assert.deepEqual(created, []);
});

test('类别不存在时新建基础夹', async () => {
  const { catalog, created } = setup({ folders: [] });
  await catalog.refresh();
  const target = await catalog.resolve('纪录片');
  assert.equal(target.title, '纪录片');
  assert.equal(target.created, true);
  assert.deepEqual(created, ['纪录片']);
});

test('基础夹满 1000 条时创建序号夹', async () => {
  const { catalog, created } = setup({ folders: [{ title: '编程', media_count: 1000 }] });
  await catalog.refresh();
  const target = await catalog.resolve('编程');
  assert.equal(target.title, '编程·1');
  assert.equal(target.created, true);
  assert.equal(target.seq, 1);
  assert.deepEqual(created, ['编程·1']);
});

test('已有序号夹未满时优先复用', async () => {
  const { catalog, created } = setup({
    folders: [
      { title: '编程', media_count: 1000 },
      { title: '编程·1', media_count: 3 },
    ],
  });
  await catalog.refresh();
  const target = await catalog.resolve('编程');
  assert.equal(target.title, '编程·1');
  assert.equal(target.created, false);
  assert.deepEqual(created, []);
});

test('新建基础夹撞上限时直接失败，不再尝试序号夹', async () => {
  const { catalog, created } = setup({ folders: [], limitFor: ['纪录片'] });
  await catalog.refresh();
  await assert.rejects(catalog.resolve('纪录片'), (err) => err.kind === 'limit');
  assert.deepEqual(created, ['纪录片']);
});

test('类别归一化后命中现有收藏夹', async () => {
  const { catalog } = setup({ folders: [{ title: '编程', media_count: 0 }] });
  await catalog.refresh();
  const target = await catalog.resolve('1. 编程');
  assert.equal(target.title, '编程');
});

test('歧义类别不建夹', async () => {
  const { catalog, created } = setup({
    folders: [
      { title: '前端教程', media_count: 0 },
      { title: '前端入门', media_count: 0 },
    ],
  });
  await catalog.refresh();
  await assert.rejects(
    catalog.resolve('前端'),
    (err) => err.kind === 'ambiguous',
  );
  assert.deepEqual(created, []);
});

test('移动成功同时扣减源夹并增加目标夹，快照包含新建夹', async () => {
  const { catalog } = setup({
    folders: [
      { title: '源夹', media_count: 5 },
      { title: '音乐', media_count: 2 },
    ],
  });
  await catalog.refresh();
  catalog.recordOutcome({ outcome: 'moved', sourceTitle: '源夹', targetTitle: '音乐' });
  assert.deepEqual(catalog.snapshot(), { 源夹: 4, 音乐: 3 });

  await catalog.resolve('编程');
  catalog.recordOutcome({ outcome: 'moved', sourceTitle: '源夹', targetTitle: '编程' });
  assert.deepEqual(catalog.snapshot(), { 源夹: 3, 音乐: 3, 编程: 1 });
});

test('条目已离源时只扣减源夹计数，目标夹不变', async () => {
  const { catalog } = setup({
    folders: [
      { title: '源夹', media_count: 5 },
      { title: '音乐', media_count: 2 },
    ],
  });
  await catalog.refresh();
  catalog.recordOutcome({ outcome: 'already-absent', sourceTitle: '源夹', targetTitle: '音乐' });
  assert.deepEqual(catalog.snapshot(), { 源夹: 4, 音乐: 2 });
});

test('目标夹即源夹时计数净变化为零', async () => {
  const { catalog } = setup({ folders: [{ title: '源夹', media_count: 5 }] });
  await catalog.refresh();
  catalog.recordOutcome({ outcome: 'moved', sourceTitle: '源夹', targetTitle: '源夹' });
  assert.deepEqual(catalog.snapshot(), { 源夹: 5 });
});

test('本地计数递增后触发容量切换', async () => {
  const { catalog, created } = setup({
    folders: [{ title: '编程', media_count: 999 }],
    limit: 1000,
  });
  await catalog.refresh();
  catalog.recordOutcome({ outcome: 'moved', sourceTitle: '源夹', targetTitle: '编程' });
  const target = await catalog.resolve('编程');
  assert.equal(target.title, '编程·1');
  assert.deepEqual(created, ['编程·1']);
});

test('触达收藏夹总数上限后不再尝试建夹，现有夹仍可复用', async () => {
  const { catalog, created } = setup({
    folders: [{ title: '编程', media_count: 2 }],
    limitFor: ['纪录片'],
  });
  await catalog.refresh();
  await assert.rejects(catalog.resolve('纪录片'), (err) => err.kind === 'limit');
  const reused = await catalog.resolve('编程');
  assert.equal(reused.title, '编程');
  assert.equal(reused.created, false);
  await assert.rejects(catalog.resolve('音乐'), (err) => err.kind === 'limit');
  assert.deepEqual(created, ['纪录片']);
});

test('刷新遇到重复标题时告警并按后者计数', async () => {
  const warnings = [];
  const { catalog } = setup({
    folders: [
      { title: '编程', media_count: 500 },
      { title: '编程', media_count: 1000 },
    ],
    warn: (message) => warnings.push(message),
  });
  await catalog.refresh();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /编程/);
  const target = await catalog.resolve('编程');
  assert.equal(target.title, '编程·1');
});

test('建夹失败映射为 create-failed 并带上页面错误', async () => {
  const { catalog } = setup({ folders: [], failFor: ['纪录片'] });
  await catalog.refresh();
  await assert.rejects(
    catalog.resolve('纪录片'),
    (err) => err.kind === 'create-failed' && /未找到新建收藏夹入口/.test(err.message),
  );
});
