// offscreen 宿主：用 runtime 消息装配一轮整理，页面操作经 tabs-bridge 转给 service worker。

import { createChromeFavlistPage } from '../panel/favpage-adapter.js';
import { createFolderCatalog } from '../panel/catalog.js';
import { createTidyRunner } from '../panel/tidy-run.js';
import { createTidyHost } from './tidy-host.js';
import { createTabsBridge } from './tabs-bridge.js';

function send(message) {
  return chrome.runtime.sendMessage(message);
}

async function readFolders() {
  const response = await send({ type: 'listFolders' });
  if (!response?.ok) throw new Error(response?.error ?? '加载收藏夹失败');
  return response.folders;
}

async function classify(entries, titles, { customPrompt } = {}) {
  const response = await send({ type: 'classify', entries, titles, customPrompt });
  if (!response?.ok) throw new Error(response?.error ?? '分类失败');
  return {
    verdicts: response.verdicts ?? [],
    warnings: Array.isArray(response.warnings) ? response.warnings : [],
  };
}

function createRunner({ onEvent }) {
  const { tabs, scripting } = createTabsBridge(send);
  const page = createChromeFavlistPage({ tabs, scripting });
  const catalog = createFolderCatalog({
    readFolders,
    createFolder: (title) => page.createFolder(title),
  });
  return createTidyRunner({ page, catalog, classify, onEvent });
}

const host = createTidyHost({
  createRunner,
  broadcast: (message) => {
    Promise.resolve(send(message)).catch(() => {});
  },
});

const CONTROL_TYPES = new Set([
  'TIDY_START',
  'TIDY_ATTACH',
  'TIDY_PAUSE',
  'TIDY_RESUME',
  'TIDY_ABORT',
]);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!CONTROL_TYPES.has(msg?.type)) return false;
  Promise.resolve(host.handleMessage(msg))
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
  return true;
});
