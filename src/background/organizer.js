// Orchestrates one tidy run, driven step-by-step from the panel.
// Each exported function is a SHORT operation so the service worker never
// holds long work (MV3 kills idle SWs ~30s -> message channel would close).
import { getBilibiliCookies, isLoggedIn } from './bilibili-cookies.js';
import { getMyMid } from './bilibili-user.js';
import { listOwnFolders, listFolderContents, createFolder, isFolderLimitError } from './bilibili-favorites.js';
import { call } from './bilibili-api.js';
import { loadConfig } from '../shared/config.js';
import { loadVerdictCache, saveVerdicts } from '../shared/verdict-cache.js';
import { classifyBatch, makeFixCategory } from './classifier.js';

const API = 'https://api.bilibili.com';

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
      folderCounts: Object.fromEntries(folders.map((f) => [f.title, f.media_count ?? 0])),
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
    folderCounts: Object.fromEntries(folders.map((f) => [f.title, f.media_count ?? 0])),
    entries,
  };
}

// 完整元数据补全：view 接口拿分区/简介/精确时长，tags 接口拿标签。
// 仅在页面路线（DOM 缺这些字段）且条目带 bvid 时调用；带 SESSDATA 更稳。
// strict=true：分区/简介/标签三项全部拿到才算成功，否则带 _enrichError 抛出。
export async function enrichEntry(entry, cookies, { strict = false } = {}) {
  if (!entry.bvid || !entry.bvid.startsWith('BV')) {
    if (strict) { entry._enrichError = '无 bvid'; throw entry; }
    return entry;
  }
  let viewOk = false, tagsOk = false;
  try {
    const view = await call(`${API}/x/web-interface/view?bvid=${entry.bvid}`, { cookies });
    entry.tname = view.tname ?? '';
    entry.intro = view.desc ?? entry.intro ?? '';
    entry.duration = view.duration ?? entry.duration ?? null;
    viewOk = true;
  } catch { /* view 失败不阻塞，保留页面字段 */ }
  try {
    const tags = await call(`${API}/x/tag/archive/tags?bvid=${entry.bvid}`, { cookies });
    entry.tags = (Array.isArray(tags) ? tags : []).map((t) => t.tag_name).filter(Boolean);
    tagsOk = entry.tags.length > 0;
  } catch { /* tags 同上 */ }
  if (strict && (!viewOk || !tagsOk)) {
    entry._enrichError = !viewOk ? 'view 接口失败' : 'tags 接口失败';
    throw entry;
  }
  return entry;
}

export async function enrichOne(msg) {
  return enrichEntry(msg.entry, msg.cookies);
}
// Classify one small chunk; returns verdicts aligned to the given entries.
export async function classifyChunk(entries, existingFolders, cfgOverride, customPrompt) {
  const cfg = cfgOverride ?? await loadConfig();
  const verdicts = await classifyBatch(entries, existingFolders, cfg, customPrompt);
  await saveVerdicts(entries, verdicts);
  return verdicts;
}


// Create one missing folder; returns its mlid.
export async function ensureFolder(title, cookies) {
  try {
    const folder = await createFolder(title, 1, cookies); // private
    return folder.id;
  } catch (err) {
    if (isFolderLimitError(err)) { err.folderLimit = true; }
    throw err;
  }
}
