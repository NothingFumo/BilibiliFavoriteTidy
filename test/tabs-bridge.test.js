import test from 'node:test';
import assert from 'node:assert/strict';
import { createTabsBridge } from '../src/offscreen/tabs-bridge.js';

test('把 tabs/scripting 调用转发为携带方法名与参数的 tabsCall 消息', async () => {
  const calls = [];
  const bridge = createTabsBridge(async (message) => {
    calls.push(message);
    return { ok: true, result: 'ok' };
  });

  assert.equal(await bridge.tabs.query({ url: 'https://space.bilibili.com/*/favlist*' }), 'ok');
  assert.deepEqual(calls[0], {
    type: 'tabsCall',
    method: 'query',
    args: [{ url: 'https://space.bilibili.com/*/favlist*' }],
  });

  await bridge.tabs.sendMessage(7, { type: 'FAV_PING' });
  assert.deepEqual(calls[1], {
    type: 'tabsCall',
    method: 'sendMessage',
    args: [7, { type: 'FAV_PING' }],
  });

  await bridge.scripting.executeScript({ target: { tabId: 7 }, files: ['src/content/favpage.js'] });
  assert.equal(calls[2].method, 'executeScript');
  assert.deepEqual(calls[2].args, [{ target: { tabId: 7 }, files: ['src/content/favpage.js'] }]);
});

test('页面桥失败时抛出 service worker 返回的错误消息', async () => {
  const bridge = createTabsBridge(async () => ({
    ok: false,
    error: 'Frame with ID 7 was removed',
  }));
  await assert.rejects(
    bridge.tabs.sendMessage(7, { type: 'FAV_PING' }),
    /Frame with ID 7 was removed/,
  );
});
