// User configuration persisted in chrome.storage.local.
// Single source of truth for LLM endpoint and tidy behavior.

const DEFAULTS = Object.freeze({
  llmBaseUrl: 'https://api.deepseek.com/v1',
  llmApiKey: '',
  llmModel: 'deepseek-chat',
  // Confidence below this stays in the source folder.
  confidenceThreshold: 0.6,
  // Optional catch-all folder; disabled keeps low-confidence items in place.
  miscFolderEnabled: false,
  miscFolderName: '杂项',
  // Max items sent to the LLM per request.
  batchSize: 40,
});

export async function loadConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export function saveConfig(partial) {
  return chrome.storage.local.set(partial);
}

// LLM endpoints vary by user, so the manifest declares optional host permissions
// and we promote the configured origin on demand (test button / first classify).
export async function ensureLlmOriginAllowed(baseUrl) {
  const origin = /^https?:\/\//.test(baseUrl) ? new URL(baseUrl).origin + '/*' : null;
  if (!origin) throw new Error(`Base URL 非法：${baseUrl}`);
  const granted = await chrome.permissions.contains({ origins: [origin] });
  if (granted) return;
  const ok = await chrome.permissions.request({ origins: [origin] });
  if (!ok) throw new Error('未授权访问 LLM 端点（浏览器弹窗被拒绝）');
}
