// 后台判定：一次 classify 调用内先查判定缓存，未命中再分类并记录。
// interface 只暴露 classify 与指纹计算；缓存读取/写入、归一化与来源标记收在内部。

function hashText(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function verdictFingerprint(config = {}, customPrompt = '') {
  return [
    String(config.llmBaseUrl ?? ''),
    String(config.llmModel ?? ''),
    hashText(String(customPrompt ?? '')),
    config.miscFolderEnabled ? 'misc:1' : 'misc:0',
    String(config.miscFolderName ?? ''),
  ].join('|');
}

export function createVerdictService({ store, classifier, loadConfig }) {
  async function classify(
    entries,
    titles,
    { customPrompt = '', signal, onWarning } = {},
  ) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { verdicts: [], warnings: [] };
    }

    const config = await loadConfig();
    const fingerprint = verdictFingerprint(config, customPrompt);
    const hits = await store.lookup(
      entries.map((entry) => entry?.bvid ?? null),
      titles,
      fingerprint,
    );
    const verdicts = new Array(entries.length);
    const misses = [];
    const warnings = [];

    entries.forEach((entry, index) => {
      const hit = hits[index];
      if (hit?.category) {
        verdicts[index] = {
          category: hit.category,
          reason: `${hit.reason ?? ''}（缓存）`,
        };
      } else {
        misses.push({ index, entry });
      }
    });

    if (misses.length > 0) {
      const fresh = await classifier.classify(
        misses.map(({ entry }) => entry),
        titles,
        {
          config,
          customPrompt,
          signal,
          onWarning: (warning) => {
            warnings.push(warning);
            onWarning?.(warning);
          },
        },
      );
      misses.forEach(({ index }, offset) => {
        verdicts[index] = fresh[offset] ?? { category: null, reason: '' };
      });
      await store.record(misses.map(({ entry }) => entry), fresh, titles, fingerprint);
    }

    return { verdicts, warnings };
  }

  return { classify };
}
