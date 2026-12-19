import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelModel, formatDuration } from '../src/panel/panel-model.js';

function selectedModel() {
  const model = createPanelModel();
  model.loadFolders([
    { id: 1, title: '源夹', media_count: 5 },
    { id: 2, title: '音乐', media_count: 2 },
  ]);
  model.selectSource(1);
  return model;
}

test('加载收藏夹后按 id 选择源夹并判断能否开始', () => {
  const model = createPanelModel();
  assert.equal(model.canStart(), false);
  model.loadFolders([
    { id: 1, title: '源夹', media_count: 5 },
    { id: 2, title: '音乐', media_count: 2 },
  ]);
  assert.equal(model.canStart(), false);
  assert.equal(model.selectSource(2), true);
  assert.deepEqual(model.getSource(), { id: 2, title: '音乐', count: 2 });
  assert.equal(model.canStart(), true);
  assert.equal(model.selectSource(99), false);
});

test('开始整理重置日志、报告与进度并进入运行态', () => {
  const model = selectedModel();
  model.addLog('info', '旧日志');
  assert.equal(model.beginRun(), true);
  const state = model.getState();
  assert.equal(state.run.active, true);
  assert.equal(state.run.paused, false);
  assert.deepEqual(state.logs, []);
  assert.equal(state.report, null);
  assert.equal(state.progress, null);
  assert.match(state.statusText, /开始整理「源夹」/);
  assert.equal(model.beginRun(), false);
  assert.equal(model.canStart(), false);
});

test('暂停切换与中止请求写入日志并更新运行态', () => {
  const model = selectedModel();
  model.beginRun();
  assert.equal(model.togglePause(), true);
  assert.equal(model.getState().run.paused, true);
  assert.match(model.getState().logs.at(-1).text, /暂停/);
  assert.equal(model.togglePause(), false);
  assert.match(model.getState().logs.at(-1).text, /继续/);
  assert.equal(model.requestStop(), true);
  assert.equal(model.requestStop(), false);
  assert.equal(model.getState().run.stopRequested, true);
  assert.match(model.getState().logs.at(-1).text, /请求中止/);
});

test('事件追加日志并更新进度', () => {
  const model = selectedModel();
  model.beginRun();
  model.applyEvent({ type: 'log', level: 'ok', text: '✓ A → 音乐' });
  model.applyEvent({ type: 'progress', done: 2, elapsedMs: 65_000 });
  const state = model.getState();
  assert.deepEqual(state.logs, [{ level: 'ok', text: '✓ A → 音乐' }]);
  assert.deepEqual(state.progress, { done: 2, elapsedMs: 65_000 });
  assert.equal(formatDuration(65_000), '1分5秒');
});

test('应用完成报告更新源夹与目标夹计数并切入报告视图', () => {
  const model = selectedModel();
  model.beginRun();
  model.applyReport({
    status: 'completed',
    source: { id: 1, title: '源夹' },
    counts: { seen: 2, moved: 2, skipped: 0, failed: 0 },
    folderMoves: {
      sourceId: 1,
      sourceTitle: '源夹',
      movedOut: 2,
      targets: { 音乐: 1, 编程: 1 },
    },
    foldersCreated: ['编程'],
    entries: [
      { title: 'A', outcome: 'moved', target: '音乐' },
      { title: 'B', outcome: 'moved', target: '编程' },
    ],
    elapsedMs: 3000,
  });

  const state = model.getState();
  assert.equal(state.view, 'report');
  assert.equal(state.run.active, false);
  assert.equal(state.progress, null);
  assert.equal(state.statusText, '完成：移动 2 / 失败 0 / 留原地 0 · 共 2 条 · 耗时 3秒');
  const byTitle = Object.fromEntries(state.folders.map((folder) => [folder.title, folder]));
  assert.equal(byTitle['源夹'].count, 3);
  assert.equal(byTitle['音乐'].count, 3);
  assert.deepEqual(byTitle['编程'], { id: null, title: '编程', count: 1, created: true });
});

test('本轮新建但未移动的收藏夹也作为不可选合成行加入列表', () => {
  const model = selectedModel();
  model.beginRun();
  model.applyReport({
    status: 'interrupted',
    error: '页面断线',
    source: { id: 1, title: '源夹' },
    counts: { seen: 0, moved: 0, skipped: 0, failed: 0 },
    folderMoves: { sourceId: 1, sourceTitle: '源夹', movedOut: 0, targets: {} },
    foldersCreated: ['科普·1'],
    entries: [],
    elapsedMs: 1500,
  });
  const state = model.getState();
  assert.equal(state.statusText, '已中断：处理 0 条，耗时 2秒（页面断线）');
  const created = state.folders.find((folder) => folder.title === '科普·1');
  assert.deepEqual(created, { id: null, title: '科普·1', count: 0, created: true });
  assert.equal(model.selectSource(null), false);
});

test('中止报告状态文案与返回选择视图', () => {
  const model = selectedModel();
  model.beginRun();
  model.applyReport({
    status: 'aborted',
    source: { id: 1, title: '源夹' },
    counts: { seen: 1, moved: 1, skipped: 0, failed: 0 },
    folderMoves: { sourceId: 1, sourceTitle: '源夹', movedOut: 1, targets: { 音乐: 1 } },
    foldersCreated: [],
    entries: [{ title: 'A', outcome: 'moved', target: '音乐' }],
    elapsedMs: 0,
  });
  assert.equal(model.getState().statusText, '已中止：处理 1 条，耗时 0秒');
  model.goSelect();
  assert.equal(model.getState().view, 'select');
  assert.equal(model.getState().report.status, 'aborted');
});

test('重连时同步运行与暂停状态，结束后清空过期运行态', () => {
  const model = selectedModel();
  model.syncRun({ running: true, paused: true });
  assert.equal(model.getState().run.active, true);
  assert.equal(model.getState().run.paused, true);
  assert.equal(model.getState().view, 'select');
  model.syncRun({ running: false, paused: false });
  assert.equal(model.getState().run.active, false);
});

test('失败时重置运行态并记录错误日志', () => {
  const model = selectedModel();
  model.beginRun();
  model.failRun('未找到收藏夹页面');
  const state = model.getState();
  assert.equal(state.run.active, false);
  assert.equal(state.statusText, '失败：未找到收藏夹页面');
  assert.deepEqual(state.logs.at(-1), { level: 'fail', text: '✗ 未找到收藏夹页面' });
  assert.equal(model.canStart(), true);
});
