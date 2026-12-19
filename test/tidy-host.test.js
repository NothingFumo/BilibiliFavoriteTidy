import test from 'node:test';
import assert from 'node:assert/strict';
import { createTidyHost } from '../src/offscreen/tidy-host.js';

function setupHost() {
  const broadcasts = [];
  const handles = [];
  const createRunner = ({ onEvent }) => ({
    start(args) {
      let resolveDone;
      let rejectDone;
      const done = new Promise((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
      });
      const handle = {
        args,
        onEvent,
        done,
        calls: [],
        pause() {
          handle.calls.push('pause');
        },
        resume() {
          handle.calls.push('resume');
        },
        abort() {
          handle.calls.push('abort');
        },
        resolveDone,
        rejectDone,
      };
      handles.push(handle);
      return handle;
    },
  });
  const host = createTidyHost({ createRunner, broadcast: (message) => broadcasts.push(message) });
  return { host, broadcasts, handles };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('启动轮次后转发控制指令并广播带序号事件与报告', async () => {
  const { host, broadcasts, handles } = setupHost();

  const started = await host.handleMessage({
    type: 'TIDY_START',
    source: { id: 1, title: '源夹' },
    batchSize: 2,
    customPrompt: '规则',
  });
  assert.deepEqual(started, { ok: true });
  const handle = handles[0];
  assert.deepEqual(handle.args, {
    source: { id: 1, title: '源夹' },
    batchSize: 2,
    customPrompt: '规则',
  });

  handle.onEvent({ type: 'log', level: 'info', text: '开始' });
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].type, 'TIDY_HOST_MESSAGE');
  assert.equal(broadcasts[0].seq, 1);
  assert.equal(broadcasts[0].kind, 'event');
  assert.deepEqual(broadcasts[0].payload, { type: 'log', level: 'info', text: '开始' });

  assert.deepEqual(await host.handleMessage({ type: 'TIDY_PAUSE' }), { ok: true, paused: true });
  assert.deepEqual(await host.handleMessage({ type: 'TIDY_RESUME' }), { ok: true, paused: false });
  assert.deepEqual(await host.handleMessage({ type: 'TIDY_ABORT' }), { ok: true });
  assert.deepEqual(handle.calls, ['pause', 'resume', 'abort']);

  const report = { status: 'completed', counts: { moved: 1 } };
  handle.resolveDone(report);
  await handle.done;
  await flush();

  assert.equal(broadcasts.at(-1).kind, 'report');
  assert.deepEqual(broadcasts.at(-1).payload, report);

  const snapshot = await host.handleMessage({ type: 'TIDY_ATTACH' });
  assert.equal(snapshot.running, false);
  assert.equal(snapshot.paused, false);
  assert.equal(snapshot.seq, 2);
  assert.deepEqual(snapshot.messages.map((message) => message.seq), [1, 2]);
});

test('运行中拒绝并发启动，并保留暂停态供重连读取', async () => {
  const { host, handles } = setupHost();
  await host.handleMessage({ type: 'TIDY_START', source: { id: 1, title: '源夹' } });
  const second = await host.handleMessage({ type: 'TIDY_START', source: { id: 2, title: '另一夹' } });
  assert.deepEqual(second, { ok: false, error: '已有一轮整理在进行中' });
  assert.equal(handles.length, 1);

  await host.handleMessage({ type: 'TIDY_PAUSE' });
  const snapshot = await host.handleMessage({ type: 'TIDY_ATTACH' });
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.paused, true);
});

test('缺少源夹时拒绝启动，没有运行轮次时拒绝控制指令', async () => {
  const { host, handles } = setupHost();
  assert.deepEqual(await host.handleMessage({ type: 'TIDY_START' }), {
    ok: false,
    error: '缺少源夹信息',
  });
  assert.equal(handles.length, 0);
  assert.equal((await host.handleMessage({ type: 'TIDY_PAUSE' })).ok, false);
  assert.equal((await host.handleMessage({ type: 'TIDY_ABORT' })).ok, false);
});

test('轮次失败广播错误消息并恢复空闲态', async () => {
  const { host, broadcasts, handles } = setupHost();
  await host.handleMessage({ type: 'TIDY_START', source: { id: 1, title: '源夹' } });
  handles[0].rejectDone(new Error('未找到收藏夹页面'));
  await handles[0].done.catch(() => {});
  await flush();

  assert.equal(broadcasts.at(-1).kind, 'error');
  assert.equal(broadcasts.at(-1).payload, '未找到收藏夹页面');
  const snapshot = await host.handleMessage({ type: 'TIDY_ATTACH' });
  assert.equal(snapshot.running, false);
});

test('新一轮清空消息缓冲但 seq 继续递增', async () => {
  const { host, handles } = setupHost();
  await host.handleMessage({ type: 'TIDY_START', source: { id: 1, title: '源夹' } });
  handles[0].onEvent({ type: 'log', level: 'info', text: '第一轮' });
  handles[0].resolveDone({ status: 'completed' });
  await handles[0].done;
  await flush();

  const before = await host.handleMessage({ type: 'TIDY_ATTACH' });
  assert.equal(before.seq, 2);
  assert.equal(before.messages.length, 2);

  await host.handleMessage({ type: 'TIDY_START', source: { id: 1, title: '源夹' } });
  const snapshot = await host.handleMessage({ type: 'TIDY_ATTACH' });
  assert.equal(snapshot.seq, 2);
  assert.deepEqual(snapshot.messages, []);

  handles[1].onEvent({ type: 'log', level: 'ok', text: '第二轮' });
  const after = await host.handleMessage({ type: 'TIDY_ATTACH' });
  assert.deepEqual(after.messages.map((message) => message.seq), [3]);
});
