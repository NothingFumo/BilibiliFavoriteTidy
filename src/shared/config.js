// User configuration persisted in chrome.storage.local.
// Single source of truth for LLM endpoint and tidy behavior.

const DEFAULTS = Object.freeze({
  llmBaseUrl: '',      // 必须由用户手动填写，不预置任何厂商端点
  llmApiKey: '',
  llmModel: '',
  miscFolderEnabled: false,
  miscFolderName: '杂项',
  customPrompt: '',
  // 每次分类请求打包的条目数。1 = 逐条（最稳）；设为较大值（如 40）
  // 即把一整页条目合并为一次请求。批量省 token（固定前缀只发一次）
  // 但单次失败影响整批——解析失败会自动对半拆分重试兜底。
  batchSize: 1,
});

export async function loadConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export function saveConfig(partial) {
  return chrome.storage.local.set(partial);
}

