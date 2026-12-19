import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntryIdentity } from '../src/panel/entry-identity.js';

test('有 bvid 时按 bvid 区分同名同 UP 的不同条目', () => {
  const identity = createEntryIdentity();
  assert.equal(identity.keyOf({ title: 'A', up: 'U1', bvid: 'BV1' }), 'BV1');
  assert.equal(identity.keyOf({ title: 'A', up: 'U1', bvid: 'BV2' }), 'BV2');
  assert.equal(identity.keyOf({ title: 'A', up: 'U1', bvid: 'BV1' }), 'BV1');
});

test('首次签发后 bvid 缺失不翻转 key', () => {
  const identity = createEntryIdentity();
  assert.equal(identity.keyOf({ title: 'A', up: 'U1', bvid: 'BV1' }), 'BV1');
  assert.equal(identity.keyOf({ title: 'A', up: 'U1' }), 'BV1');
  assert.equal(identity.keyOf({ title: 'A', up: 'U1', bvid: 'BV1' }), 'BV1');
});

test('无 bvid 首见用标题 UP 兜底，随后 bvid 出现沿用兜底 key', () => {
  const identity = createEntryIdentity();
  const fallback = identity.keyOf({ title: 'B', up: 'U2' });
  assert.equal(fallback, 't:B\u0000U2');
  assert.equal(identity.keyOf({ title: 'B', up: 'U2', bvid: 'BV3' }), fallback);
  assert.equal(identity.keyOf({ title: 'B', up: 'U2', bvid: 'BV4' }), 'BV4');
});

test('不同标题或 UP 签发不同 key', () => {
  const identity = createEntryIdentity();
  const a = identity.keyOf({ title: 'A', up: 'U1' });
  const b = identity.keyOf({ title: 'A', up: 'U2' });
  const c = identity.keyOf({ title: 'C', up: 'U1' });
  assert.notEqual(a, b);
  assert.notEqual(a, c);
});

test('reset 后开启新一轮身份映射', () => {
  const identity = createEntryIdentity();
  assert.equal(identity.keyOf({ title: 'A', up: 'U1' }), 't:A\u0000U1');
  identity.reset();
  assert.equal(identity.keyOf({ title: 'A', up: 'U1', bvid: 'BV1' }), 'BV1');
});
