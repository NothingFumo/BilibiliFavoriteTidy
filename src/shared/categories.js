// 类别归一化：分类器输出、缓存命中、目标夹解析共用同一套规则。
// 顺序固定：精确 → 去装饰 → 唯一互含。歧义不猜测，交由调用方按「未匹配」处理。

// 去掉常见装饰：前导序号、首尾成对包裹符、首尾空白与破折号。
// 注意：只剥「数字 + 分隔符」或「数字 + 空白」，避免把「3D建模」改成「D建模」。
export function normalizeCategoryName(value) {
  let text = String(value ?? '').trim();
  const pairs = [
    ['「', '」'],
    ['『', '』'],
    ['【', '】'],
    ['[', ']'],
    ['(', ')'],
    ['（', '）'],
    ['"', '"'],
    ["'", "'"],
  ];
  for (const [open, close] of pairs) {
    if (text.startsWith(open) && text.endsWith(close) && text.length > 1) {
      text = text.slice(1, -1).trim();
    }
  }
  text = text.replace(/^\d+\s*[.、:：)）]\s*/, '');
  text = text.replace(/^\d+\s+/, '');
  text = text.replace(/^[\s\-—–]+/, '');
  return text.trim();
}

export function isExistingMatch(match) {
  return match === 'exact' || match === 'decorated' || match === 'containment';
}

// raw 是分类器给出的类别名；titles 是「当时现有收藏夹」的标题清单。
// 返回的 category 为 null 时，调用方必须按「未匹配/留原地」处理：
//   - none：空输入
//   - ambiguous：多个互含候选，不猜、不建脏夹
export function resolveCategory(raw, titles) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { category: null, match: 'none' };

  const known = Array.isArray(titles) ? titles.filter((t) => typeof t === 'string' && t) : [];
  if (known.includes(value)) return { category: value, match: 'exact' };

  const normalized = normalizeCategoryName(value);
  if (!normalized) return { category: null, match: 'none' };
  for (const title of known) {
    if (normalizeCategoryName(title) === normalized) {
      return { category: title, match: 'decorated' };
    }
  }

  const candidates = known.filter((title) => {
    const candidate = normalizeCategoryName(title);
    if (!candidate || candidate === normalized) return false;
    return candidate.includes(normalized) || normalized.includes(candidate);
  });
  if (candidates.length === 1) return { category: candidates[0], match: 'containment' };
  if (candidates.length > 1) return { category: null, match: 'ambiguous' };

  return { category: normalized, match: 'new' };
}
