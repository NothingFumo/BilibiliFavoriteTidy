// Service worker: message router for the side panel page.
// Heavy work (fetch/classify/execute) lives in dedicated modules.

import { loadConfig } from '../shared/config.js';
import { executePlan } from './executor.js';
import { recordTidyRun } from '../shared/verdict-cache.js';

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
  buildPlan: (msg) => buildPlan(msg.sourceFolderIds, { incremental: Boolean(msg.incremental) }).then((plan) => ({ ok: true, plan })),
  executePlan: (msg) => executePlan(msg.plan)
    .then(async (result) => {
      const srcIds = [...new Set(msg.plan.actions.map((a) => a.entry.fromFolderId))];
      const allOk = result.results.every((r) => r.ok);
      if (allOk) await recordTidyRun(srcIds); // baseline for next incremental run
      return { ok: true, result };
    }),

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  // Async work: keep the message channel open until sendResponse fires.
  Promise.resolve(handler(msg)).catch((err) => ({ ok: false, error: String(err.message || err) }))
    .then(sendResponse);
  return true;
});
