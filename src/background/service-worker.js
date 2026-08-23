// Service worker: stateless message router. Every handler completes quickly;
// long-running loops live in the side panel so MV3 never kills us mid-work.

import { loadConfig } from '../shared/config.js';
import { loadVerdictCache } from '../shared/verdict-cache.js';
import { initRun, classifyChunk, ensureFolder, moveOne, enrichOne } from './organizer.js';
import { getBilibiliCookies } from './bilibili-cookies.js';
import { getMyMid } from './bilibili-user.js';
import { listOwnFolders } from './bilibili-favorites.js';

chrome.runtime.onInstalled.addListener(() => {
  loadConfig().catch(() => {});
});

// Toolbar icon click opens the side panel directly.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('setPanelBehavior failed:', err));

const handlers = {
  ping: () => ({ ok: true }),
  testLlm: async () => {
    const cfg = await loadConfig();
    if (!cfg.llmApiKey) return { ok: false, error: '未填写 API Key' };
    const resp = await fetch(`${cfg.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cfg.llmApiKey}` },
      body: JSON.stringify({ model: cfg.llmModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}: ${(await resp.text()).slice(0, 160)}` };
    const json = await resp.json();
    return { ok: true, model: json.model ?? cfg.llmModel };
  },
  // One short call per message; the panel sequences them entry-by-entry.
  listFolders: async () => {
    const cookies = await getBilibiliCookies();
    if (!cookies.sessdata) return { ok: false, error: '未检测到 SESSDATA，请先登录 bilibili.com' };
    const mid = await getMyMid(cookies);
    return { ok: true, cookies, mid, folders: await listOwnFolders(cookies, mid) };
  },
  fetchEntries: (msg) => initRun(msg.sourceFolderIds, { skipEntries: Boolean(msg.skipEntries) }).then((ctx) => ({ ok: true, ...ctx })),
  classifyOneBatch: (msg) => classifyChunk(msg.entries, msg.existingFolders).then((verdicts) => ({ ok: true, verdicts })),
  createFolderIfMissing: (msg) => ensureFolder(msg.title, msg.cookies).then((id) => ({ ok: true, id })),
  moveSingle: (msg) => moveOne(msg.action, msg.mid, msg.cookies).then(() => ({ ok: true })),
  enrichEntry: (msg) => enrichOne(msg).then((entry) => ({ ok: true, entry })),
  cachedVerdict: async (msg) => {
    const cache = await loadVerdictCache();
    const hit = msg.bvid ? cache[msg.bvid] : undefined;
    return hit ? { ok: true, hit } : { ok: true, hit: null };
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve(handler(msg))
    .catch((err) => ({ ok: false, error: String(err.message || err) }))
    .then(sendResponse);
  return true;
});
