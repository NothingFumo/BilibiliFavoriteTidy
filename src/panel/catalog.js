// 收藏夹目录：类别 → 能接住这次移动的目标夹。
// 持有标题、计数、序号与 1000 上限；建夹只经注入的页面 UI 适配器。

import { resolveCategory } from '../shared/categories.js';

class CatalogError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = 'CatalogError';
    this.kind = kind;
  }
}

export function createFolderCatalog({
  readFolders,
  createFolder,
  limit = 1000,
  maxSeq = 20,
  warn = () => {},
} = {}) {
  let counts = new Map();
  let limitReached = false;

  async function refresh() {
    const folders = await readFolders();
    const seenTitles = new Set();
    const duplicates = new Set();
    const next = new Map();
    for (const folder of Array.isArray(folders) ? folders : []) {
      const title = folder?.title;
      if (seenTitles.has(title)) duplicates.add(title);
      seenTitles.add(title);
      next.set(title, Number(folder?.media_count ?? folder?.count ?? 0) || 0);
    }
    if (duplicates.size > 0) {
      warn(`收藏夹标题重复，按后者计数处理：${[...duplicates].join('、')}`);
    }
    counts = next;
    limitReached = false;
    return titles();
  }

  function titles() {
    return [...counts.keys()];
  }

  function countOf(title) {
    return counts.get(title) ?? 0;
  }

  function recordOutcome({ outcome, sourceTitle, targetTitle } = {}) {
    if (outcome === 'moved') {
      if (sourceTitle === targetTitle) return;
      if (sourceTitle && counts.has(sourceTitle)) {
        counts.set(sourceTitle, Math.max(0, countOf(sourceTitle) - 1));
      }
      if (targetTitle) counts.set(targetTitle, countOf(targetTitle) + 1);
      return;
    }
    if (outcome === 'already-absent' && sourceTitle && counts.has(sourceTitle)) {
      counts.set(sourceTitle, Math.max(0, countOf(sourceTitle) - 1));
    }
  }

  function snapshot() {
    return Object.fromEntries(counts);
  }

  function limitError(base) {
    return new CatalogError('limit', `收藏夹数量已达上限，无法为「${base}」新建收藏夹`);
  }

  async function ensure(title) {
    try {
      await createFolder(title);
    } catch (err) {
      if (err?.code === 'limit') {
        limitReached = true;
        throw new CatalogError('limit', `新建收藏夹「${title}」触发自建数量上限`);
      }
      throw new CatalogError('create-failed', `新建收藏夹「${title}」失败：${err?.message ?? err}`);
    }
    if (!counts.has(title)) counts.set(title, 0);
    return title;
  }

  async function sequence(base) {
    for (let seq = 1; seq <= maxSeq; seq += 1) {
      if (limitReached) throw limitError(base);
      const title = `${base}·${seq}`;
      if (counts.has(title)) {
        if (countOf(title) < limit) return { title, created: false, base, seq };
        continue;
      }
      await ensure(title);
      return { title, created: true, base, seq };
    }
    throw new CatalogError('exhausted', `「${base}」的序号夹已达上限`);
  }

  async function resolve(category) {
    const normalized = resolveCategory(category, titles());
    if (!normalized.category) {
      throw new CatalogError(
        normalized.match === 'ambiguous' ? 'ambiguous' : 'empty',
        `类别「${category ?? ''}」无法确定目标夹`,
      );
    }
    const base = normalized.category;

    if (!counts.has(base)) {
      if (limitReached) throw limitError(base);
      await ensure(base);
      return { title: base, created: true, base, seq: 0 };
    }
    if (countOf(base) < limit) return { title: base, created: false, base, seq: 0 };
    return sequence(base);
  }

  return { refresh, titles, snapshot, resolve, recordOutcome };
}
