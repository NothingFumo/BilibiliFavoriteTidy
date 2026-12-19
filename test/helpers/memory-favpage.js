// 内存收藏页：与生产适配器同形，供轮次测试驱动，不碰 chrome 与 DOM。

import { createEntryIdentity } from '../../src/panel/entry-identity.js';

export function createMemoryFavlistPage({
  pages = [[]],
  folders = [],
  moveFailures = 0,
  alreadyAbsentKeys = [],
  limitTitles = [],
  openError = null,
} = {}) {
  let pageIndex = 0;
  let failures = moveFailures;
  const calls = [];
  const identity = createEntryIdentity();

  const keyOf = (entry) => entry.key ?? identity.keyOf(entry);

  return {
    calls,
    folders,
    async open(source) {
      calls.push(['open', source]);
      if (openError) throw openError;
      pageIndex = 0;
      identity.reset();
    },
    async snapshot() {
      const list = pages[pageIndex] ?? [];
      return {
        entries: list.map((entry) => ({ ...entry, key: keyOf(entry) })),
        hasMore: pageIndex < pages.length - 1,
      };
    },
    async nextPage() {
      if (pageIndex >= pages.length - 1) return false;
      pageIndex += 1;
      calls.push(['nextPage', pageIndex]);
      return true;
    },
    async move(key, target) {
      calls.push(['move', key, target]);
      if (failures > 0) {
        failures -= 1;
        return 'failed';
      }
      if (alreadyAbsentKeys.includes(key)) return 'already-absent';
      const list = pages[pageIndex] ?? [];
      const index = list.findIndex((entry) => keyOf(entry) === key);
      if (index < 0) return 'already-absent';
      list.splice(index, 1);
      return 'moved';
    },
    async createFolder(title) {
      calls.push(['createFolder', title]);
      if (limitTitles.includes(title)) {
        const err = new Error(`收藏夹数量已达上限，无法新建「${title}」`);
        err.code = 'limit';
        throw err;
      }
      if (folders.some((folder) => folder.title === title)) return { created: false };
      folders.push({ title, media_count: 0 });
      return { created: true };
    },
  };
}
