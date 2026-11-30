import test from 'node:test';
import assert from 'node:assert/strict';
import { createFolderCatalog } from '../src/panel/catalog.js';

function setup({ folders = [], createResult = 'created', limit = 1000, limitFor = [] } = {}) {
  const created = [];
  let current = folders.map((f) => ({ ...f }));
  const catalog = createFolderCatalog({
    readFolders: async () => current.map((f) => ({ ...f })),
    createFolder: async (title) => {
      created.push(title);
      if (limitFor.includes(title)) return 'limit';
      if (createResult === 'limit') return 'limit';
      if (createResult === 'failed') return 'failed';
      current.push({ title, media_count: 0 });
      return 'created';
    },
    limit,
  });
  return { catalog, created, folders: () => current };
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

test('新建基础夹撞上限时改用序号夹', async () => {
  const { catalog, created } = setup({ folders: [], limitFor: ['纪录片'] });
  await catalog.refresh();
  const target = await catalog.resolve('纪录片');
  assert.equal(target.title, '纪录片·1');
  assert.deepEqual(created, ['纪录片', '纪录片·1']);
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

test('本地计数递增后触发容量切换', async () => {
  const { catalog, created } = setup({
    folders: [{ title: '编程', media_count: 999 }],
    limit: 1000,
  });
  await catalog.refresh();
  catalog.noteMoved('编程');
  const target = await catalog.resolve('编程');
  assert.equal(target.title, '编程·1');
  assert.deepEqual(created, ['编程·1']);
});
