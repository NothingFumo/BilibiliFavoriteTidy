// 面板组合根：只在这里出现 chrome.*、后台消息与适配器装配。

import { createChromeFavlistPage } from './favpage-adapter.js';
import { createFolderCatalog } from './catalog.js';
import { createTidyRunner } from './tidy-run.js';
import { loadConfig } from '../shared/config.js';

function send(message) {
  return chrome.runtime.sendMessage(message);
}

async function readFolders() {
  const response = await send({ type: 'listFolders' });
  if (!response?.ok) throw new Error(response?.error ?? '加载收藏夹失败');
  return response.folders;
}

function createDeps() {
  const page = createChromeFavlistPage({
    tabs: chrome.tabs,
    scripting: chrome.scripting,
  });

  const catalog = createFolderCatalog({
    readFolders,
    createFolder: (title) => page.createFolder(title),
  });

  const cache = {
    lookup: async (bvid, titles) => {
      const response = await send({ type: 'cachedVerdict', bvid, titles });
      return response?.ok ? response.hit : null;
    },
  };

  const classify = async (entries, titles, { customPrompt } = {}) => {
    const response = await send({ type: 'classify', entries, titles, customPrompt });
    if (!response?.ok) throw new Error(response?.error ?? '分类失败');
    return response.verdicts;
  };

  return { page, catalog, classify, cache };
}

export async function startTidyRun({ source, batchSize, customPrompt, onEvent }) {
  const config = await loadConfig();
  const runner = createTidyRunner({ ...createDeps(), onEvent });
  return runner.start({
    source,
    batchSize: batchSize ?? config.batchSize,
    customPrompt,
  });
}
