// LLM 分类器：prompt、解析、归一化与拆分降级。
// 传输、配置与元数据补全由调用方注入；本模块不直接 fetch、不读写缓存。

import { resolveCategory } from '../shared/categories.js';

const SPLITTABLE_KINDS = new Set([
  'transient',
  'rate-limit',
  'timeout',
  'network',
  'http',
  'internal',
]);

function buildPrompt(entries, titles, miscFolderName, miscEnabled) {
  const folderList = titles.map((title) => `- ${title}（现有收藏夹，优先复用）`).join('\n');
  const items = entries.map((entry, index) => ({
    序号: index,
    标题: entry.title,
    ...(entry.intro ? { 简介: String(entry.intro).slice(0, 200) } : {}),
    ...(entry.upper?.name || entry.up ? { UP主: entry.upper?.name ?? entry.up } : {}),
    ...(entry.duration != null ? { 时长秒: entry.duration } : {}),
    ...(entry.tname ? { 分区: entry.tname } : {}),
    ...(entry.tags?.length ? { 标签: entry.tags.slice(0, 8) } : {}),
    ...(entry.playText ? { 播放量: entry.playText } : {}),
    ...(entry.danmakuText ? { 弹幕: entry.danmakuText } : {}),
    ...(entry.favAt ? { 收藏于: entry.favAt } : {}),
  }));

  const miscRule = miscEnabled
    ? `- 完全无法归类时才可使用「${miscFolderName}」`
    : '- 没有合适类别时 category 填 null（条目将留在原地）';

  return [
    '你是B站收藏夹整理助手。为下列每个条目选择一个最合适的收藏夹类别。',
    '',
    '可用类别（category 字段只能取这些名字，或提出一个全新的中文类别名）：',
    folderList,
    '',
    '规则：',
    '- 综合分析所有信号，不要只看标题：标题关键词 + UP 主身份（同一 UP 常专注同一领域）+ 简介内容 + 视频时长（长视频多为教程/纪录片，短视频多为切片/混剪）。',
    '- 类别匹配按语义而非字面，识别标题/简介中的这些信号类型：',
    '  · 作品名、角色名（含简称、昵称）→ 归入该作品对应的二创/衍生/语录类',
    '  · cos/COS/cosplay/仿妆/出镜还原/突破次元壁 等字样 → cosplay/真人演绎类',
    '  · emoji 装饰（🐧🎉✨等）、玩梗句式、无实义感叹或语录体 → 抽象/整活/搞笑类',
    '  · 教程/课程/干货/实战 字样 + 长时长 → 教程类；短时长+快节奏 → 切片/混剪类',
    '- 同一 UP 主的多条视频通常属于同一类别（UP 主创作领域高度集中）。',
    '- category 必须与上面列出的类别名逐字一致（不要改写、缩写、加序号）。',
    '- 优先匹配语义最贴切的现有类别；确实都不适合时，才提出新的中文类别名（2-6字，概括性，不与现有重复）。',
    '- 同一新类别可被多个条目复用。',
    '- 判断依据只用给出的元数据。',
    miscRule,
    '',
    '只输出一个 JSON 数组，不要输出其他文字。每项格式：',
    '{"序号":<与输入一致>,"category":"<类别名或null>","reason":"<一句话理由>"}',
    '示例输出：',
    '[{"序号":0,"category":"编程","reason":"标题为前端教程"}]',
    '',
    `条目列表（共 ${entries.length} 条，序号从 0 开始）：`,
    JSON.stringify(items),
  ].join('\n');
}

function parseArray(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) throw new Error(`LLM 响应不含 JSON 数组: ${text.slice(0, 120)}`);
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error(`LLM 响应 JSON 解析失败: ${text.slice(start, Math.min(start + 120, end + 1))}`);
  }
  if (!Array.isArray(parsed)) throw new Error('LLM 响应顶层不是数组');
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
  if (start === -1 || end <= start) throw new Error(`LLM 响应不含 JSON 对象: ${text.slice(0, 120)}`);
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error(`LLM 响应 JSON 解析失败: ${text.slice(start, Math.min(120, end + 1 - start))}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('LLM 响应顶层不是对象');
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

export function createClassifier({ transport, loadConfig, enrichEntries }) {
  async function classifyOnce(entries, titles, config, customPrompt, signal) {
    const prompt =
      buildPrompt(entries, titles, config.miscFolderName, config.miscFolderEnabled) +
      (customPrompt
        ? '\n\n用户补充规则（优先级最高，与上方规则冲突时以本节为准）：\n' + customPrompt
        : '');
    const { content } = await transport.complete(
      config,
      [{ role: 'user', content: prompt }],
      { signal },
    );

    if (entries.length === 1) {
      let raw;
      try {
        raw = parseObject(content);
      } catch {
        raw = parseArray(content);
      }
      return [verdictOf(raw[0] ?? {}, titles)];
    }

    const parsed = parseArray(content);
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

  // 只对可恢复错误做拆分；配置/鉴权/中止直接上抛。
  async function classifyAligned(entries, titles, config, customPrompt, signal) {
    try {
      return await classifyOnce(entries, titles, config, customPrompt, signal);
    } catch (err) {
      if (entries.length <= 1) throw err;
      if (err?.kind && !SPLITTABLE_KINDS.has(err.kind)) throw err;
      const middle = Math.floor(entries.length / 2);
      const [left, right] = await Promise.all([
        classifyAligned(entries.slice(0, middle), titles, config, customPrompt, signal),
        classifyAligned(entries.slice(middle), titles, config, customPrompt, signal),
      ]);
      return [...left, ...right];
    }
  }

  async function classify(entries, titles, { customPrompt = '', signal } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) return [];
    const config = await loadConfig();
    const enriched = await enrichEntries(entries);
    return classifyAligned(enriched, titles, config, customPrompt, signal);
  }

  return { classify };
}
