// Service worker: message router for the side panel page.
// Heavy work (fetch/classify/execute) lives in dedicated modules.

import { loadConfig } from '../shared/config.js';
import { buildPlan } from './organizer.js';
import { executePlan } from './executor.js';
chrome.runtime.onInstalled.addListener(() => {
  // Warm defaults so options page reads real values on first open.
  loadConfig().catch(() => {});
});

// Toolbar icon click opens the side panel directly.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('setPanelBehavior failed:', err));

const handlers = {
  ping: () => ({ ok: true }),
  buildPlan: (msg) => buildPlan(msg.sourceFolderIds).then((plan) => ({ ok: true, plan })),
  executePlan: (msg) => executePlan(msg.plan).then((result) => ({ ok: true, result })),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  // Async work: keep the message channel open until sendResponse fires.
  Promise.resolve(handler(msg)).catch((err) => ({ ok: false, error: String(err.message || err) }))
    .then(sendResponse);
  return true;
});
