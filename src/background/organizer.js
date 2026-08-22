// Orchestrates one tidy run: fetch -> classify -> build preview plan.
// Execution (create/move/remove) happens only after explicit user confirmation.

import { getBilibiliCookies, isLoggedIn } from './bilibili-cookies.js';
import { getMyMid } from './bilibili-user.js';
import { listOwnFolders, listFolderContents } from './bilibili-favorites.js';
import { classifyBatch } from './classifier.js';
import { loadConfig } from '../shared/config.js';

export async function buildPlan(sourceFolderIds) {
  const cfg = await loadConfig();
  const cookies = await getBilibiliCookies();
  if (!isLoggedIn(cookies)) throw new Error('未检测到 B 站登录态（SESSDATA），请先在浏览器登录 bilibili.com');

  const mid = await getMyMid(cookies);
  const folders = await listOwnFolders(cookies, mid);
  if (!folders.length) throw new Error('未找到任何收藏夹');

  // Entries already sitting in their destination folder are no-ops; dedupe by avid.
  const sourceIds = new Set(sourceFolderIds);
  const seenAvids = new Set();
  const entries = [];
  for (const folderId of sourceFolderIds) {
    const items = await listFolderContents(folderId, cookies);
    for (const it of items) {
      if (it.attr !== 0 || seenAvids.has(it.id)) continue; // skip dead + duplicates
      seenAvids.add(it.id);
      entries.push({ folderId, ...it });
    }
  }

  const existing = folders.filter((f) => !sourceIds.has(f.id));
  const batches = [];
  for (let i = 0; i < entries.length; i += cfg.batchSize) {
    batches.push(entries.slice(i, i + cfg.batchSize));
  }
  const verdictGroups = [];
  for (const batch of batches) {
    verdictGroups.push(await classifyBatch(batch, existing, cfg));
  }
  const verdicts = verdictGroups.flat();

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
