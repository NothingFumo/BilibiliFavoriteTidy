import test from 'node:test';
import assert from 'node:assert/strict';
import { createChromeFavlistPage } from '../src/panel/favpage-adapter.js';

function createFakePage({ items }) {
  const url = 'https://space.bilibili.com/123/favlist?fid=7&ftype=create';
  let cards = items.map((item) => ({ ...item }));
  let clock = 0;
  const calls = [];

  const tabs = {
    async query() {
      return [{ id: 1, url }];
    },
    async get() {
      return { id: 1, url };
    },
    async update() {
      calls.push({ type: 'tabs.update' });
      return {};
    },
    async sendMessage(_tabId, msg) {
      calls.push(msg);
      if (msg.type === 'FAV_PING') return { ok: true, url };
      if (msg.type === 'FAV_SNAPSHOT') {
        return {
          ok: true,
          url,
          sort: '最近收藏',
          page: 1,
          items: cards.map(({ title, bvid, up }) => ({ title, bvid, up })),
          hasMore: false,
        };
      }
      if (msg.type === 'FAV_CLICK_MOVE') {
        const hasBvid = typeof msg.bvid === 'string' && msg.bvid.startsWith('BV');
        const index = cards.findIndex((item) => {
          if (hasBvid) return item.bvid === msg.bvid;
          return item.title === msg.title && (msg.up == null || item.up === msg.up);
        });
        if (index < 0) return { ok: false, error: `页面上找不到条目「${msg.title}」` };
        const [removed] = cards.splice(index, 1);
        return { ok: true, title: removed.title };
      }
      if (msg.type === 'FAV_CLICK_SORT') return { ok: true };
      return { ok: false, error: `未知指令 ${msg.type}` };
    },
  };

  const scripting = {
    async executeScript() {
      calls.push({ type: 'scripting.executeScript' });
    },
  };

  const page = createChromeFavlistPage({
    tabs,
    scripting,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    pollMs: 100,
    moveTimeoutMs: 800,
  });

  return { page, calls, cards: () => cards };
}

test('move 携带 bvid 并移动同名条目中的正确卡片', async () => {
  const fake = createFakePage({
    items: [
      { title: '同名标题', bvid: 'BV1', up: 'UP1' },
      { title: '同名标题', bvid: 'BV2', up: 'UP1' },
    ],
  });
  await fake.page.open({ id: 7, title: '源夹' });

  const result = await fake.page.move('BV2', '音乐');

  assert.equal(result, 'moved');
  const sent = fake.calls.find((msg) => msg.type === 'FAV_CLICK_MOVE');
  assert.deepEqual(sent, {
    type: 'FAV_CLICK_MOVE',
    bvid: 'BV2',
    title: '同名标题',
    up: 'UP1',
    targetFolder: '音乐',
  });
  assert.deepEqual(fake.cards().map((card) => card.bvid), ['BV1']);
});

test('同身份多条失效条目每次只移动一张并按数量减少确认', async () => {
  const dead = { title: '已失效视频', bvid: '', up: '' };
  const fake = createFakePage({ items: [dead, dead, dead] });
  await fake.page.open({ id: 7, title: '源夹' });

  const snapshot = await fake.page.snapshot();
  const keys = snapshot.entries.map((entry) => entry.key);
  assert.equal(new Set(keys).size, 1);
  const [key] = keys;

  assert.equal(await fake.page.move(key, '音乐'), 'moved');
  assert.equal(fake.calls.filter((msg) => msg.type === 'FAV_CLICK_MOVE').length, 1);
  assert.equal(fake.cards().length, 2);

  assert.equal(await fake.page.move(key, '音乐'), 'moved');
  assert.equal(fake.calls.filter((msg) => msg.type === 'FAV_CLICK_MOVE').length, 2);
  assert.equal(fake.cards().length, 1);
});
