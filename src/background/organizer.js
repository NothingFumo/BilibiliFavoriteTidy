// Orchestrates one tidy run: fetch -> classify (with cache) -> build preview plan.
// Execution (create/move/remove) happens only after explicit user confirmation.

import { getBilibiliCookies, isLoggedIn } from './bilibili-cookies.js';
import { getMyMid } from './bilibili-user.js';
import { listOwnFolders, listFolderContents } from './bilibili-favorites.js';
import { classifyBatch } from './classifier.js';
import { loadVerdictCache, saveVerdicts } from '../shared/verdict-cache.js';
import { loadConfig } from '../shared/config.js';

export async function buildPlan(sourceFolderIds) {
  const cfg = await loadConfig();
  if (!cfg.llmBaseUrl || !cfg.llmApiKey || !cfg.llmModel) {
    throw new Error('LLM 未配置：请先在设置页填写 Base URL / API Key / 模型名');
  }
  const cookies = await getBilibiliCookies();
  if (!isLoggedIn(cookies)) throw new Error('未检测到 B 站登录态（SESSDATA），请先在浏览器登录 bilibili.com');

  const mid = await getMyMid(cookies);
  const folders = await listOwnFolders(cookies, mid);
  if (!folders.length) throw new Error('未找到任何收藏夹');

  // Entries already sitting in their destination folder are no-ops; dedupe by avid.
  const sourceIds = new Set(sourceFolderIds);
  const seenAvids = new Set();
  const entries = [];
  const folderTitles = new Map(folders.map((f) => [f.id, f.title]));
  for (const folderId of sourceFolderIds) {
    const items = await listFolderContents(folderId, cookies);
    let skippedDead = 0;
    let skippedDup = 0;
    for (const it of items) {
      if (it.attr !== 0) { skippedDead += 1; continue; } // 失效视频不可移动
      if (seenAvids.has(it.id)) { skippedDup += 1; continue; }
      seenAvids.add(it.id);
      entries.push({ folderId, ...it });
    }
    chrome.runtime.sendMessage({
      type: 'fetchProgress',
      folder: folderTitles.get(folderId) ?? String(folderId),
      total: items.length,
      dead: skippedDead,
      dup: skippedDup,
      kept: entries.length,
    }).catch(() => {});
  }
  chrome.runtime.sendMessage({ type: 'fetchDone', entries: entries.length }).catch(() => {});

  const existing = folders.filter((f) => !sourceIds.has(f.id));

  // O2: reuse cached verdicts, only send uncached entries to the LLM.
  const cache = await loadVerdictCache();
  const verdicts = new Array(entries.length);
  const freshIdx = [];
  let cacheHits = 0;
  entries.forEach((e, i) => {
    const hit = e.bvid ? cache[e.bvid] : undefined;
    if (hit) {
      verdicts[i] = { index: i, category: hit.category, confidence: hit.confidence, reason: `${hit.reason}（缓存）` };
      cacheHits += 1;
    } else freshIdx.push(i);
  });
  chrome.runtime.sendMessage({ type: 'cacheStats', hits: cacheHits, fresh: freshIdx.length }).catch(() => {});

  // Batched LLM calls with progress broadcast (分批处理).
  const totalBatches = Math.ceil(freshIdx.length / cfg.batchSize);
  let doneBatches = 0;
  for (let start = 0; start < freshIdx.length; start += cfg.batchSize) {
    const slice = freshIdx.slice(start, start + cfg.batchSize);
    const batchEntries = slice.map((i) => entries[i]);
    const batchVerdicts = await classifyBatch(batchEntries, existing, cfg);
    batchVerdicts.forEach((v, j) => { verdicts[slice[j]] = v; });
    await saveVerdicts(batchEntries, batchVerdicts);
    doneBatches += 1;
    chrome.runtime.sendMessage({ type: 'classifyProgress', done: doneBatches, total: totalBatches }).catch(() => {});
  }

  return assemblePlan({ cfg, cookies, mid, folders, entries, verdicts });
}

function assemblePlan({ cfg, folders, entries, verdicts }) {
  const folderByTitle = new Map(folders.map((f) => [f.title, f]));
  const miscName = cfg.miscFolderEnabled ? cfg.miscFolderName : null;

  const actions = entries.map((entry, i) => {
    const v = verdicts[i];
    let targetTitle = null;
    if (v.category && v.confidence >= cfg.confidenceThreshold) targetTitle = v.category;
    else if (miscName && v.confidence >= 0.3) targetTitle = miscName; // weak-but-not-junk goes to misc only when enabled

    const targetFolder = targetTitle ? folderByTitle.get(targetTitle) : undefined;
    return {
      entry: {
        id: entry.id,
        bvid: entry.bvid ?? String(entry.id),
        title: entry.title,
        upper: entry.upper?.name ?? '',
        fromFolderId: entry.folderId,
      },
      toFolderTitle: targetTitle,
      toFolderId: targetFolder?.id ?? null, // null => needs creation
      confidence: v.confidence,
      reason: v.reason ?? '',
    };
  });

  const toCreate = [...new Set(
    actions.filter((a) => a.toFolderTitle && a.toFolderId === null).map((a) => a.toFolderTitle),
  )];

  return { actions, toCreate, generatedAt: Date.now() };
}
