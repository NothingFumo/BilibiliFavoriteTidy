// Service worker: 短调用路由。一轮整理的编排在侧边栏，这里只做单次读写。

import { readAccount, enrichEntries } from './bilibili-reads.js';
import { createClassifier } from './classifier.js';
import { loadConfig } from '../shared/config.js';
import { createLlmTransport } from '../shared/llm-transport.js';
import { createVerdictStore } from '../shared/verdict-store.js';
import { resolveCategory } from '../shared/categories.js';
import { createVerdictService } from './verdict-service.js';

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
const verdictService = createVerdictService({ store: verdictStore, classifier });

const handlers = {
  listFolders: async () => {
    const { mid, folders } = await readAccount();
    return { ok: true, mid, folders };
  },
  classify: async (msg) => {
    const titles = Array.isArray(msg.titles) ? msg.titles : [];
    const verdicts = await verdictService.classify(msg.entries, titles, {
      customPrompt: msg.customPrompt,
    });
    return { ok: true, verdicts };
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve(handler(msg))
    .catch((err) => ({ ok: false, error: String(err?.message ?? err) }))
    .then(sendResponse);
  return true;
});
