// Content script: drives the favlist page entirely through UI automation.
// No api.bilibili.com calls from here — reading entries and moving them are
// both done by simulating user interaction with the SPA.
//
// Protocol (messages from the side panel):
//   { type: 'FAV_PING' }                                  -> liveness probe
//   { type: 'FAV_LIST_CURRENT' }                          -> current page items + hasMore
//   { type: 'FAV_NEXT_PAGE' }                             -> paginate
//   { type: 'FAV_CREATE_FOLDER', title }                  -> UI folder creation
//   { type: 'FAV_MOVE_BY_INDEX', index, targetFolder }    -> single move via dropdown
//
// After each successful move the SPA re-renders the current page, so we
// always re-scan cards fresh instead of caching indices.

(() => {
  if (window.__bftInjected) return;
  window.__bftInjected = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(selectorFn, timeoutMs = 8000, step = 120) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const el = selectorFn();
      if (el) return el;
      await sleep(step);
    }
    return null;
  }
  function getItemCards() {
    // Real DOM (2025-08): .fav-list-main > .items > .items__item > .bili-video-card
    return [...document.querySelectorAll('.fav-list-main .items__item')].filter(Boolean);
  }

  function cardTitle(card) {
    return card.querySelector('.bili-video-card__title')?.getAttribute('title')
        ?? card.querySelector('.bili-video-card__title')?.textContent?.trim()
        ?? '';
  }

  // 完整元数据：标题/BV/UP主/收藏时间/播放量/弹幕数/时长
  function cardMeta(card) {
    const upRaw = card.querySelector('.bili-video-card__author span[title]')?.getAttribute('title') ?? '';
    const [up = '', favAt = ''] = upRaw.split('·').map((s) => s.trim());
    const href = card.querySelector('a[href*="/video/BV"]')?.getAttribute('href') ?? '';
    const bvid = href.match(/\/video\/(BV\w+)/)?.[1] ?? '';
    const stats = [...card.querySelectorAll('.bili-cover-card__stat span')].map((s) => s.textContent.trim());
    const play = stats[0] ?? '';   // 如 "14.6万"
    const danmaku = stats[1] ?? ''; // 如 "342"
    const duration = stats[2] ?? ''; // 如 "24:37"
    return { up, favAt, bvid, play, danmaku, duration };
  }

  // "..." 触发按钮：渲染在标题元素内
  function cardDropdown(card) {
    return card.querySelector('.bili-card-dropdown');
  }

  // ── pagination (real DOM: .vui_pagenation) ──
  function pageButtons() {
    return [...document.querySelectorAll('.vui_pagenation button')];
  }

  function activePageBtn() {
    return document.querySelector('.vui_pagenation .vui_button--active');
  }

  function nextButton() {
    return pageButtons().find((b) => b.textContent.trim() === '下一页' && !b.disabled);
  }

  async function gotoNextPage() {
    const next = nextButton();
    if (!next) return false;
    const before = activePageBtn()?.textContent;
    next.click();
    await waitFor(() => activePageBtn()?.textContent !== before, 8000);
    await waitFor(() => getItemCards().length > 0, 8000);
    await sleep(500); // let items render
    return true;
  }

  // ── sort + page state ──
  // B站建夹后会跳进新夹；回源 URL 时默认重置为「最近收藏」第 1 页。
  // 记录当前排序 tab 与页码，恢复后显式点回，避免用户在「最多播放」/
  // 「最近投稿」整理时被悄悄切换数据集。
  const SORT_LABELS = new Set(['最近收藏', '最多播放', '最近投稿']);

  function sortTabs() {
    return [...document.querySelectorAll('.radio-filter__item')]
      .filter((el) => SORT_LABELS.has(el.textContent.trim()));
  }

  function activeSort() {
    return sortTabs().find((el) => el.classList.contains('radio-filter__item--active'))?.textContent.trim() ?? '最近收藏';
  }

  function activePage() {
    return Number(activePageBtn()?.textContent.trim() ?? 1);
  }

  async function restoreListState(snapshot) {
    const tab = sortTabs().find((el) => el.textContent.trim() === snapshot.sort);
    if (tab && !tab.classList.contains('radio-filter__item--active')) {
      tab.click();
      const switched = await waitFor(() => activeSort() === snapshot.sort, 8000);
      if (!switched) throw new Error(`未能恢复排序「${snapshot.sort}」`);
      await sleep(300);
    }

    for (let page = activePage(); page < snapshot.page; page += 1) {
      if (!await gotoNextPage()) throw new Error(`未能恢复到第 ${snapshot.page} 页`);
    }
  }

  // 当前页条目清单（不做翻页——翻页由面板在处理完本页后显式驱动）
  function listCurrentPage() {
    return getItemCards().map((c, i) => {
      const m = cardMeta(c);
      const title = cardTitle(c);
      // 失效视频：B 站把标题/UP/统计全部抹掉，只剩固定占位标题「已失效视频」
      const dead = title === '已失效视频';
      return { index: i, dead, ...m, title };
    });
  }

  function hasMorePages() { return Boolean(nextButton()); }

  // ── SPA 侧栏跳转：模拟点击侧栏收藏夹项切换（不整页刷新）──
  // 侧栏项 DOM 不带 fid，按夹名匹配点击目标；点击后校验 URL 已切换
  // 切换排序 Tab（最近收藏/最多播放/最近投稿）
  async function switchSort(label) {
    const tab = sortTabs().find((el) => el.textContent.trim() === label);
    if (!tab) throw new Error(`未找到排序选项「${label}」`);
    if (tab.classList.contains('radio-filter__item--active')) return false;
    tab.click();
    const switched = await waitFor(() => activeSort() === label, 8000);
    if (!switched) throw new Error(`未能切换到排序「${label}」`);
    await waitFor(() => getItemCards().length > 0, 8000);
    await sleep(300);
    return true;
  }

  async function gotoFolderByTitle(title) {
    const items = [...document.querySelectorAll('.fav-sidebar-item')]
      .filter((el) => el.offsetParent !== null);
    const target = items.find((el) => el.getAttribute('title') === title)
      ?? items.find((el) => el.getAttribute('title')?.includes(title));
    if (!target) throw new Error(`侧栏未找到收藏夹「${title}」`);
    const before = location.href;
    target.querySelector('.vui_sidebar-item')?.click() ?? target.click();
    const switched = await waitFor(() => location.href !== before && /fid=\d+/.test(location.href), 8000);
    if (!switched) throw new Error(`点击「${title}」后未发生跳转`);
    await waitFor(() => getItemCards().length > 0, 8000);
    await sleep(500);
    // 「最近收藏」可能为空（该排序下无数据），自动降级到有数据的排序：
    // 优先「最多播放」，其次「最近投稿」
    if (getItemCards().length === 0) {
      for (const fallback of ['最多播放', '最近投稿']) {
        try {
          if (await switchSort(fallback) || getItemCards().length > 0) {
            if (getItemCards().length > 0) { await sleep(300); return { url: location.href, sort: fallback }; }
          }
        } catch { /* 下一个 fallback */ }
      }
      // 三个排序都空 → 真空夹，正常返回
    }
    return { url: location.href, sort: activeSort() };
  }
  // ── UI 建夹：点侧栏「新建收藏夹」→ 填名 → 确定 ──
  // 建夹后 B 站 SPA 会跳转到新夹页面，源夹条目从 DOM 消失——
  const RESTORE_KEY = 'bft-favlist-restore';
  let sourceUrl = null; // 由 FAV_LIST_CURRENT 首次调用时记录
  let needRestore = false; // 建夹后需要跳回源夹页

  function snapshotSourceState() {
    sessionStorage.setItem(RESTORE_KEY, JSON.stringify({
      url: location.href,
      sort: activeSort(),
      page: activePage(),
    }));
  }

  async function restorePendingState() {
    const raw = sessionStorage.getItem(RESTORE_KEY);
    if (!raw) return;
    let snapshot;
    try { snapshot = JSON.parse(raw); } catch { sessionStorage.removeItem(RESTORE_KEY); return; }
    // 尚未回到源页，uiCreateFolder 的延迟导航会负责跳回。
    if (snapshot.url !== location.href) return;
    await restoreListState(snapshot);
    sessionStorage.removeItem(RESTORE_KEY);
  }

  async function restoreSourcePage() {
    if (needRestore && sourceUrl && location.href !== sourceUrl) {
      // 延迟跳转：先让 sendResponse 把 ok 送回面板，再整页导航
      setTimeout(() => location.assign(sourceUrl), 50);
      return;
    }
    if (getItemCards().length === 0) {
      await sleep(1000);
      if (getItemCards().length === 0) throw new Error('建夹后源夹列表未恢复');
    }
  }

  async function uiCreateFolder(title) {
    snapshotSourceState();
    const createBtn = [...document.querySelectorAll('.fav-collapse-create, [class*="collapse-create"]')]
      .find((el) => el.offsetParent !== null && /新建收藏夹/.test(el.textContent));
    if (!createBtn) throw new Error('未找到「新建收藏夹」入口');
    createBtn.click();

    const dialog = await waitFor(() =>
      [...document.querySelectorAll('[class*="dialog"], [class*="modal"]')]
        .filter((d) => d.offsetParent !== null)
        .find((d) => /新建收藏夹|收藏夹/.test(d.textContent) && d.querySelector('input')), 5000);
    if (!dialog) throw new Error('未弹出新建收藏夹对话框');
    await sleep(300);

    const input = dialog.querySelector('input[type="text"], input:not([type])');
    if (!input) { dialog.querySelector('.close, [class*="close"]')?.click(); throw new Error('对话框中无名称输入框'); }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, title);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(120);

    const confirmBtn = [...dialog.querySelectorAll('button')]
      .find((b) => /确定|创建/.test(b.textContent) && !b.disabled);
    confirmBtn.click();
    await sleep(800);
    needRestore = true; // 面板收到 ok 后会等我们跳回源夹并重新注入
    await restoreSourcePage();
  }

  // ── single move via UI (real DOM: .bili-card-dropdown trigger) ──
  async function uiMoveCard(card, targetFolder) {
    // 1. click the "..." dropdown in the card title
    const trigger = cardDropdown(card);
    if (!trigger) throw new Error('卡片上未找到「⋯」按钮');
    trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    trigger.click();

    // 2. wait for dropdown menu with 移动到
    const menu = await waitFor(() =>
      [...document.querySelectorAll('.bili-card-dropdown .dropdown-list, .bili-dropdown, [class*="dropdown"]')]
        .filter((m) => m.offsetParent !== null)
        .find((m) => /移动到|移动至/.test(m.textContent)), 4000);
    if (!menu) throw new Error('未弹出操作菜单');

    const moveItem = [...menu.querySelectorAll('li, [role="option"], div')]
      .find((li) => /^移动到|移动至/.test(li.textContent.trim()));
    if (!moveItem) throw new Error('菜单中无「移动到」选项');
    moveItem.click();

    // 3. folder picker dialog appears — pick by folder name
    const dialog = await waitFor(() =>
      [...document.querySelectorAll('.bili-dialog, .van-dialog, [class*="dialog"], [class*="modal"]')]
        .filter((d) => d.offsetParent !== null)
        .find((d) => /收藏夹|选择/.test(d.textContent)), 5000);
    if (!dialog) throw new Error('未出现选择收藏夹对话框');
    await sleep(180);

    const option = [...dialog.querySelectorAll('li, p, div')]
      .filter((el) => el.children.length === 0 || el.querySelector('img'))
      .find((el) => el.textContent.trim().includes(targetFolder));
    if (!option) {
      dialog.querySelector('.close, [class*="close"]')?.click();
      throw new Error(`对话框中无「${targetFolder}」`);
    }
    option.click();
    await sleep(150);

    const confirmBtn = [...dialog.querySelectorAll('button')]
      .find((b) => /确定/.test(b.textContent));
    if (confirmBtn) { confirmBtn.click(); await sleep(300); }
    else dialog.querySelector('.close, [class*="close"]')?.click();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg?.type?.startsWith('FAV_')) return false;

    (async () => {
      try {
        if (msg.type === 'FAV_PING') {
          sendResponse({ ok: true, url: location.href, isFavlist: /space\.bilibili\.com\/\d+\/favlist/.test(location.href) });
          return;
        }

        // 当前页条目 + 是否还有下一页
        if (msg.type === 'FAV_LIST_CURRENT') {
          // 建夹导航回源夹后，先恢复原排序 Tab 与页码，再让面板继续处理
          await restorePendingState();
          // 「最近收藏」等排序视图可能为空（数据在其他排序下）：
          // 自动降级到有数据的排序，避免面板读到空页误判为整理完成
          if (getItemCards().length === 0) {
            for (const fallback of ['最多播放', '最近投稿']) {
              try { await switchSort(fallback); if (getItemCards().length > 0) break; }
              catch { /* 下一个 fallback */ }
            }
          }
          // 首次调用记录源夹页面 URL，供建夹后跳回
          if (!sourceUrl && getItemCards().length > 0) sourceUrl = location.href;
          sendResponse({ ok: true, items: listCurrentPage(), hasMore: hasMorePages() });
          return;
        }

        if (msg.type === 'FAV_NEXT_PAGE') {
          sendResponse({ ok: await gotoNextPage(), hasMore: hasMorePages() });
          return;
        }

        if (msg.type === 'FAV_GOTO_FOLDER') {
          const r = await gotoFolderByTitle(msg.title);
          sendResponse({ ok: true, ...r });
          return;
        }

        if (msg.type === 'FAV_CREATE_FOLDER') {
          await uiCreateFolder(msg.title);
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'FAV_MOVE_BY_INDEX') {
          // 处理完本页后 SPA 会重渲染，每次都按最新 DOM 取卡片
          const card = getItemCards()[msg.index];
          if (!card) { sendResponse({ ok: false, error: `页面上找不到第 ${msg.index} 个条目` }); return; }
          const title = cardTitle(card);
          await uiMoveCard(card, msg.targetFolder);
          await sleep(400); // SPA re-render after move
          sendResponse({ ok: true, title });
          return;
        }

        sendResponse({ ok: false, error: `未知指令 ${msg.type}` });
      } catch (err) {
        sendResponse({ ok: false, error: String(err.message || err) });
      }
    })();

    return true;
  });
})();
