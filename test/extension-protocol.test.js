import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCancelClassifyMessage,
  buildClassifyMessage,
  buildEnsureHostMessage,
  buildHostControl,
  buildHostFrame,
  buildListFoldersMessage,
  buildPageBridgeMessage,
  createBackgroundRouter,
  createClassifyRequester,
  createClassifyResponder,
  createHostRouter,
  pageBridgeTarget,
  parseCancelClassifyMessage,
  parseClassifyMessage,
  parseHostControl,
  parseHostFrame,
  parsePageBridgeMessage,
} from '../src/shared/extension-protocol.js';

test('宿主控制消息构造与参数校验集中在协议 module', () => {
  assert.deepEqual(buildHostControl('attach'), { type: 'TIDY_ATTACH' });
  assert.deepEqual(
    buildHostControl('start', {
      source: { id: 1, title: '源夹' },
      batchSize: '2',
      customPrompt: '规则',
    }),
    {
      type: 'TIDY_START',
      source: { id: 1, title: '源夹' },
      batchSize: 2,
      customPrompt: '规则',
    },
  );
  assert.throws(() => buildHostControl('start', {}), /缺少源夹信息/);
  assert.throws(() => buildHostControl('unknown'), /未知宿主控制动作/);

  assert.deepEqual(
    parseHostControl({ type: 'TIDY_START', source: { id: 1, title: '源夹' }, batchSize: 3 }),
    {
      action: 'start',
      payload: { source: { id: 1, title: '源夹' }, batchSize: 3, customPrompt: '' },
    },
  );
  assert.equal(parseHostControl({ type: 'listFolders' }), null);
  assert.throws(
    () => parseHostControl({ type: 'TIDY_START', source: { id: 1 }, batchSize: 0 }),
    /batchSize/,
  );
});

test('宿主路由器分派控制消息并在中止前触发取消回调', async () => {
  const calls = [];
  const host = {
    start: async (payload) => {
      calls.push(['start', payload]);
      return { ok: true };
    },
    attach: async () => {
      calls.push(['attach']);
      return { running: false };
    },
    pause: async () => {
      calls.push(['pause']);
      return { ok: true };
    },
    resume: async () => {
      calls.push(['resume']);
      return { ok: true };
    },
    abort: async () => {
      calls.push(['abort']);
      return { ok: true };
    },
  };
  const router = createHostRouter(host, { onAbort: () => calls.push(['cancel']) });

  assert.equal(router.handles({ type: 'TIDY_START' }), true);
  assert.equal(router.handles({ type: 'listFolders' }), false);
  assert.equal(await router.dispatch({ type: 'listFolders' }), undefined);

  const started = await router.dispatch({
    type: 'TIDY_START',
    source: { id: 1, title: '源夹' },
    batchSize: '2',
    customPrompt: '规则',
  });
  assert.deepEqual(started, { ok: true });
  assert.deepEqual(calls.shift(), [
    'start',
    { source: { id: 1, title: '源夹' }, batchSize: 2, customPrompt: '规则' },
  ]);

  await router.dispatch({ type: 'TIDY_ATTACH' });
  await router.dispatch({ type: 'TIDY_PAUSE' });
  await router.dispatch({ type: 'TIDY_RESUME' });
  assert.deepEqual(await router.dispatch({ type: 'TIDY_START' }), {
    ok: false,
    error: '缺少源夹信息',
  });
  await router.dispatch({ type: 'TIDY_ABORT' });
  assert.deepEqual(calls, [['attach'], ['pause'], ['resume'], ['cancel'], ['abort']]);
});

test('宿主消息帧构造与解析校验 seq 与类型', () => {
  const frame = buildHostFrame(3, 'report', { status: 'completed' });
  assert.deepEqual(frame, {
    type: 'TIDY_HOST_MESSAGE',
    seq: 3,
    kind: 'report',
    payload: { status: 'completed' },
  });
  assert.deepEqual(parseHostFrame(frame), {
    seq: 3,
    kind: 'report',
    payload: { status: 'completed' },
  });
  assert.equal(parseHostFrame({ type: 'TIDY_HOST_MESSAGE', seq: '3' }), null);
  assert.equal(parseHostFrame({ type: 'other', seq: 1 }), null);
  assert.throws(() => buildHostFrame('3', 'report', {}), /seq/);
});

test('后台路由器只分派已注册消息', async () => {
  const seen = [];
  const router = createBackgroundRouter({
    listFolders: async () => {
      seen.push('listFolders');
      return { ok: true };
    },
    ensureHost: async () => {
      seen.push('ensureTidyHost');
      return { ok: true };
    },
    classify: async (msg) => {
      seen.push(['classify', msg.requestId]);
      return { ok: true };
    },
    cancelClassify: async (msg) => {
      seen.push(['cancelClassify', msg.requestId]);
      return { ok: true, cancelled: true };
    },
    tabsCall: async (msg) => {
      seen.push(['tabsCall', msg.method]);
      return { ok: true };
    },
  });

  assert.equal(router.handles({ type: 'TIDY_START' }), false);
  assert.equal(router.dispatch({ type: 'TIDY_START' }), undefined);
  assert.deepEqual(await router.dispatch(buildListFoldersMessage()), { ok: true });
  assert.deepEqual(await router.dispatch(buildEnsureHostMessage()), { ok: true });
  await router.dispatch({ type: 'classify', requestId: 'r1' });
  await router.dispatch(buildCancelClassifyMessage('r1'));
  await router.dispatch(buildPageBridgeMessage('get', [7]));
  assert.deepEqual(seen, [
    'listFolders',
    'ensureTidyHost',
    ['classify', 'r1'],
    ['cancelClassify', 'r1'],
    ['tabsCall', 'get'],
  ]);
});

test('页面桥方法白名单与目标归属集中在协议 module', () => {
  assert.deepEqual(buildPageBridgeMessage('query', [{}]), {
    type: 'tabsCall',
    method: 'query',
    args: [{}],
  });
  assert.throws(() => buildPageBridgeMessage('remove', []), /未知页面桥方法/);
  assert.throws(() => buildPageBridgeMessage('query', 'bad'), /参数必须是数组/);
  assert.deepEqual(
    parsePageBridgeMessage({ type: 'tabsCall', method: 'executeScript', args: [{}] }),
    { method: 'executeScript', args: [{}], target: 'scripting' },
  );
  assert.equal(
    parsePageBridgeMessage({ type: 'tabsCall', method: 'sendMessage', args: [7, {}] }).target,
    'tabs',
  );
  assert.equal(pageBridgeTarget('update'), 'tabs');
  assert.throws(
    () => parsePageBridgeMessage({ type: 'other', method: 'query', args: [] }),
    /消息类型无效/,
  );
  assert.throws(() => pageBridgeTarget('nope'), /未知页面桥方法/);
});

test('分类 requester 与 responder 完成请求并回传结果', async () => {
  const sent = [];
  const responder = createClassifyResponder({
    classify: async (entries, titles, { customPrompt, signal }) => {
      assert.deepEqual(entries, [{ title: 'A' }]);
      assert.deepEqual(titles, ['音乐']);
      assert.equal(customPrompt, '规则');
      assert.equal(signal.aborted, false);
      return {
        verdicts: [{ category: '音乐', reason: '同歌手' }],
        warnings: [{ code: 'x' }],
      };
    },
  });
  const requester = createClassifyRequester({
    now: () => 100,
    send: async (msg) => {
      sent.push(msg);
      return responder.handleClassify(msg);
    },
  });

  const result = await requester.classify([{ title: 'A' }], ['音乐'], { customPrompt: '规则' });

  assert.equal(sent[0].type, 'classify');
  assert.equal(sent[0].requestId, 'classify-100-1');
  assert.deepEqual(result, {
    verdicts: [{ category: '音乐', reason: '同歌手' }],
    warnings: [{ code: 'x' }],
  });
});

test('分类 requester 在 cancelAll 时为在途请求发送取消消息', async () => {
  const sent = [];
  let resolveClassify;
  const requester = createClassifyRequester({
    now: () => 200,
    send: (msg) => {
      sent.push(msg);
      if (msg.type === 'classify') {
        return new Promise((resolve) => {
          resolveClassify = resolve;
        });
      }
      return Promise.resolve({ ok: true });
    },
  });

  const pending = requester.classify([{ title: 'A' }], ['音乐']);
  assert.equal(sent[0].type, 'classify');
  assert.equal(sent[0].requestId, 'classify-200-1');

  requester.cancelAll();
  assert.deepEqual(sent[1], { type: 'cancelClassify', requestId: 'classify-200-1' });

  resolveClassify({
    ok: true,
    verdicts: [{ category: '音乐', reason: '' }],
    warnings: [],
  });
  assert.deepEqual(await pending, {
    verdicts: [{ category: '音乐', reason: '' }],
    warnings: [],
  });
  requester.cancelAll();
  assert.equal(sent.length, 2);
});

test('分类 responder 收到取消消息只中止对应的请求信号', async () => {
  const signals = [];
  const resolvers = [];
  const responder = createClassifyResponder({
    classify: (_entries, _titles, { signal }) =>
      new Promise((resolve, reject) => {
        signals.push(signal);
        resolvers.push(resolve);
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });

  const first = responder.handleClassify(
    buildClassifyMessage({
      entries: [{ title: 'A' }],
      titles: ['音乐'],
      requestId: 'r1',
    }),
  );
  const second = responder.handleClassify(
    buildClassifyMessage({
      entries: [{ title: 'B' }],
      titles: ['音乐'],
      requestId: 'r2',
    }),
  );
  assert.equal(signals.length, 2);
  const firstRejection = assert.rejects(first, /aborted/);

  assert.deepEqual(
    await responder.handleCancel(buildCancelClassifyMessage('r1')),
    { ok: true, cancelled: true },
  );
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  await firstRejection;
  assert.deepEqual(
    await responder.handleCancel(buildCancelClassifyMessage('r1')),
    { ok: true, cancelled: false },
  );

  resolvers[1]({ verdicts: [{ category: '音乐', reason: '' }], warnings: [] });
  assert.deepEqual(await second, {
    ok: true,
    verdicts: [{ category: '音乐', reason: '' }],
    warnings: [],
  });
});

test('分类协议校验请求与取消消息并拒绝失败响应', async () => {
  assert.throws(
    () => buildClassifyMessage({ entries: 'bad', titles: [], requestId: 'r' }),
    /entries/,
  );
  assert.throws(
    () => buildClassifyMessage({ entries: [], titles: [], requestId: '' }),
    /requestId/,
  );
  assert.throws(() => parseClassifyMessage({ type: 'other' }), /消息类型无效/);
  assert.throws(() => parseCancelClassifyMessage({ type: 'cancelClassify' }), /requestId/);

  const requester = createClassifyRequester({
    send: async () => ({ ok: false, error: '分类失败' }),
  });
  await assert.rejects(requester.classify([], []), /分类失败/);
});
