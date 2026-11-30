import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCategoryName, resolveCategory } from '../src/shared/categories.js';

test('精确命中保留收藏夹原标题', () => {
  assert.deepEqual(resolveCategory('编程', ['编程', '音乐']), {
    category: '编程',
    match: 'exact',
  });
});

test('去装饰后命中去掉前导序号与包裹符', () => {
  assert.equal(normalizeCategoryName('1. 编程'), '编程');
  assert.equal(normalizeCategoryName('2、音乐'), '音乐');
  assert.equal(normalizeCategoryName('【编程】'), '编程');
  assert.equal(normalizeCategoryName('（合集）音乐'), '（合集）音乐');
  assert.deepEqual(resolveCategory('1. 编程', ['编程']), {
    category: '编程',
    match: 'decorated',
  });
});

test('数字紧贴字母时不误剥', () => {
  assert.equal(normalizeCategoryName('3D建模'), '3D建模');
  assert.deepEqual(resolveCategory('3D建模', ['3D建模']), {
    category: '3D建模',
    match: 'exact',
  });
});

test('唯一互含采用现有收藏夹', () => {
  assert.deepEqual(resolveCategory('编程教程', ['编程', '音乐']), {
    category: '编程',
    match: 'containment',
  });
});

test('多个互含候选时判为歧义并返回 null', () => {
  assert.deepEqual(resolveCategory('前端', ['前端教程', '前端入门']), {
    category: null,
    match: 'ambiguous',
  });
});

test('无匹配时视为新类别', () => {
  assert.deepEqual(resolveCategory('纪录片', ['编程']), {
    category: '纪录片',
    match: 'new',
  });
});

test('空输入返回未匹配', () => {
  assert.deepEqual(resolveCategory('  ', ['编程']), { category: null, match: 'none' });
  assert.deepEqual(resolveCategory(null, ['编程']), { category: null, match: 'none' });
});
