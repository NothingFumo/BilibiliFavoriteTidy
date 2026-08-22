// Verdict cache: bvid -> {category, confidence, reason, cachedAt}.
// Skips LLM calls for entries already classified; invalidated on manual refresh.

const CACHE_KEY = 'verdictCache';
const MAX_ENTRIES = 5000;

export async function loadVerdictCache() {
  const { [CACHE_KEY]: cache } = await chrome.storage.local.get(CACHE_KEY);
  return cache ?? {};
}

export async function saveVerdicts(entries, verdicts) {
  const cache = await loadVerdictCache();
  const now = Date.now();
  entries.forEach((e, i) => {
    const v = verdicts[i];
    if (!v || !e.bvid) return;
    cache[e.bvid] = {
      category: v.category,
      confidence: v.confidence,
      reason: v.reason ?? '',
      cachedAt: now,
    };
  });
  // Evict oldest beyond cap.
  const keys = Object.keys(cache);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => (cache[a].cachedAt ?? 0) - (cache[b].cachedAt ?? 0));
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete cache[k];
  }
  await chrome.storage.local.set({ [CACHE_KEY]: cache });
}


export async function clearVerdictCache() {
  await chrome.storage.local.remove(CACHE_KEY);
}
