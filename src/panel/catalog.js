// 收藏夹目录：类别 → 能接住这次移动的目标夹。
// 持有标题、计数、序号与 1000 上限；建夹只经注入的页面 UI 适配器。

import { resolveCategory } from '../shared/categories.js';

export class CatalogError extends Error {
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
} = {}) {
  let counts = new Map();

  async function refresh() {
    const folders = await readFolders();
    counts = new Map(
      (Array.isArray(folders) ? folders : []).map((folder) => [
        folder.title,
        Number(folder.media_count ?? folder.count ?? 0) || 0,
      ]),
    );
    return titles();
  }

  function titles() {
    return [...counts.keys()];
  }

  function countOf(title) {
    return counts.get(title) ?? 0;
  }

  function noteMoved(title, delta = 1) {
    counts.set(title, Math.max(0, countOf(title) + delta));
  }

  async function ensure(title) {
    let status;
    try {
      status = await createFolder(title);
    } catch (err) {
      throw new CatalogError('create-failed', `新建收藏夹「${title}」失败：${err?.message ?? err}`);
    }
    if (status === 'limit') {
      throw new CatalogError('limit', `新建收藏夹「${title}」触发自建数量上限`);
    }
    if (status === 'failed' || status === 'unknown') {
      throw new CatalogError('create-failed', `新建收藏夹「${title}」未确认成功`);
    }
    if (!counts.has(title)) counts.set(title, 0);
    return title;
  }

  async function sequence(base) {
    for (let seq = 1; seq <= maxSeq; seq += 1) {
      const title = `${base}·${seq}`;
      if (counts.has(title)) {
        if (countOf(title) < limit) return { title, created: false, base, seq };
        continue;
      }
      try {
        await ensure(title);
        return { title, created: true, base, seq };
      } catch (err) {
        if (err?.kind === 'limit') continue;
        throw err;
      }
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
      try {
        await ensure(base);
        return { title: base, created: true, base, seq: 0 };
      } catch (err) {
        if (err?.kind !== 'limit') throw err;
        return sequence(base);
      }
    }
    if (countOf(base) < limit) return { title: base, created: false, base, seq: 0 };
    return sequence(base);
  }

  return { refresh, titles, countOf, noteMoved, resolve };
}
