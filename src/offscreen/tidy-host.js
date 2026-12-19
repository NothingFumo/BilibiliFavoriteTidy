// 轮次宿主：管理唯一一轮整理的生命周期、带序号消息缓冲与重连快照。
// 不接触 chrome.*；runner 工厂与消息广播由调用方注入。

export function createTidyHost({ createRunner, broadcast = () => {} }) {
  let running = false;
  let paused = false;
  let seq = 0;
  let buffer = [];
  let runHandle = null;

  function publish(kind, payload) {
    seq += 1;
    const message = { seq, kind, payload };
    buffer.push(message);
    try {
      broadcast({ type: 'TIDY_HOST_MESSAGE', ...message });
    } catch {
      // 广播失败不中断轮次
    }
  }

  async function start({ source, batchSize, customPrompt = '' } = {}) {
    if (running) return { ok: false, error: '已有一轮整理在进行中' };
    if (!source || typeof source !== 'object') return { ok: false, error: '缺少源夹信息' };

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

  async function handleMessage(msg) {
    switch (msg?.type) {
      case 'TIDY_START':
        return start(msg);
      case 'TIDY_ATTACH':
        return attach();
      case 'TIDY_PAUSE':
        return pause();
      case 'TIDY_RESUME':
        return resume();
      case 'TIDY_ABORT':
        return abort();
      default:
        return undefined;
    }
  }

  return { handleMessage };
}
