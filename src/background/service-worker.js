// Service worker: message router for the side panel page.
// Heavy work (fetch/classify/execute) lives in dedicated modules.

import { loadConfig, ensureLlmOriginAllowed } from '../shared/config.js';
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
  testLlm: async () => {
    const cfg = await loadConfig();
    if (!cfg.llmApiKey) return { ok: false, error: '未填写 API Key' };
    try { await ensureLlmOriginAllowed(cfg.llmBaseUrl); }
    catch (err) { return { ok: false, error: err.message }; }
    const resp = await fetch(`${cfg.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cfg.llmApiKey}` },
      body: JSON.stringify({ model: cfg.llmModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
    });
    if (!resp.ok) {
      const body = await resp.text();
      return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
    }
    const json = await resp.json();
    return { ok: true, model: json.model ?? cfg.llmModel };
  },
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
