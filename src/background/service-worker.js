// Service worker: stateless message router. Every handler completes quickly;
// long-running loops live in the side panel so MV3 never kills us mid-work.

import { initRun, classifyChunk, ensureFolder, enrichOne } from './organizer.js';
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
