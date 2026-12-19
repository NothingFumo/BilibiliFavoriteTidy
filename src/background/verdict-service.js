// 后台判定：一次 classify 调用内先查判定缓存，未命中再分类并记录。
// interface 只暴露 classify；缓存读取/写入、归一化与来源标记收在内部。

export function createVerdictService({ store, classifier }) {
  async function classify(entries, titles, { customPrompt = '', onWarning } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { verdicts: [], warnings: [] };
    }

    const hits = await store.lookup(
      entries.map((entry) => entry?.bvid ?? null),
      titles,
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
          customPrompt,
          onWarning: (warning) => {
            warnings.push(warning);
            onWarning?.(warning);
          },
        },
      );
      misses.forEach(({ index }, offset) => {
        verdicts[index] = fresh[offset] ?? { category: null, reason: '' };
      });
      await store.record(misses.map(({ entry }) => entry), fresh, titles);
    }

    return { verdicts, warnings };
  }

  return { classify };
}
