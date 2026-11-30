// B 站只读接口：限速 + 风控退避。
// 写操作（建夹/移动）已全部走页面 UI，本模块不再提供 POST 或 csrf。

const READ_INTERVAL_MS = 400;
const RISK_CODES = new Set([412, -352, -412]);

let lastReadAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pace() {
  const wait = lastReadAt + READ_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastReadAt = Date.now();
}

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
    this.name = 'ApiError';
    this.code = code;
  }
}

export async function call(url, { cookies } = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
    Referer: 'https://www.bilibili.com/',
  };
  if (cookies?.sessdata) headers.Cookie = `SESSDATA=${cookies.sessdata}`;

  await pace();
  const response = await fetch(url, { method: 'GET', headers });
  if (response.status === 412) {
    const err = new Error('risk control (http 412)');
    err.code = 412;
    throw err;
  }
  const json = await response.json();
  if (json.code !== 0) throw new ApiError(json.code, json.message ?? 'unknown');
  return json.data;
}
