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
  }));

  const miscRule = miscEnabled
    ? `- 完全无法归类时才可使用「${miscFolderName}」`
    : `- 没有合适类别时 category 填 null（条目将留在原地）`;

  return [
    '你是B站收藏夹整理助手。为下列每个条目选择一个最合适的收藏夹类别。',
    '',
    '可用类别：',
    folderList,
    '',
    '规则：',
    '- 优先匹配语义最贴切的现有类别；确实都不适合时，可以提出一个新的中文类别名（2-6字，概括性，不要与现有类别重复）。',
    '- 同一新类别可被多个条目复用。',
    '- 判断依据只用给出的元数据；不确定时置信度给低分。',
    miscRule,
    '',
    '只输出 JSON 数组，每项格式：',
    '{"index":<序号>,"category":"<类别名或null>","confidence":<0到1的小数>,"reason":"<一句话理由>"}',
    '',
    '条目列表：',
    JSON.stringify(items),
  ].join('\n');
}

async function chatCompletion(config, prompt) {
  const resp = await fetch(`${config.llmBaseUrl}/chat/completions`, {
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
  if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}: ${await resp.text()}`);
  const json = await resp.json();
  return json.choices?.[0]?.message?.content ?? '';
}

// Tolerant extraction of the first JSON array in a response.
export function parseVerdicts(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) throw new Error(`LLM 响应不含 JSON 数组: ${text.slice(0, 120)}`);
  const arr = JSON.parse(text.slice(start, end + 1));
  return arr.filter((v) =>
    typeof v.index === 'number'
    && (v.category === null || typeof v.category === 'string')
    && typeof v.confidence === 'number');
}

// Classify one batch; returns verdicts aligned to input order.
export async function classifyBatch(entries, existingFolders, configOverride) {
  const cfg = configOverride ?? await loadConfig();
  const prompt = buildPrompt(entries, existingFolders, cfg.miscFolderName, cfg.miscFolderEnabled);
  const text = await chatCompletion(cfg, prompt);
  const byIndex = new Map(parseVerdicts(text).map((v) => [v.index, v]));
  // Missing verdicts -> unclassified rather than crashing the run.
  return entries.map((_, i) => byIndex.get(i) ?? { index: i, category: null, confidence: 0, reason: 'LLM 未返回该条' });
}
