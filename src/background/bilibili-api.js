// Rate limiter + risk-control backoff for Bilibili web API calls.
// All writes and paged reads funnel through `call` so pacing is centralized.

const MIN_INTERVAL_MS = 1000; // >=1s between requests
const RISK_CODES = new Set([412, -352, -412]); // HTTP 412 / bilibili risk codes

let lastCallAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pace() {
  const now = Date.now();
  const wait = lastCallAt + MIN_INTERVAL_MS - now;
  if (wait > 0) await sleep(wait);
  lastCallAt = Date.now();
}

// Exponential backoff on rate-limit / risk responses.
export async function withBackoff(fn, { maxRetries = 3, baseDelayMs = 2000 } = {}) {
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

export class ApiError extends Error {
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

  await pace();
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
