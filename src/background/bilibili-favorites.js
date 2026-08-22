// Bilibili favorites domain operations.
// Endpoints per bilibili-API-collect (docs/fav/info.md, list.md, action.md).

import { ApiError, call, withBackoff } from './bilibili-api.js';

const API = 'https://api.bilibili.com';

// All folders created by the logged-in user (includes private + default).
// data=null means the SESSDATA cookie is missing/expired (code still 0).
export async function listOwnFolders(cookies, upMid) {
  const data = await withBackoff(() =>
    call(`${API}/x/v3/fav/folder/created/list-all?up_mid=${upMid}&type=0`, { cookies }));
  if (!data) throw new Error('SESSDATA 已失效（接口返回空数据），请重新登录 bilibili.com');
  return data.list ?? [];
}

// All entries of one folder, paged (ps<=20), auto-follows has_more.
// sinceTs (unix seconds): stop paging early once fav_time drops below it
// (list is ordered newest-first by default), enabling incremental runs.
export async function listFolderContents(folderId, cookies, { sinceTs } = {}) {
  const items = [];
  let pn = 1;
  for (;;) {
    const url = `${API}/x/v3/fav/resource/list?media_id=${folderId}&pn=${pn}&ps=20&platform=web`;
    const page = await withBackoff(() => call(url, { cookies }));
    const medias = page.medias ?? [];
    for (const it of medias) {
      if (sinceTs && it.fav_time && it.fav_time < sinceTs) return items;
      items.push(it);
    }
    if (!page.has_more) break;
    pn += 1;
  }
  return items;
}

export async function createFolder(title, privacy, cookies) {
  if (!cookies.csrf) throw new Error('缺少 bili_jct（未登录或登录态过期），无法执行写操作');
  return withBackoff(() => call(`${API}/x/v3/fav/folder/add`, {
    method: 'POST',
    cookies,
    body: new URLSearchParams({ title, privacy: String(privacy), csrf: cookies.csrf }),
  }));
}

const RES_TYPE_VIDEO = 2; // 视频稿件

function resourceParam(items) {
  // "avid:2" comma-joined; only video entries are movable in practice.
  return items.map((it) => `${it.id}:${RES_TYPE_VIDEO}`).join(',');
}

export async function moveResources(srcFolderId, dstFolderId, mid, items, cookies) {
  if (!cookies.csrf) throw new Error('缺少 bili_jct（未登录或登录态过期），无法执行写操作');
  return withBackoff(() => call(`${API}/x/v3/fav/resource/move`, {
    method: 'POST',
    cookies,
    body: new URLSearchParams({
      src_media_id: String(srcFolderId),
      tar_media_id: String(dstFolderId),
      mid: String(mid),
      resources: resourceParam(items),
      platform: 'web',
      csrf: cookies.csrf,
    }),
  }));
}

export async function removeResources(folderId, items, cookies) {
  if (!cookies.csrf) throw new Error('缺少 bili_jct（未登录或登录态过期），无法执行写操作');
  return withBackoff(() => call(`${API}/x/v3/fav/resource/batch-del`, {
    method: 'POST',
    cookies,
    body: new URLSearchParams({
      resources: resourceParam(items),
      media_id: String(folderId),
      platform: 'web',
      csrf: cookies.csrf,
    }),
  }));
}

export { ApiError };
