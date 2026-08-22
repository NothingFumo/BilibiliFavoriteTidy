// Minimal cookie access for api.bilibili.com.
// SESSDATA authenticates reads; bili_jct is the csrf token for writes.

export async function getBilibiliCookies() {
  const [sessdata, jct] = await Promise.all([
    chrome.cookies.get({ url: 'https://www.bilibili.com', name: 'SESSDATA' }),
    chrome.cookies.get({ url: 'https://www.bilibili.com', name: 'bili_jct' }),
  ]);
  return { sessdata: sessdata?.value ?? null, csrf: jct?.value ?? null };
}

export function isLoggedIn(cookies) {
  return Boolean(cookies.sessdata && cookies.csrf);
}
