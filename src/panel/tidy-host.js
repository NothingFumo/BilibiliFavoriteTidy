// 侧边栏宿主客户端：确保 offscreen 存在、按 seq 去重订阅宿主消息、发送控制指令。
// 侧边栏只作视图与控制器；轮次的生命周期归 offscreen 宿主。

import { loadConfig } from '../shared/config.js';

async function ensureHost() {
  const response = await chrome.runtime.sendMessage({ type: 'ensureTidyHost' });
  if (!response?.ok) throw new Error(response?.error ?? '整理宿主启动失败');
}

function sendToHost(message) {
  return chrome.runtime.sendMessage(message);
}

function isHostMessage(msg) {
  return msg?.type === 'TIDY_HOST_MESSAGE' && typeof msg.seq === 'number';
}

export async function connectTidyHost({ onMessage, onState = () => {} }) {
  let lastSeq = 0;
  let attached = false;
  let pending = [];

  function receive(message) {
    if (!isHostMessage(message) || message.seq <= lastSeq) return;
    lastSeq = message.seq;
    onMessage(message);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!isHostMessage(msg)) return false;
    if (!attached) {
      pending.push(msg);
      return false;
    }
    receive(msg);
    return false;
  });

  await ensureHost();
  const snapshot = await sendToHost({ type: 'TIDY_ATTACH' });
  if (!snapshot || typeof snapshot !== 'object') throw new Error('整理宿主未响应');

  for (const message of snapshot.messages ?? []) receive(message);
  lastSeq = Math.max(lastSeq, Number(snapshot.seq) || 0);
  attached = true;
  const queued = pending;
  pending = [];
  for (const message of queued) receive(message);

  onState({ running: Boolean(snapshot.running), paused: Boolean(snapshot.paused) });

  return {
    async start({ source, customPrompt = '' }) {
      const config = await loadConfig();
      const response = await sendToHost({
        type: 'TIDY_START',
        source,
        batchSize: config.batchSize,
        customPrompt,
      });
      if (!response?.ok) throw new Error(response?.error ?? '启动整理失败');
      return response;
    },
    pause: () => sendToHost({ type: 'TIDY_PAUSE' }),
    resume: () => sendToHost({ type: 'TIDY_RESUME' }),
    abort: () => sendToHost({ type: 'TIDY_ABORT' }),
  };
}
