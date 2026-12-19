// B 站只读接口：限速 + 风控退避 + 中止取消。
// 写操作（建夹/移动）已全部走页面 UI，本模块不再提供 POST 或 csrf。

const READ_INTERVAL_MS = 400;
const RISK_CODES = new Set([412, -352, -412]);

let lastReadAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError() {
  const error = new Error('请求已中止');
  error.name = 'AbortError';
  return error;
}

function wait(ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function pace(signal) {
  if (signal?.aborted) throw abortError();
  const waitMs = lastReadAt + READ_INTERVAL_MS - Date.now();
  if (waitMs > 0) await wait(waitMs, signal);
  lastReadAt = Date.now();
}

export async function withBackoff(
  fn,
  { maxRetries = 4, baseDelayMs = 3000, signal } = {},
) {
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) throw abortError();
    try {
      return await fn();
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw abortError();
      if (!RISK_CODES.has(err?.code) || attempt >= maxRetries) throw err;
      await wait(baseDelayMs * 2 ** attempt + Math.random() * 500, signal);
      attempt += 1;
    }
  }
}

class ApiError extends Error {
  constructor(code, message) {
    super(`bilibili api ${code}: ${message}`);
    this.name = 'ApiError';
    this.code = code;
  }
}

export async function call(url, { cookies, signal } = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
    Referer: 'https://www.bilibili.com/',
  };
  if (cookies?.sessdata) headers.Cookie = `SESSDATA=${cookies.sessdata}`;

  await pace(signal);
  const response = await fetch(url, { method: 'GET', headers, signal });
  if (response.status === 412) {
    const err = new Error('risk control (http 412)');
    err.code = 412;
    throw err;
  }
  const json = await response.json();
  if (json.code !== 0) throw new ApiError(json.code, json.message ?? 'unknown');
  return json.data;
}
