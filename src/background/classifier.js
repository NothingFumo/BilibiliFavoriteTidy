// LLM classifier via OpenAI-compatible chat completions.
// Input: entry metadata only (title/intro/up/tid/duration). No subtitles, no transcripts.

import { loadConfig } from '../shared/config.js';

function buildPrompt(entries, existingFolders, miscFolderName, miscEnabled) {
  const folderList = existingFolders.map((f) => `- ${f.title}（现有收藏夹，优先复用）`).join('\n');
  const items = entries.map((e, i) => ({
    index: i,
    title: e.title,
    intro: (e.intro || '').slice(0, 200),
    upper: e.upper?.name ?? '',
    duration_sec: e.duration ?? null,
    ...(e.tname ? { 分区: e.tname } : {}),
    ...(e.tags?.length ? { 标签: e.tags.slice(0, 8) } : {}),
    // 页面自动化路线附加信号
    ...(e.playText ? { plays: e.playText } : {}),
    ...(e.danmakuText ? { danmaku: e.danmakuText } : {}),
    ...(e.favAt ? { faved_at: e.favAt } : {}),
  }));

  const miscRule = miscEnabled
    ? `- 完全无法归类时才可使用「${miscFolderName}」`
    : `- 没有合适类别时 category 填 null（条目将留在原地）`;

  return [
    '你是B站收藏夹整理助手。为下列每个条目选择一个最合适的收藏夹类别。',
    '',
    '可用类别（category 字段只能取这些名字，或提出一个全新的中文类别名）：',
    folderList,
    '',
    '规则：',
    '- 综合分析所有信号，不要只看标题：标题关键词 + UP 主身份（同一 UP 常专注同一领域）+ 简介内容 + 视频时长（长视频多为教程/纪录片，短视频多为切片/混剪）。',
    '- category 必须与上面列出的类别名逐字一致（不要改写、缩写、加序号）。',
    '- 优先匹配语义最贴切的现有类别；确实都不适合时，才提出新的中文类别名（2-6字，概括性，不与现有重复）。',
    '- 同一新类别可被多个条目复用。',
    '- 判断依据只用给出的元数据；不确定时 confidence 给低分（0.3 以下）。',
    '- confidence 是 0 到 1 的小数。',
    miscRule,
    '',
    '只输出 JSON 数组，不要输出其他文字。每项格式：',
    '{"index":<序号>,"category":"<类别名或null>","confidence":<0到1小数>,"reason":"<一句话理由>"}',
    '示例输出：',
    '[{"index":0,"category":"编程","confidence":0.9,"reason":"标题为前端教程"}]',
    '',
    '条目列表（index 从 0 开始，与下面顺序一一对应）：',
    JSON.stringify(items),
  ].join('\n');
}

async function chatCompletion(config, prompt) {
  let resp;
  try {
    resp = await fetch(`${config.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.llmApiKey}`,
      },
      body: JSON.stringify({
        model: config.llmModel,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
      }),
    });
  } catch (err) {
    // TypeError: Failed to fetch == CORS 拦截或网络不可达
    throw new Error(`无法连接 LLM 端点（${err.message}）。若为 CORS 拦截：该端点未返回跨域头，扩展无法直连，请换支持 CORS 的服务。`);
  }
  if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const json = await resp.json();
  return json.choices?.[0]?.message?.content ?? '';
}

// Tolerant extraction of the first JSON array, with per-item normalization.
function parseVerdicts(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) throw new Error(`LLM 响应不含 JSON 数组: ${text.slice(0, 120)}`);
  let arr;
  try { arr = JSON.parse(text.slice(start, end + 1)); }
  catch { throw new Error(`LLM 响应 JSON 解析失败: ${text.slice(start, Math.min(start + 120, end + 1))}`); }
  if (!Array.isArray(arr)) throw new Error('LLM 响应顶层不是数组');

  const out = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    // index: accept number or numeric string
    const index = typeof raw.index === 'number' ? raw.index
      : (typeof raw.index === 'string' && /^\d+$/.test(raw.index) ? Number(raw.index) : NaN);
    if (!Number.isInteger(index)) continue;
    // category: null or any string (trimmed; empty string -> null)
    const category = raw.category == null ? null
      : (typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : null);
    // confidence: number, or numeric string; clamp to [0,1]; percent scale (>1) rescaled /100
    let confidence = typeof raw.confidence === 'number' ? raw.confidence
      : (typeof raw.confidence === 'string' && raw.confidence !== '' && !Number.isNaN(Number(raw.confidence)) ? Number(raw.confidence) : NaN);
    if (Number.isNaN(confidence)) continue;
    if (confidence > 1) confidence = confidence > 10 ? confidence / 100 : confidence / 10;
    confidence = Math.min(1, Math.max(0, confidence));
    out.push({ index, category, confidence, reason: String(raw.reason ?? '') });
  }
  return out;
}

// Classify one batch; returns verdicts aligned to input order.
export async function classifyBatch(entries, existingFolders, configOverride) {
  const cfg = configOverride ?? await loadConfig();
  const prompt = buildPrompt(entries, existingFolders, cfg.miscFolderName, cfg.miscFolderEnabled);
  const text = await chatCompletion(cfg, prompt);

  // Fuzzy-fix category names against the known folder titles: LLM 输出可能
  // 带序号/空格/轻微改写；无法对上任何现有夹时才视为新类别。
  const knownTitles = existingFolders.map((f) => f.title);
  const normalize = (s) => String(s).replace(/^[\d.、\s-]+/, '').replace(/[「」\[\]【】]/g, '').trim();
  const byNorm = new Map(knownTitles.map((t) => [normalize(t), t]));
  const fixCategory = (cat) => {
    if (!cat) return cat;
    if (knownTitles.includes(cat)) return cat;
    const n = normalize(cat);
    if (byNorm.has(n)) return byNorm.get(n);
    // substring match either direction (LLM 截断或扩展了名字)
    for (const t of knownTitles) {
      const tn = normalize(t);
      if (tn && (tn.includes(n) || n.includes(tn))) return t;
    }
    return cat; // genuinely new
  };

  const parsed = parseVerdicts(text).map((v) => ({ ...v, category: fixCategory(v.category) }));
  const byIndex = new Map(parsed.map((v) => [v.index, v]));
  // Missing verdicts -> unclassified rather than crashing the run.
  return entries.map((_, i) => byIndex.get(i)
    ?? { index: i, category: null, confidence: 0, reason: 'LLM 未返回该条' });
}
