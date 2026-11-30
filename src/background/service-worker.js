// Service worker: 短调用路由。一轮整理的编排在侧边栏，这里只做单次读写。

import { readAccount, enrichEntries } from './bilibili-reads.js';
import { createClassifier } from './classifier.js';
import { loadConfig } from '../shared/config.js';
import { createLlmTransport } from '../shared/llm-transport.js';
import { createVerdictStore } from '../shared/verdict-store.js';
import { resolveCategory } from '../shared/categories.js';

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('setPanelBehavior failed:', err));

const transport = createLlmTransport();
const classifier = createClassifier({ transport, loadConfig, enrichEntries });
const verdictStore = createVerdictStore({
  storage: chrome.storage.local,
  resolveCategory,
  warn: (message) => console.warn(message),
});

const handlers = {
  listFolders: async () => {
    const { mid, folders } = await readAccount();
    return { ok: true, mid, folders };
  },
  classify: async (msg) => {
    const titles = Array.isArray(msg.titles) ? msg.titles : [];
    const verdicts = await classifier.classify(msg.entries, titles, {
      customPrompt: msg.customPrompt,
    });
    await verdictStore.record(msg.entries, verdicts, titles);
    return { ok: true, verdicts };
  },
  cachedVerdict: async (msg) => ({
    ok: true,
    hit: await verdictStore.lookup(msg.bvid, Array.isArray(msg.titles) ? msg.titles : []),
  }),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve(handler(msg))
    .catch((err) => ({ ok: false, error: String(err?.message ?? err) }))
    .then(sendResponse);
  return true;
});
