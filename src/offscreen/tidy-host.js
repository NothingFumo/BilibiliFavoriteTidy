// 轮次宿主：管理唯一一轮整理的生命周期、带序号消息缓冲与重连快照。
// 不接触 chrome.*；runner 工厂与消息广播由调用方注入；消息帧由共享协议构造。

import { buildHostFrame } from '../shared/extension-protocol.js';

export function createTidyHost({ createRunner, broadcast = () => {} }) {
  let running = false;
  let paused = false;
  let seq = 0;
  let buffer = [];
  let runHandle = null;

  function publish(kind, payload) {
    seq += 1;
    const message = buildHostFrame(seq, kind, payload);
    buffer.push(message);
    try {
      broadcast(message);
    } catch {
      // 广播失败不中断轮次
    }
  }

  async function start({ source, batchSize, customPrompt = '' } = {}) {
    if (running) return { ok: false, error: '已有一轮整理在进行中' };

    running = true;
    paused = false;
    buffer = [];
    runHandle = null;

    let runner;
    try {
      runner = createRunner({ onEvent: (event) => publish('event', event) });
    } catch (err) {
      running = false;
      return { ok: false, error: String(err?.message ?? err) };
    }

    let handle;
    try {
      handle = runner.start({ source, batchSize, customPrompt });
    } catch (err) {
      running = false;
      return { ok: false, error: String(err?.message ?? err) };
    }

    runHandle = handle;

    Promise.resolve(handle.done)
      .then((report) => publish('report', report))
      .catch((err) => publish('error', String(err?.message ?? err)))
      .finally(() => {
        if (runHandle === handle) {
          running = false;
          paused = false;
          runHandle = null;
        }
      });

    return { ok: true };
  }

  async function attach() {
    return { running, paused, seq, messages: buffer };
  }

  async function pause() {
    if (!runHandle) return { ok: false, error: '没有正在进行的整理' };
    runHandle.pause();
    paused = true;
    return { ok: true, paused };
  }

  async function resume() {
    if (!runHandle) return { ok: false, error: '没有正在进行的整理' };
    runHandle.resume();
    paused = false;
    return { ok: true, paused };
  }

  async function abort() {
    if (!runHandle) return { ok: false, error: '没有正在进行的整理' };
    paused = false;
    runHandle.abort();
    return { ok: true };
  }

  return { start, attach, pause, resume, abort };
}
