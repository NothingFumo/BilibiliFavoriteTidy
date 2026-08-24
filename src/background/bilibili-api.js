// Rate limiter + risk-control backoff for Bilibili web API calls.
// All writes and paged reads funnel through `call` so pacing is centralized.

const WRITE_INTERVAL_MS = 1200; // 写接口风控底线；连续建夹时 1s 仍会触发 412
// 只读接口（view/tags/列表）实测可承受更高频；400ms 已留足安全余量，
// enrich 的两次串行 GET 从 ~2.4s 缩到 ~0.8s
const READ_INTERVAL_MS = 400;
const RISK_CODES = new Set([412, -352, -412]); // HTTP 412 / bilibili risk codes

let lastWriteAt = 0;
let lastReadAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pace(isWrite) {
  const now = Date.now();
  // 写操作与上一次读也要拉开写间隔距离（读→写方向）；写→读方向由
  // lastReadAt=now 保证下一个读自然等满 READ_INTERVAL_MS
  const last = isWrite ? Math.max(lastWriteAt, lastReadAt) : lastReadAt;
  const minInterval = isWrite ? WRITE_INTERVAL_MS : READ_INTERVAL_MS;
  const wait = last + minInterval - now;
  if (wait > 0) await sleep(wait);
  if (isWrite) { lastWriteAt = Date.now(); lastReadAt = Date.now(); }
  else lastReadAt = Date.now();
}

// Exponential backoff on rate-limit / risk responses.
export async function withBackoff(fn, { maxRetries = 4, baseDelayMs = 3000 } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!RISK_CODES.has(err?.code) || attempt >= maxRetries) throw err;
      await sleep(baseDelayMs * 2 ** attempt + Math.random() * 500);
      attempt += 1;
    }
  }
}

class ApiError extends Error {
  constructor(code, message) {
    super(`bilibili api ${code}: ${message}`);
    this.code = code;
  }
}

export async function call(url, { method = 'GET', body, cookies } = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
    'Referer': 'https://www.bilibili.com/',
  };
  let payload;
  if (method === 'GET') {
    if (cookies.sessdata) headers['Cookie'] = `SESSDATA=${cookies.sessdata}`;
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (cookies.sessdata) headers['Cookie'] = `SESSDATA=${cookies.sessdata}`;
    payload = body;
  }

  await pace(method !== 'GET');
  const resp = await fetch(url, { method, headers, body: payload });
  if (resp.status === 412) {
    const err = new Error('risk control (http 412)');
    err.code = 412;
    throw err;
  }
  const json = await resp.json();
  if (json.code !== 0) throw new ApiError(json.code, json.message ?? 'unknown');
  return json.data;
}
