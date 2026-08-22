// Executes a confirmed plan: create missing folders, then move/remove in chunks.
// Chunk size follows bilibili batch limits (move/copy accept ~20 resources).

import { createFolder, moveResources, removeResources } from './bilibili-favorites.js';

const CHUNK = 20;

export async function executePlan(plan) {
  const { cookies, mid } = plan;
  const created = {};
  const createErrors = {};
  for (const title of plan.toCreate) {
    try {
      const folder = await createFolder(title, 1, cookies); // private by default
      created[title] = folder.id;
    } catch (err) {
      createErrors[title] = String(err.message || err);
    }
  }

  // Group actions per (src, dst) pair; entries already in target are no-ops.
  const groups = new Map();
  const results = [];
  for (const a of plan.actions) {
    // Target folder failed to create: record the action as failed, keep going.
    if (!a.toFolderTitle) continue; // stays in place
    if (!a.toFolderId && !created[a.toFolderTitle]) {
      results.push({ ...a, ok: false, error: `新建收藏夹失败: ${createErrors[a.toFolderTitle] ?? '未知'}` });
      continue;
    }
    const dst = a.toFolderId ?? created[a.toFolderTitle];
    if (dst === a.entry.fromFolderId) continue;
    const key = `mv:${a.entry.fromFolderId}:${dst}`;
    let g = groups.get(key);
    if (!g) {
      g = { kind: 'mv', src: a.entry.fromFolderId, dst, items: [] };
      groups.set(key, g);
    }
    g.items.push(a);
  }
  const results = [];
  const chunks = [];
  for (const g of groups.values()) {
    for (let i = 0; i < g.items.length; i += CHUNK) chunks.push({ g, items: g.items.slice(i, i + CHUNK) });
  }
  const total = chunks.length;
  let done = 0;
  for (const { g, items: chunk } of chunks) {
    try {
      await moveResources(g.src, g.dst, mid, chunk.map((a) => ({ id: a.entry.id })), cookies);
      results.push(...chunk.map((a) => ({ ...a, ok: true })));
    } catch (err) {
      results.push(...chunk.map((a) => ({ ...a, ok: false, error: String(err.message || err) })));
    }
    done += 1;
    chrome.runtime.sendMessage({ type: 'execProgress', done, total }).catch(() => {});
  }
  return { results, createdFolderIds: created };
}
