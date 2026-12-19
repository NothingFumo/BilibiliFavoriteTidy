import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, saveConfig } from '../src/shared/config.js';

test('customPrompt 有默认值并可经配置模块保存与读取', async () => {
  const stored = {};
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          const result = {};
          for (const key of keys) {
            if (key in stored) result[key] = stored[key];
          }
          return result;
        },
        async set(patch) {
          Object.assign(stored, patch);
        },
      },
    },
  };
  try {
    const initial = await loadConfig();
    assert.equal(initial.customPrompt, '');

    await saveConfig({ customPrompt: '优先按 UP 主归类' });
    const next = await loadConfig();
    assert.equal(next.customPrompt, '优先按 UP 主归类');
  } finally {
    delete globalThis.chrome;
  }
});
