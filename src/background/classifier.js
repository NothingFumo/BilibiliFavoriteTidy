// LLM classifier via OpenAI-compatible chat completions.
// Input: entry metadata only (title/intro/up/tid/duration). No subtitles, no transcripts.

import { loadConfig } from '../shared/config.js';

function buildPrompt(entries, existingFolders, miscFolderName, miscEnabled) {
  const folderList = existingFolders.map((f) => `- ${f.title}（现有收藏夹，优先复用）`).join('\n');
  // 字段统一中文键，与 prompt 语言一致；页面路线附加播放/弹幕/收藏时间信号
  const item = entries.map((e) => ({
    标题: e.title,
    ...(e.intro ? { 简介: String(e.intro).slice(0, 200) } : {}),
    ...(e.upper?.name ? { UP主: e.upper.name } : {}),
    ...(e.duration != null ? { 时长秒: e.duration } : {}),
    ...(e.tname ? { 分区: e.tname } : {}),
    ...(e.tags?.length ? { 标签: e.tags.slice(0, 8) } : {}),
    ...(e.playText ? { 播放量: e.playText } : {}),
    ...(e.danmakuText ? { 弹幕: e.danmakuText } : {}),
    ...(e.favAt ? { 收藏于: e.favAt } : {}),
  }));

  const miscRule = miscEnabled
    ? `- 完全无法归类时才可使用「${miscFolderName}」`
    : `- 没有合适类别时 category 填 null（条目将留在原地）`;

  return [
    '你是B站收藏夹整理助手。为下列条目选择一个最合适的收藏夹类别。',
    '',
    '可用类别（category 字段只能取这些名字，或提出一个全新的中文类别名）：',
    folderList,
    '',
    '规则：',
    '- 综合分析所有信号，不要只看标题：标题关键词 + UP 主身份（同一 UP 常专注同一领域）+ 简介内容 + 视频时长（长视频多为教程/纪录片，短视频多为切片/混剪）。',
    '- category 必须与上面列出的类别名逐字一致（不要改写、缩写、加序号）。',
    '- 优先匹配语义最贴切的现有类别；确实都不适合时，才提出新的中文类别名（2-6字，概括性，不与现有重复）。',
    '- 判断依据只用给出的元数据。',
    miscRule,
    '',
    '只输出一个 JSON 对象，不要输出其他文字。格式：',
    '{"category":"<类别名或null>","reason":"<一句话理由>"}',
    '示例输出：',
    '{"category":"编程","reason":"标题为前端教程"}',
    '',
    '条目：',
    JSON.stringify(item[0] ?? {}),
  ].join('\n');
}

const CHAT_TIMEOUT_MS = 90_000;            // LLM 生成慢；超时好过无限挂起
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [3000, 6000];      // 瞬时抖动退避重试两次

async function chatCompletionOnce(config, prompt) {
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
      reasoning: { enabled: true }, // 与测试连接一致，覆盖推理通道
    }),
    signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const err = new Error(`LLM HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    err.retryable = RETRYABLE_STATUS.has(resp.status);
    throw err;
  }
  const json = await resp.json();
  return json.choices?.[0]?.message?.content ?? '';
}

// 不稳定网关的典型表现：有时回 5xx，有时直接掐断 TCP（客户端看到
// TypeError: Failed to fetch == 连接重置/DNS/TLS 失败/服务端断连）。
// 注意：本扩展声明了 <all_urls> host_permissions，扩展上下文 fetch 不受
// CORS 限制，此类失败与 CORS 无关，属网络层瞬断 —— 自动重试即可恢复。
async function chatCompletion(config, prompt) {
  // 配置缺失时给出明确指引，而不是让空 URL 的 fetch 变成难懂的
  // 「Failed to fetch」（fetch 相对/非法 URL 会直接抛 TypeError）
  const missing = [
    !config.llmBaseUrl && 'Base URL',
    !config.llmApiKey && 'API Key',
    !config.llmModel && '模型名',
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`LLM 未配置（缺 ${missing.join('、')}）：请点面板右上角「设置」填写后保存`);
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt - 1]));
    try {
      return await chatCompletionOnce(config, prompt);
    } catch (err) {
      lastErr = err;
      const transient = err.retryable || err instanceof TypeError
        || err.name === 'TimeoutError' || err.name === 'AbortError';
      if (!transient) break; // 4xx 配置类错误（401/404 等）重试无意义
    }
  }
  if (lastErr instanceof TypeError) {
    const url = config.llmBaseUrl || '';
    // 非法/空 URL 的 fetch 同样抛 TypeError——与真实网络故障区分开
    if (!/^https?:\/\//.test(url)) {
      throw new Error(`Base URL 无效（当前：${url ? `「${url}」` : '为空'}）：需以 https:// 开头的完整地址（如 https://xxx/v1）。请到「设置」修正`);
    }
    throw new Error(`无法连接 LLM 端点 ${url}（已自动重试 ${RETRY_DELAYS_MS.length} 次仍失败）：网络层瞬断——多为该中转服务不稳定或本机网络波动`);
  }
  if (lastErr?.name === 'TimeoutError' || lastErr?.name === 'AbortError') {
    throw new Error(`LLM 请求超时（${CHAT_TIMEOUT_MS / 1000} 秒无响应，含重试）：端点过慢或不可用。`);
  }
  throw lastErr;
}

// Tolerant extraction of the first JSON object, with field normalization.
function parseVerdict(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error(`LLM 响应不含 JSON 对象: ${text.slice(0, 120)}`);
  let obj;
  try { obj = JSON.parse(text.slice(start, end + 1)); }
  catch { throw new Error(`LLM 响应 JSON 解析失败: ${text.slice(start, Math.min(start + 120, end + 1))}`); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('LLM 响应顶层不是对象');

  // category: null or any string (trimmed; empty string -> null)
  const category = obj.category == null ? null
    : (typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : null);
  return { category, reason: String(obj.reason ?? '') };
}

// Fuzzy-fix category names against the known folder titles: LLM 输出可能
// 带序号/空格/轻微改写；无法对上任何现有夹时才视为新类别。
// 导出供缓存命中路径复用——收藏夹改名后旧缓存里的类别名也能被校正。
export function makeFixCategory(existingFolders) {
  const knownTitles = existingFolders.map((f) => f.title);
  const normalize = (s) => String(s).replace(/^[\d.、\s-]+/, '').replace(/[「」\[\]【】]/g, '').trim();
  const byNorm = new Map(knownTitles.map((t) => [normalize(t), t]));
  return (cat) => {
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
}

export async function classifyBatch(entries, existingFolders, configOverride) {
  const cfg = configOverride ?? await loadConfig();
  const prompt = buildPrompt(entries, existingFolders, cfg.miscFolderName, cfg.miscFolderEnabled);
  const text = await chatCompletion(cfg, prompt);
  const fixCategory = makeFixCategory(existingFolders);

  // Missing/failed parse -> unclassified rather than crashing the run.
  const { category, reason } = parseVerdict(text);
  return entries.map((_, i) => ({ index: i, category: fixCategory(category), reason }));
}
