// LLM 响应解析：把模型文本变成与输入等长同序的判定数组。
// 规则：单条优先对象、数组按序号对齐、缺失/越界丢弃、类别经归一化。

import { resolveCategory } from '../shared/categories.js';

export class VerdictParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'VerdictParseError';
    this.splittable = true;
  }
}

function parseArray(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) throw new VerdictParseError(`LLM 响应不含 JSON 数组: ${text.slice(0, 120)}`);
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new VerdictParseError(`LLM 响应 JSON 解析失败: ${text.slice(start, Math.min(start + 120, end + 1))}`);
  }
  if (!Array.isArray(parsed)) throw new VerdictParseError('LLM 响应顶层不是数组');
  return parsed.filter(
    (item) =>
      item &&
      typeof item === 'object' &&
      item.category !== undefined &&
      (item.序号 === undefined || Number.isInteger(Number(item.序号))),
  );
}

function parseObject(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new VerdictParseError(`LLM 响应不含 JSON 对象: ${text.slice(0, 120)}`);
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new VerdictParseError(`LLM 响应 JSON 解析失败: ${text.slice(start, Math.min(120, end + 1 - start))}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VerdictParseError('LLM 响应顶层不是对象');
  }
  return [parsed];
}

function verdictOf(raw, titles) {
  const category = typeof raw?.category === 'string' && raw.category.trim()
    ? raw.category.trim()
    : null;
  const resolved = category ? resolveCategory(category, titles) : { category: null };
  return {
    category: resolved.category ?? null,
    reason: String(raw?.reason ?? ''),
  };
}

export function parseVerdicts(content, entries, titles) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const text = String(content ?? '');

  if (entries.length === 1) {
    let raw;
    try {
      raw = parseObject(text);
    } catch {
      raw = parseArray(text);
    }
    return [verdictOf(raw[0] ?? {}, titles)];
  }

  const parsed = parseArray(text);
  const byIndex = new Map();
  for (const item of parsed) {
    const index = Number(item.序号);
    if (Number.isInteger(index) && index >= 0 && index < entries.length) {
      byIndex.set(index, verdictOf(item, titles));
    }
  }
  return entries.map(
    (_, index) => byIndex.get(index) ?? { category: null, reason: '' },
  );
}
