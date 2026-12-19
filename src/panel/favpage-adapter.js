// 收藏页适配器（面板侧）：承载标签页定位、注入重试、页面恢复、条目身份与移动确认。
// 内容脚本只做单文档快照与点击；轮次模块只看到 5 个方法。

import { createEntryIdentity } from './entry-identity.js';

const FAVLIST_URL = 'https://space.bilibili.com/*/favlist*';
const SPACE_URL = 'https://space.bilibili.com/*';
const CONTENT_FILE = 'src/content/favpage.js';

class FavPageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FavPageError';
    this.code = code;
  }
}

function isLimitError(text) {
  return /上限|最多.*收藏夹|无法创建更多|收藏夹数量已达/.test(String(text ?? ''));
}

function isDuplicateError(text) {
  return /已存在|重名|同名/.test(String(text ?? ''));
}

function urlHasFid(url, id) {
  if (id == null) return true;
  try {
    return new URL(url).searchParams.get('fid') === String(id);
  } catch {
    return false;
  }
}

export function createChromeFavlistPage({
  tabs,
  scripting,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  pollMs = 300,
  moveTimeoutMs = 8000,
  injectWaitMs = 15000,
  contentFile = CONTENT_FILE,
} = {}) {
  let tabId = null;
  let source = null;
  const identity = createEntryIdentity();

  async function findTab() {
    let list = await tabs.query({ url: FAVLIST_URL });
    let tab = list?.[0];
    if (!tab) {
      list = await tabs.query({ url: SPACE_URL });
      tab = list?.[0];
    }
    return tab ?? null;
  }

  async function ping() {
    if (tabId == null) return null;
    try {
      const response = await tabs.sendMessage(tabId, { type: 'FAV_PING' });
      return response?.ok ? response : null;
    } catch {
      return null;
    }
  }

  async function waitForPing(deadline) {
    while (now() < deadline) {
      const response = await ping();
      if (response) return true;
      await sleep(pollMs);
    }
    return false;
  }

  async function ensureAlive() {
    if (await ping()) return;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) await sleep(1500);
      try {
        await scripting.executeScript({ target: { tabId }, files: [contentFile] });
        lastError = null;
      } catch (err) {
        lastError = err;
        if (!/Frame with ID .* was removed|The tab was closed|cannot be scripted/.test(String(err?.message))) {
          break;
        }
        continue;
      }
      if (await waitForPing(now() + 5000)) return;
    }
    throw new FavPageError(
      'inject-failed',
      lastError
        ? `无法向收藏页注入脚本：${lastError.message}。若反复出现请刷新收藏页后重试`
        : '收藏页通信失败，请刷新收藏页后重试',
    );
  }

  async function send(type, payload = {}) {
    await ensureAlive();
    let response;
    try {
      response = await tabs.sendMessage(tabId, { type, ...payload });
    } catch (err) {
      throw new FavPageError('page-unavailable', `收藏页通信中断：${err?.message ?? err}`);
    }
    if (response == null) throw new FavPageError('page-unavailable', `收藏页未响应 ${type}`);
    return response;
  }

  async function snapshotState() {
    const response = await send('FAV_SNAPSHOT');
    if (!response.ok) throw new FavPageError('page-unavailable', response.error ?? '快照失败');
    return {
      url: response.url,
      sort: response.sort,
      page: Number(response.page) || 1,
      hasMore: Boolean(response.hasMore),
      items: Array.isArray(response.items) ? response.items : [],
    };
  }

  function toEntries(state) {
    return state.items.map((item) => ({ ...item, key: identity.keyOf(item) }));
  }

  async function snapshot() {
    const state = await snapshotState();
    return { entries: toEntries(state), hasMore: state.hasMore };
  }

  async function tabUrl() {
    const pong = await ping();
    if (pong?.url) return pong.url;
    try {
      const tab = await tabs.get(tabId);
      return tab?.url ?? '';
    } catch {
      return '';
    }
  }

  async function sourceUrl() {
    if (source?.id == null) throw new FavPageError('tab-not-found', '源夹缺少 fid，无法回到源页');
    const url = await tabUrl();
    const mid = String(url).match(/space\.bilibili\.com\/(\d+)\//)?.[1];
    if (!mid) throw new FavPageError('tab-not-found', '无法从收藏页 URL 解析用户 mid');
    return `https://space.bilibili.com/${mid}/favlist?fid=${source.id}&ftype=create`;
  }

  async function hardNavigate() {
    const target = await sourceUrl();
    try {
      await tabs.update(tabId, { url: target });
    } catch (err) {
      throw new FavPageError('nav-timeout', `跳回源夹失败：${err?.message ?? err}`);
    }
    await sleep(2500);
    if (!(await waitForPing(now() + injectWaitMs))) {
      try {
        await ensureAlive();
      } catch {
        throw new FavPageError('nav-timeout', '跳回源夹后内容脚本未恢复，请刷新收藏页');
      }
    }
  }

  async function restoreBaseline(before) {
    if (!before) return;
    let state = await snapshotState();
    if (before.sort && state.sort !== before.sort) {
      try {
        await send('FAV_CLICK_SORT', { label: before.sort });
      } catch {
        // 排序恢复失败不阻塞建夹结果
      }
    }
    let guard = 0;
    state = await snapshotState();
    while (state.page < before.page && guard < 20) {
      const response = await send('FAV_CLICK_NEXT');
      if (!response?.ok) break;
      state = await snapshotState();
      guard += 1;
    }
  }

  async function open(sourceRef) {
    const tab = await findTab();
    if (!tab) {
      throw new FavPageError(
        'tab-not-found',
        '未找到收藏夹页面：请先打开 space.bilibili.com 的 favlist 页面',
      );
    }
    tabId = tab.id;
    source = {
      id: sourceRef?.id != null ? Number(sourceRef.id) : undefined,
      title: sourceRef?.title ?? '',
    };
    identity.reset();

    await ensureAlive();
    let pong = await ping();
    if (source.id != null && !urlHasFid(pong?.url, source.id)) {
      let clicked = false;
      try {
        const response = await send('FAV_CLICK_FOLDER', { title: source.title });
        clicked = Boolean(response?.ok);
      } catch {
        clicked = false;
      }
      pong = await ping();
      if (!clicked || (pong?.url && !urlHasFid(pong.url, source.id))) {
        await hardNavigate();
      }
    }

    await sleep(500);
    const initial = await snapshotState();
    if (initial.items.length === 0) {
      for (const label of ['最多播放', '最近投稿']) {
        try {
          await send('FAV_CLICK_SORT', { label });
          const state = await snapshotState();
          if (state.items.length > 0) break;
        } catch {
          // 下一个排序兜底
        }
      }
    }
  }

  async function nextPage() {
    const response = await send('FAV_CLICK_NEXT');
    return Boolean(response?.ok);
  }

  async function waitForMatchCountBelow(key, expectedMax, timeoutMs) {
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      await sleep(pollMs);
      try {
        const state = await snapshot();
        const count = state.entries.reduce(
          (total, entry) => total + (entry.key === key ? 1 : 0),
          0,
        );
        if (count <= expectedMax) return true;
      } catch {
        // SPA 重渲染期间的瞬态失败继续轮询
      }
    }
    return false;
  }

  async function move(key, targetFolderTitle) {
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      if (attempt > 0) await sleep(attempt === 1 ? 2000 : 5000);
      const state = await snapshot();
      const entries = state.entries.filter((item) => item.key === key);
      const entry = entries[0];
      if (!entry) return 'already-absent';

      let response;
      try {
        response = await send('FAV_CLICK_MOVE', {
          bvid: entry.bvid ?? '',
          title: entry.title,
          up: entry.up ?? null,
          targetFolder: targetFolderTitle,
        });
      } catch {
        continue;
      }
      if (!response?.ok) continue;
      if (await waitForMatchCountBelow(key, entries.length - 1, moveTimeoutMs)) return 'moved';
    }
    return 'failed';
  }

  async function createFolder(title) {
    const before = await snapshotState();
    let errorText = '';
    try {
      const response = await send('FAV_CLICK_CREATE', { title });
      errorText = String(response?.error ?? '');
    } catch (err) {
      errorText = String(err?.message ?? err);
    }

    await sleep(800);
    const alive = await waitForPing(now() + injectWaitMs);
    if (alive) {
      const pong = await ping();
      if (pong?.url && source?.id != null && !urlHasFid(pong.url, source.id)) {
        await hardNavigate();
      }
      try {
        await restoreBaseline(before);
      } catch {
        // 恢复失败不改变建夹判定
      }
    }

    if (isLimitError(errorText)) {
      throw new FavPageError('limit', `新建收藏夹「${title}」触发自建数量上限`);
    }
    if (isDuplicateError(errorText)) return { created: false };
    if (!alive) {
      throw new FavPageError('create-failed', `新建收藏夹「${title}」未确认成功（页面无响应）`);
    }
    if (errorText) {
      throw new FavPageError('create-failed', `新建收藏夹「${title}」失败：${errorText}`);
    }
    return { created: true };
  }

  return { open, snapshot, nextPage, move, createFolder };
}
