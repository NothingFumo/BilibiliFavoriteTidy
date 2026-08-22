// Resolve the logged-in user's mid via nav API (works with SESSDATA cookie).

import { call, withBackoff } from './bilibili-api.js';

export async function getMyMid(cookies) {
  const data = await withBackoff(() =>
    call('https://api.bilibili.com/x/web-interface/nav', { cookies }));
  return data.mid;
}
