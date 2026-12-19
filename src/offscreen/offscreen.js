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

const activeClassifies = new Set();
let nextClassifyId = 0;

async function classify(entries, titles, { customPrompt } = {}) {
  nextClassifyId += 1;
  const requestId = `classify-${Date.now()}-${nextClassifyId}`;
  activeClassifies.add(requestId);
  try {
    const response = await send({ type: 'classify', entries, titles, customPrompt, requestId });
    if (!response?.ok) throw new Error(response?.error ?? '分类失败');
    return {
      verdicts: response.verdicts ?? [],
      warnings: Array.isArray(response.warnings) ? response.warnings : [],
    };
  } finally {
    activeClassifies.delete(requestId);
  }
}

function cancelActiveClassifies() {
  for (const requestId of activeClassifies) {
    Promise.resolve(send({ type: 'cancelClassify', requestId })).catch(() => {});
  }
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
  if (msg.type === 'TIDY_ABORT') cancelActiveClassifies();
  Promise.resolve(host.handleMessage(msg))
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
  return true;
});
