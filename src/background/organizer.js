// Orchestrates one tidy run, driven step-by-step from the panel.
// Each exported function is a SHORT operation so the service worker never
// holds long work (MV3 kills idle SWs ~30s -> message channel would close).

import { getBilibiliCookies, isLoggedIn } from './bilibili-cookies.js';
import { getMyMid } from './bilibili-user.js';
import { listOwnFolders, listFolderContents, createFolder, moveResources } from './bilibili-favorites.js';
import { classifyBatch } from './classifier.js';
import { loadVerdictCache, saveVerdicts } from '../shared/verdict-cache.js';
import { loadConfig } from '../shared/config.js';

export async function initRun(sourceFolderIds, { skipEntries = false } = {}) {
  // skipEntries: only resolve folder metadata (no entry fetching) — used by
  // the pure-UI pipeline which reads entries from the page DOM instead.
  if (skipEntries) {
    const cfg0 = await loadConfig();
    const cookies0 = await getBilibiliCookies();
    const mid0 = await getMyMid(cookies0);
    const folders = await listOwnFolders(cookies0, mid0);
    return {
      ok: true,
      cookies: cookies0,
      mid: mid0,
      existing: folders,
      folderByTitle: Object.fromEntries(folders.map((f) => [f.title, f.id])),
      entries: [],
      cfg: cfg0,
    };
  }
  const cfg = await loadConfig();
  if (!cfg.llmBaseUrl || !cfg.llmApiKey || !cfg.llmModel) {
    throw new Error('LLM 未配置：请先在设置页填写 Base URL / API Key / 模型名');
  }
  const cookies = await getBilibiliCookies();
  if (!isLoggedIn(cookies)) throw new Error('未检测到 B 站登录态（SESSDATA），请先在浏览器登录 bilibili.com');

  const mid = await getMyMid(cookies);
  const folders = await listOwnFolders(cookies, mid);
  if (!folders.length) throw new Error('未找到任何收藏夹');

  // Fetch all entries of the selected source folders; skip dead + duplicates.
  const sourceIds = new Set(sourceFolderIds);
  const seenAvids = new Set();
  const entries = [];
  for (const folderId of sourceFolderIds) {
    const items = await listFolderContents(folderId, cookies);
    for (const it of items) {
      if (it.attr !== 0 || seenAvids.has(it.id)) continue;
      seenAvids.add(it.id);
      entries.push({ folderId, ...it });
    }
  }

  return {
    cfg,
    cookies,
    mid,
    existing: folders.filter((f) => !sourceIds.has(f.id)),
    folderByTitle: Object.fromEntries(folders.map((f) => [f.title, f.id])),
    entries,
  };
}

// Classify one small chunk; returns verdicts aligned to the given entries.
export async function classifyChunk(entries, existingFolders, cfgOverride) {
  const cfg = cfgOverride ?? await loadConfig();
  const verdicts = await classifyBatch(entries, existingFolders, cfg);
  await saveVerdicts(entries, verdicts);
  return verdicts;
}

// Decide target for one entry from its verdict (assemblePlan logic, single item).
export function decideTarget(entry, verdict, ctx, threshold) {
  const v = verdict;
  let targetTitle = null;
  if (v.category && v.confidence >= threshold) targetTitle = v.category;

  return {
    entry: {
      id: entry.id,
      bvid: entry.bvid ?? String(entry.id),
      title: entry.title,
      upper: entry.upper?.name ?? '',
      fromFolderId: entry.folderId,
    },
    toFolderTitle: targetTitle,
    toFolderId: targetTitle ? (ctx.folderByTitle[targetTitle] ?? null) : null,
    confidence: v.confidence,
    reason: v.reason ?? '',
  };
}

// Create one missing folder; returns its mlid.
export async function ensureFolder(title, cookies) {
  const folder = await createFolder(title, 1, cookies); // private
  return folder.id;
}

// Move exactly one entry; independent transaction per favorite.
export async function moveOne(action, mid, cookies) {
  const dst = action.toFolderId;
  if (!dst || dst === action.entry.fromFolderId) throw new Error('目标夹无效');
  return moveResources(action.entry.fromFolderId, dst, mid, [{ id: action.entry.id }], cookies);
}
