// Service worker: 短调用路由与页面桥。一轮整理编排在 offscreen document（ADR-0005），
// 这里只做单次读写与 tabs/scripting 代理。

import { readAccount, enrichEntries } from './bilibili-reads.js';
import { createClassifier } from './classifier.js';
import { loadConfig } from '../shared/config.js';
import { createLlmTransport } from '../shared/llm-transport.js';
import { createVerdictStore } from '../shared/verdict-store.js';
import { resolveCategory } from '../shared/categories.js';
import { createVerdictService, verdictFingerprint } from './verdict-service.js';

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

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';
const TABS_METHODS = new Set(['query', 'sendMessage', 'get', 'update', 'executeScript']);
const classifyControllers = new Map();
let creatingOffscreen = null;

async function ensureTidyHost() {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [url],
  });
  if (contexts.length > 0) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['WORKERS'],
    justification: '承载跨侧边栏生命周期的一轮整理编排与页面自动化',
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

const handlers = {
  listFolders: async () => {
    const { mid, folders } = await readAccount();
    return { ok: true, mid, folders };
  },
  classify: async (msg) => {
    const titles = Array.isArray(msg.titles) ? msg.titles : [];
    const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
    const controller = new AbortController();
    if (requestId) classifyControllers.set(requestId, controller);
    try {
      const config = await loadConfig();
      const fingerprint = verdictFingerprint(config, msg.customPrompt ?? '');
      const { verdicts, warnings } = await verdictService.classify(msg.entries, titles, {
        customPrompt: msg.customPrompt,
        fingerprint,
        signal: controller.signal,
      });
      return { ok: true, verdicts, warnings };
    } finally {
      if (requestId) classifyControllers.delete(requestId);
    }
  },
  cancelClassify: async (msg) => {
    const controller = classifyControllers.get(msg?.requestId);
    if (!controller) return { ok: true, cancelled: false };
    controller.abort();
    return { ok: true, cancelled: true };
  },
  ensureTidyHost: async () => {
    await ensureTidyHost();
    return { ok: true };
  },
  tabsCall: async (msg) => {
    const method = String(msg?.method ?? '');
    if (!TABS_METHODS.has(method)) {
      throw new Error(`未知页面桥方法：${method}`);
    }
    const args = Array.isArray(msg.args) ? msg.args : [];
    const target = method === 'executeScript' ? chrome.scripting : chrome.tabs;
    const result = await target[method](...args);
    return { ok: true, result };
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
