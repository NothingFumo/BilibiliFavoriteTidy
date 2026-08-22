// Executes a confirmed plan: create missing folders, then move/remove in chunks.
// Chunk size follows bilibili batch limits (move/copy accept ~20 resources).

import { createFolder, moveResources, removeResources } from './bilibili-favorites.js';

const CHUNK = 20;

export async function executePlan(plan) {
  const { cookies, mid } = plan;
  const created = {};
  for (const title of plan.toCreate) {
    const folder = await createFolder(title, 1, cookies); // private by default
    created[title] = folder.id;
  }

  // Group actions per (src, dst) pair; null dst means remove-from-source
  // because the entry already exists in its destination elsewhere.
  const groups = new Map();
  for (const a of plan.actions) {
    if (!a.toFolderId && !created[a.toFolderTitle]) continue;
    const dst = a.toFolderId ?? created[a.toFolderTitle];
    if (dst === a.entry.fromFolderId) continue;
    const kind = a.entry.alreadyInTarget ? 'del' : 'mv';
    const key = kind === 'del' ? `del:${a.entry.fromFolderId}` : `mv:${a.entry.fromFolderId}:${dst}`;
    let g = groups.get(key);
    if (!g) {
      g = { kind, src: a.entry.fromFolderId, dst: kind === 'del' ? null : dst, items: [] };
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
  for (const { g, items } of chunks) {
    const chunk = items;
    try {
      if (g.kind === 'mv') await moveResources(g.src, g.dst, mid, chunk.map((a) => ({ id: a.entry.id })), cookies);
      else await removeResources(g.src, chunk.map((a) => ({ id: a.entry.id })), cookies);
      results.push(...chunk.map((a) => ({ ...a, ok: true })));
    } catch (err) {
      results.push(...chunk.map((a) => ({ ...a, ok: false, error: String(err.message || err) })));
    }
    done += 1;
    chrome.runtime.sendMessage({ type: 'execProgress', done, total }).catch(() => {});
  }
  return { results, createdFolderIds: created };
}
