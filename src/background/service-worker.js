// Service worker: message router for the popup/options pages.
// Heavy work (fetch/classify/execute) lives in dedicated modules.

import { loadConfig } from '../shared/config.js';

chrome.runtime.onInstalled.addListener(() => {
  // Warm defaults so options page reads real values on first open.
  loadConfig().catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'ping') {
    sendResponse({ ok: true });
  }
  return false; // all handlers are synchronous today
});
