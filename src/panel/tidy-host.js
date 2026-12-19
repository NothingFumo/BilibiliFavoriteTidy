// 侧边栏宿主客户端：确保 offscreen 存在、按 seq 去重订阅宿主消息、发送控制指令。
// 侧边栏只作视图与控制器；轮次的生命周期归 offscreen 宿主。

import { loadConfig } from '../shared/config.js';
import {
  buildEnsureHostMessage,
  buildHostControl,
  parseHostFrame,
} from '../shared/extension-protocol.js';

async function ensureHost() {
  const response = await chrome.runtime.sendMessage(buildEnsureHostMessage());
  if (!response?.ok) throw new Error(response?.error ?? '整理宿主启动失败');
}

function sendToHost(message) {
  return chrome.runtime.sendMessage(message);
}

export async function connectTidyHost({ onMessage, onState = () => {} }) {
  let lastSeq = 0;
  let attached = false;
  let pending = [];

  function receive(message) {
    const frame = parseHostFrame(message);
    if (!frame || frame.seq <= lastSeq) return;
    lastSeq = frame.seq;
    onMessage(message);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!parseHostFrame(msg)) return false;
    if (!attached) {
      pending.push(msg);
      return false;
    }
    receive(msg);
    return false;
  });

  await ensureHost();
  const snapshot = await sendToHost(buildHostControl('attach'));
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
      const response = await sendToHost(
        buildHostControl('start', {
          source,
          batchSize: config.batchSize,
          customPrompt,
        }),
      );
      if (!response?.ok) throw new Error(response?.error ?? '启动整理失败');
      return response;
    },
    pause: () => sendToHost(buildHostControl('pause')),
    resume: () => sendToHost(buildHostControl('resume')),
    abort: () => sendToHost(buildHostControl('abort')),
  };
}
