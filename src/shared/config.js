// User configuration persisted in chrome.storage.local.
// Single source of truth for LLM endpoint and tidy behavior.

const DEFAULTS = Object.freeze({
  llmBaseUrl: '',      // 必须由用户手动填写，不预置任何厂商端点
  llmApiKey: '',
  llmModel: '',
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

