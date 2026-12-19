// 跨上下文消息协议：宿主控制、背景路由、页面桥与分类取消握手共用同一套 wire 契约。
// 不接触 chrome.*；各上下文入口通过 adapter 注入实际发送与调用。

const HOST_CONTROL_TYPES = Object.freeze({
  start: 'TIDY_START',
  attach: 'TIDY_ATTACH',
  pause: 'TIDY_PAUSE',
  resume: 'TIDY_RESUME',
  abort: 'TIDY_ABORT',
});
const HOST_ACTION_BY_TYPE = new Map(
  Object.entries(HOST_CONTROL_TYPES).map(([action, type]) => [type, action]),
);
const PAGE_BRIDGE_TARGETS = Object.freeze({
  query: 'tabs',
  sendMessage: 'tabs',
  get: 'tabs',
  update: 'tabs',
  executeScript: 'scripting',
});

export function buildHostControl(action, payload = {}) {
  const type = HOST_CONTROL_TYPES[action];
  if (!type) throw new Error(`未知宿主控制动作：${String(action)}`);
  if (action !== 'start') return { type };

  const parsed = parseHostControl({
    type,
    source: payload?.source,
    batchSize: payload?.batchSize,
    customPrompt: payload?.customPrompt,
  });
  const message = { type, source: parsed.payload.source };
  if (parsed.payload.batchSize !== undefined) message.batchSize = parsed.payload.batchSize;
  message.customPrompt = parsed.payload.customPrompt;
  return message;
}

export function parseHostControl(msg) {
  const action = HOST_ACTION_BY_TYPE.get(msg?.type);
  if (!action) return null;
  if (action !== 'start') return { action, payload: {} };

  const source = msg.source;
  if (!source || typeof source !== 'object') throw new Error('缺少源夹信息');
  let batchSize;
  if (msg.batchSize !== undefined) {
    batchSize = Number(msg.batchSize);
    if (!Number.isFinite(batchSize) || batchSize < 1) throw new Error('batchSize 无效');
  }
  const customPrompt = msg.customPrompt ?? '';
  if (typeof customPrompt !== 'string') throw new Error('customPrompt 必须为字符串');
  return { action, payload: { source, batchSize, customPrompt } };
}

export function createHostRouter(host, { onAbort = () => {} } = {}) {
  function handles(msg) {
    return HOST_ACTION_BY_TYPE.has(msg?.type);
  }

  async function dispatch(msg) {
    if (!handles(msg)) return undefined;
    let parsed;
    try {
      parsed = parseHostControl(msg);
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
    if (parsed.action === 'abort') onAbort();
    return host[parsed.action](parsed.payload);
  }

  return { handles, dispatch };
}

export function buildHostFrame(seq, kind, payload) {
  if (!Number.isFinite(seq)) throw new Error('宿主消息 seq 无效');
  if (typeof kind !== 'string' || !kind) throw new Error('宿主消息 kind 无效');
  return { type: 'TIDY_HOST_MESSAGE', seq, kind, payload };
}

export function parseHostFrame(msg) {
  if (
    msg?.type !== 'TIDY_HOST_MESSAGE' ||
    typeof msg.seq !== 'number' ||
    !Number.isFinite(msg.seq)
  ) {
    return null;
  }
  return { seq: msg.seq, kind: msg.kind, payload: msg.payload };
}

export function buildListFoldersMessage() {
  return { type: 'listFolders' };
}

export function buildEnsureHostMessage() {
  return { type: 'ensureTidyHost' };
}

export function createBackgroundRouter({
  listFolders,
  ensureHost,
  classify,
  cancelClassify,
  tabsCall,
}) {
  const routes = new Map([
    ['listFolders', () => listFolders()],
    ['ensureTidyHost', () => ensureHost()],
    ['classify', classify],
    ['cancelClassify', cancelClassify],
    ['tabsCall', tabsCall],
  ]);

  function handles(msg) {
    return routes.has(msg?.type);
  }

  function dispatch(msg) {
    const handler = routes.get(msg?.type);
    return handler ? handler(msg) : undefined;
  }

  return { handles, dispatch };
}

export function pageBridgeTarget(method) {
  const target = PAGE_BRIDGE_TARGETS[String(method ?? '')];
  if (!target) throw new Error(`未知页面桥方法：${String(method ?? '')}`);
  return target;
}

export function buildPageBridgeMessage(method, args = []) {
  pageBridgeTarget(method);
  if (!Array.isArray(args)) throw new Error(`页面桥参数必须是数组：${String(method ?? '')}`);
  return { type: 'tabsCall', method, args };
}

export function parsePageBridgeMessage(msg) {
  if (!msg || msg.type !== 'tabsCall') throw new Error('页面桥消息类型无效');
  const target = pageBridgeTarget(msg.method);
  if (!Array.isArray(msg.args)) throw new Error(`页面桥参数必须是数组：${String(msg.method ?? '')}`);
  return { method: msg.method, args: msg.args, target };
}

export function buildClassifyMessage({ entries, titles, customPrompt = '', requestId }) {
  if (!Array.isArray(entries)) throw new Error('分类 entries 必须为数组');
  if (!Array.isArray(titles)) throw new Error('分类 titles 必须为数组');
  if (typeof customPrompt !== 'string') throw new Error('分类 customPrompt 必须为字符串');
  if (typeof requestId !== 'string' || !requestId) throw new Error('分类 requestId 无效');
  return { type: 'classify', entries, titles, customPrompt, requestId };
}

export function parseClassifyMessage(msg) {
  if (!msg || msg.type !== 'classify') throw new Error('分类消息类型无效');
  return buildClassifyMessage({
    entries: msg.entries,
    titles: msg.titles,
    customPrompt: msg.customPrompt ?? '',
    requestId: msg.requestId,
  });
}

export function buildCancelClassifyMessage(requestId) {
  if (typeof requestId !== 'string' || !requestId) throw new Error('取消分类 requestId 无效');
  return { type: 'cancelClassify', requestId };
}

export function parseCancelClassifyMessage(msg) {
  if (!msg || msg.type !== 'cancelClassify') throw new Error('取消分类消息类型无效');
  if (typeof msg.requestId !== 'string' || !msg.requestId) throw new Error('取消分类 requestId 无效');
  return msg.requestId;
}

export function createClassifyRequester({ send, now = () => Date.now() } = {}) {
  if (typeof send !== 'function') throw new Error('分类请求器需要 send');
  let nextId = 0;
  const active = new Set();

  async function classify(entries, titles, { customPrompt = '' } = {}) {
    nextId += 1;
    const requestId = `classify-${now()}-${nextId}`;
    const request = buildClassifyMessage({ entries, titles, customPrompt, requestId });
    active.add(requestId);
    try {
      const response = await send(request);
      if (!response?.ok) throw new Error(response?.error ?? '分类失败');
      return {
        verdicts: response.verdicts ?? [],
        warnings: Array.isArray(response.warnings) ? response.warnings : [],
      };
    } finally {
      active.delete(requestId);
    }
  }

  function cancelAll() {
    for (const requestId of active) {
      Promise.resolve(send(buildCancelClassifyMessage(requestId))).catch(() => {});
    }
  }

  return { classify, cancelAll };
}

export function createClassifyResponder({ classify }) {
  if (typeof classify !== 'function') throw new Error('分类响应器需要 classify');
  const controllers = new Map();

  async function handleClassify(msg) {
    const request = parseClassifyMessage(msg);
    const controller = new AbortController();
    controllers.set(request.requestId, controller);
    try {
      const result = await classify(request.entries, request.titles, {
        customPrompt: request.customPrompt,
        signal: controller.signal,
      });
      return {
        ok: true,
        verdicts: result?.verdicts ?? [],
        warnings: Array.isArray(result?.warnings) ? result.warnings : [],
      };
    } finally {
      controllers.delete(request.requestId);
    }
  }

  async function handleCancel(msg) {
    const requestId = parseCancelClassifyMessage(msg);
    const controller = controllers.get(requestId);
    if (!controller) return { ok: true, cancelled: false };
    controller.abort();
    return { ok: true, cancelled: true };
  }

  return { handleClassify, handleCancel };
}
