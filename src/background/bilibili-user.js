// Resolve the logged-in user's mid via nav API (works with SESSDATA cookie).

import { call, withBackoff } from './bilibili-api.js';

export async function getMyMid(cookies) {
  const data = await withBackoff(() =>
    call('https://api.bilibili.com/x/web-interface/nav', { cookies }));
  if (!data?.isLogin || !data.mid) {
    throw new Error('SESSDATA 已失效（nav 显示未登录），请重新登录 bilibili.com 后刷新面板');
  }
  return data.mid;
}
