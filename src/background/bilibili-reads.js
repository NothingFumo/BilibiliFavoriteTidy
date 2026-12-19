// B 站读取模块：凭据、账号、收藏夹清单与条目详情补全都收在这里。
// 调用方不再接触 SESSDATA；接口只暴露「账号与清单」「补全条目元数据」两个动作。

import { call, withBackoff } from './bilibili-api.js';

const API = 'https://api.bilibili.com';

async function readSession() {
  const [sessdata, sessdataSpace] = await Promise.all([
    chrome.cookies.get({ url: 'https://www.bilibili.com', name: 'SESSDATA' }),
    chrome.cookies.get({ url: 'https://space.bilibili.com', name: 'SESSDATA' }),
  ]);
  return sessdata?.value ?? sessdataSpace?.value ?? null;
}

async function requireSession() {
  const sessdata = await readSession();
  if (!sessdata) throw new Error('未检测到 SESSDATA，请先登录 bilibili.com');
  return { sessdata };
}

// 当前账号与全部自建收藏夹（含私密与默认夹）。
export async function readAccount() {
  const cookies = await requireSession();
  const nav = await withBackoff(() => call(`${API}/x/web-interface/nav`, { cookies }));
  if (!nav?.isLogin || !nav.mid) {
    throw new Error('SESSDATA 已失效（nav 显示未登录），请重新登录 bilibili.com 后刷新面板');
  }
  const data = await withBackoff(() =>
    call(`${API}/x/v3/fav/folder/created/list-all?up_mid=${nav.mid}&type=0`, { cookies }),
  );
  if (!data) {
    throw new Error('SESSDATA 已失效（接口返回空数据），请重新登录 bilibili.com');
  }
  return { mid: nav.mid, folders: data.list ?? [] };
}

async function enrichOne(entry, cookies, { onWarning, signal } = {}) {
  const result = { ...entry, complete: false };
  if (!entry?.bvid || !String(entry.bvid).startsWith('BV')) return result;

  let viewOk = false;
  let tagsOk = false;
  try {
    const view = await withBackoff(
      () => call(`${API}/x/web-interface/view?bvid=${entry.bvid}`, { cookies, signal }),
      { signal },
    );
    result.tname = view.tname ?? '';
    result.intro = view.desc ?? entry.intro ?? '';
    result.durationSeconds = view.duration ?? entry.durationSeconds ?? null;
    viewOk = true;
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    onWarning?.({
      code: 'enrich-view-failed',
      bvid: entry.bvid,
      title: entry.title,
      message: `详情获取失败：${err?.message ?? err}`,
    });
  }
  try {
    const tags = await withBackoff(
      () => call(`${API}/x/tag/archive/tags?bvid=${entry.bvid}`, { cookies, signal }),
      { signal },
    );
    result.tags = (Array.isArray(tags) ? tags : []).map((tag) => tag.tag_name).filter(Boolean);
    tagsOk = result.tags.length > 0;
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    onWarning?.({
      code: 'enrich-tags-failed',
      bvid: entry.bvid,
      title: entry.title,
      message: `标签获取失败：${err?.message ?? err}`,
    });
  }
  result.complete = viewOk && tagsOk;
  return result;
}

// 与输入等长、同序；单条失败不抛，complete 为 false，并通过 onWarning 上报降级。
export async function enrichEntries(entries, { onWarning, signal } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const cookies = await requireSession();
  return Promise.all(
    entries.map((entry) => enrichOne(entry, cookies, { onWarning, signal })),
  );
}
