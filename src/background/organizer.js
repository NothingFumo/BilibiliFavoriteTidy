// Orchestrates one tidy run, driven step-by-step from the panel.
// Each exported function is a SHORT operation so the service worker never
// holds long work (MV3 kills idle SWs ~30s -> message channel would close).
import { getBilibiliCookies } from './bilibili-cookies.js';
import { getMyMid } from './bilibili-user.js';
import { listOwnFolders } from './bilibili-favorites.js';
import { loadConfig } from '../shared/config.js';
import { loadVerdictCache, saveVerdicts } from '../shared/verdict-cache.js';
import { classifyBatch, makeFixCategory } from './classifier.js';

const API = 'https://api.bilibili.com';

export async function initRun() {
  // 页面自动化路线：条目由 content script 从 DOM 读取，这里只解析
  // 收藏夹元数据（夹清单/计数），供面板展示与 LLM 类别清单使用
  const cfg = await loadConfig();
  const cookies = await getBilibiliCookies();
  const mid = await getMyMid(cookies);
  const folders = await listOwnFolders(cookies, mid);
  return {
    ok: true,
    cookies,
    mid,
    existing: folders,
    folderByTitle: Object.fromEntries(folders.map((f) => [f.title, f.id])),
    folderCounts: Object.fromEntries(folders.map((f) => [f.title, f.media_count ?? 0])),
    entries: [],
    cfg,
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


