// Service worker: 短调用路由与页面桥。一轮整理编排在 offscreen document（ADR-0005），
// 这里只做单次读写与 tabs/scripting 代理。

import { readAccount, enrichEntries } from './bilibili-reads.js';
import { createClassifier } from './classifier.js';
import { loadConfig } from '../shared/config.js';
import { createLlmTransport } from '../shared/llm-transport.js';
import { createVerdictStore } from '../shared/verdict-store.js';
import { resolveCategory } from '../shared/categories.js';
import { createVerdictService } from './verdict-service.js';
import {
  createBackgroundRouter,
  createClassifyResponder,
  parsePageBridgeMessage,
} from '../shared/extension-protocol.js';

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('setPanelBehavior failed:', err));

const transport = createLlmTransport();
const classifier = createClassifier({ transport, enrichEntries });
const verdictStore = createVerdictStore({
  storage: chrome.storage.local,
  resolveCategory,
  warn: (message) => console.warn(message),
});
const verdictService = createVerdictService({ store: verdictStore, classifier, loadConfig });
const classifyResponder = createClassifyResponder({ classify: verdictService.classify });

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';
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

const router = createBackgroundRouter({
  listFolders: async () => {
    const { mid, folders } = await readAccount();
    return { ok: true, mid, folders };
  },
  ensureHost: async () => {
    await ensureTidyHost();
    return { ok: true };
  },
  classify: classifyResponder.handleClassify,
  cancelClassify: classifyResponder.handleCancel,
  tabsCall: async (msg) => {
    const request = parsePageBridgeMessage(msg);
    const target = request.target === 'scripting' ? chrome.scripting : chrome.tabs;
    const result = await target[request.method](...request.args);
    return { ok: true, result };
  },
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!router.handles(msg)) return false;
  Promise.resolve(router.dispatch(msg))
    .catch((err) => ({ ok: false, error: String(err?.message ?? err) }))
    .then(sendResponse);
  return true;
});
