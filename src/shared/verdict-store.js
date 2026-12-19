// 判定缓存：bvid → {category, reason, cachedAt, fingerprint}。
// 只保存「命中当时现有收藏夹」的判定；新类别不入缓存，避免用户删夹后被旧缓存重建。
// 指纹不匹配（提示词/端点/模型变化）或旧条目无指纹时视为未命中。
// 存储失败一律降级为未命中/不保存，缓存永远不是正确性依赖。

import { isExistingMatch, resolveCategory } from './categories.js';

const DEFAULT_KEY = 'verdictCache';
const DEFAULT_MAX_ENTRIES = 5000;

export function createVerdictStore({
  storage,
  key = DEFAULT_KEY,
  maxEntries = DEFAULT_MAX_ENTRIES,
  now = () => Date.now(),
  warn = () => {},
} = {}) {
  async function read() {
    try {
      const stored = await storage.get(key);
      return stored?.[key] && typeof stored[key] === 'object' ? stored[key] : {};
    } catch (err) {
      warn(`判定缓存读取失败，按未命中处理：${err?.message ?? err}`);
      return null;
    }
  }

  // 批量查询：一次读取存储，返回与输入等长的命中数组（未命中为 null）。
  // titles 是「判定产生当时」的收藏夹标题清单；fingerprint 不匹配时视为未命中。
  async function lookup(bvids, titles = [], fingerprint = '') {
    const list = Array.isArray(bvids) ? bvids : [];
    if (list.length === 0) return [];
    const cache = await read();
    const expected = typeof fingerprint === 'string' ? fingerprint : '';
    return list.map((bvid) => {
      if (!bvid || !cache) return null;
      const hit = cache[bvid];
      if (!hit || typeof hit.category !== 'string') return null;
      if (typeof hit.fingerprint !== 'string' || hit.fingerprint !== expected) return null;
      const resolved = resolveCategory(hit.category, titles);
      if (!isExistingMatch(resolved.match) || !resolved.category) return null;
      return {
        category: resolved.category,
        reason: typeof hit.reason === 'string' ? hit.reason : '',
        cachedAt: Number(hit.cachedAt) || 0,
      };
    });
  }

  async function record(entries, verdicts, titles = [], fingerprint = '') {
    const cache = await read();
    if (!cache) return;
    const timestamp = now();
    const itemFingerprint = typeof fingerprint === 'string' ? fingerprint : '';
    let changed = false;

    entries.forEach((entry, index) => {
      const verdict = verdicts[index];
      if (!entry?.bvid || !verdict || typeof verdict.category !== 'string') return;
      const resolved = resolveCategory(verdict.category, titles);
      if (!isExistingMatch(resolved.match) || !resolved.category) return;
      cache[entry.bvid] = {
        category: resolved.category,
        reason: typeof verdict.reason === 'string' ? verdict.reason : '',
        cachedAt: timestamp,
        fingerprint: itemFingerprint,
      };
      changed = true;
    });

    if (!changed) return;
    const keys = Object.keys(cache);
    if (keys.length > maxEntries) {
      keys
        .sort((a, b) => (Number(cache[a]?.cachedAt) || 0) - (Number(cache[b]?.cachedAt) || 0))
        .slice(0, keys.length - maxEntries)
        .forEach((k) => delete cache[k]);
    }

    try {
      await storage.set({ [key]: cache });
    } catch (err) {
      warn(`判定缓存写入失败，本轮不保存：${err?.message ?? err}`);
    }
  }

  return { lookup, record };
}
