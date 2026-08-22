// Minimal cookie access for api.bilibili.com.
// SESSDATA authenticates reads; bili_jct is the csrf token for writes.

export async function getBilibiliCookies() {
  // B 站把 SESSDATA/bili_jct 设在 .bilibili.com 域；任一子域 URL 都能读到。
  // 优先 www，缺失时再探 space/api（个别浏览器策略下分区 cookie 可能按域隔离）。
  const [sessdata, jct, sessdataSpace, jctSpace] = await Promise.all([
    chrome.cookies.get({ url: 'https://www.bilibili.com', name: 'SESSDATA' }),
    chrome.cookies.get({ url: 'https://www.bilibili.com', name: 'bili_jct' }),
    chrome.cookies.get({ url: 'https://space.bilibili.com', name: 'SESSDATA' }),
    chrome.cookies.get({ url: 'https://space.bilibili.com', name: 'bili_jct' }),
  ]);
  return {
    sessdata: sessdata?.value ?? sessdataSpace?.value ?? null,
    csrf: jct?.value ?? jctSpace?.value ?? null,
  };
}

export function isLoggedIn(cookies) {
  return Boolean(cookies.sessdata && cookies.csrf);
}
