// Bilibili favorites read operations.
// 写操作（建夹/移动）已全部改为页面 UI 自动化，不走接口——见 favpage.js。

import { call, withBackoff } from './bilibili-api.js';

const API = 'https://api.bilibili.com';

// All folders created by the logged-in user (includes private + default).
// data=null means the SESSDATA cookie is missing/expired (code still 0).
export async function listOwnFolders(cookies, upMid) {
  const data = await withBackoff(() =>
    call(`${API}/x/v3/fav/folder/created/list-all?up_mid=${upMid}&type=0`, { cookies }));
  if (!data) throw new Error('SESSDATA 已失效（接口返回空数据），请重新登录 bilibili.com');
  return data.list ?? [];
}
