// Executes a plan entry-by-entry: one moveResources call per item (挨个操作).
// Slower than batched moves but each favorite is an independent transaction —
// a failure affects exactly one entry, never a chunk of 20.

import { createFolder, moveResources } from './bilibili-favorites.js';

export async function executePlan(plan) {
  const { cookies, mid } = plan;
  const created = {};
  const createErrors = {};
  for (const title of plan.toCreate) {
    try {
      const folder = await createFolder(title, 1, cookies); // private by default
      created[title] = folder.id;
      chrome.runtime.sendMessage({ type: 'createResult', title, ok: true }).catch(() => {});
    } catch (err) {
      const error = String(err.message || err);
      createErrors[title] = error;
      chrome.runtime.sendMessage({ type: 'createResult', title, ok: false, error }).catch(() => {});
    }
  }
  chrome.runtime.sendMessage({ type: 'execPhase', phase: 'move' }).catch(() => {});

  const movable = plan.actions.filter((a) => {
    if (!a.toFolderTitle) return false; // stays in place
    if (!a.toFolderId && !created[a.toFolderTitle]) return false; // create failed
    const dst = a.toFolderId ?? created[a.toFolderTitle];
    return dst !== a.entry.fromFolderId;
  });
  const skipped = plan.actions.length - movable.length;

  const results = [];
  const total = movable.length;
  let done = 0;
  for (const a of movable) {
    const dst = a.toFolderId ?? created[a.toFolderTitle];
    try {
      await moveResources(a.entry.fromFolderId, dst, mid, [{ id: a.entry.id }], cookies);
      results.push({ ...a, ok: true });
    } catch (err) {
      const error = String(err.message || err);
      results.push({ ...a, ok: false, error });
      chrome.runtime.sendMessage({
        type: 'execItemResult', title: a.entry.title, to: a.toFolderTitle, error,
      }).catch(() => {});
    }
    done += 1;
    chrome.runtime.sendMessage({
      type: 'execProgress', done, total,
      current: { title: a.entry.title, to: a.toFolderTitle },
    }).catch(() => {});
  }
  return { results, createdFolderIds: created, skipped };
}
