// 内容脚本：只做单文档内的快照与点击。
// 不持有条目身份、不恢复排序页码、不做跨导航重试——这些属于面板侧适配器。
//
// 协议：
//   FAV_PING                                     -> { ok, url }
//   FAV_SNAPSHOT                                 -> { ok, url, sort, page, items, hasMore }
//   FAV_CLICK_NEXT                               -> { ok, hasMore }
//   FAV_CLICK_SORT { label }                     -> { ok }
//   FAV_CLICK_FOLDER { title }                   -> { ok, url }
//   FAV_CLICK_CREATE { title }                   -> { ok, error? }
//   FAV_CLICK_MOVE { bvid, title, up, targetFolder } -> { ok, title }

(() => {
  if (window.__bftInjected) return;
  window.__bftInjected = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitFor(predicate, timeoutMs = 8000, step = 120) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = predicate();
      if (value) return value;
      await sleep(step);
    }
    return null;
  }

  function visible(el) {
    return Boolean(el && el.offsetParent !== null);
  }

  function getItemCards() {
    return [...document.querySelectorAll('.fav-list-main .items__item')].filter(Boolean);
  }

  function cardTitle(card) {
    return (
      card.querySelector('.bili-video-card__title')?.getAttribute('title') ??
      card.querySelector('.bili-video-card__title')?.textContent?.trim() ??
      ''
    );
  }

  function parseDurationSeconds(text) {
    const parts = String(text ?? '').trim().split(':');
    if (parts.length < 2) return null;
    const numbers = parts.map((part) => Number(part));
    if (numbers.some((value) => !Number.isFinite(value) || value < 0)) return null;
    return numbers.reduce((total, value) => total * 60 + value, 0);
  }

  function cardMeta(card) {
    const upRaw = card.querySelector('.bili-video-card__author span[title]')?.getAttribute('title') ?? '';
    const [up = '', favAt = ''] = upRaw.split('·').map((s) => s.trim());
    const href = card.querySelector('a[href*="/video/BV"]')?.getAttribute('href') ?? '';
    const bvid = href.match(/\/video\/(BV\w+)/)?.[1] ?? '';
    const stats = [...card.querySelectorAll('.bili-cover-card__stat span')].map((s) => s.textContent.trim());
    return {
      up,
      favAt,
      bvid,
      playText: stats[0] ?? '',
      danmakuText: stats[1] ?? '',
      durationSeconds: parseDurationSeconds(stats[2] ?? ''),
    };
  }

  function cardDropdown(card) {
    return card.querySelector('.bili-card-dropdown');
  }

  function pageButtons() {
    return [...document.querySelectorAll('.vui_pagenation button')];
  }

  function activePageBtn() {
    return document.querySelector('.vui_pagenation .vui_button--active');
  }

  function nextButton() {
    return pageButtons().find((b) => b.textContent.trim() === '下一页' && !b.disabled);
  }

  function activePage() {
    return Number(activePageBtn()?.textContent.trim() ?? 1);
  }

  function hasMorePages() {
    return Boolean(nextButton());
  }

  async function clickNextPage() {
    const next = nextButton();
    if (!next) return false;
    const before = activePageBtn()?.textContent;
    next.click();
    const switched = await waitFor(() => activePageBtn()?.textContent !== before, 8000);
    if (!switched) return false;
    await waitFor(() => getItemCards().length > 0, 3000);
    await sleep(300);
    return true;
  }

  const SORT_LABELS = new Set(['最近收藏', '最多播放', '最近投稿']);

  function sortTabs() {
    return [...document.querySelectorAll('.radio-filter__item')].filter((el) =>
      SORT_LABELS.has(el.textContent.trim()),
    );
  }

  function activeSort() {
    return sortTabs().find((el) => el.classList.contains('radio-filter__item--active'))?.textContent.trim() ?? '最近收藏';
  }

  async function switchSort(label) {
    const tab = sortTabs().find((el) => el.textContent.trim() === label);
    if (!tab) throw new Error(`未找到排序选项「${label}」`);
    if (tab.classList.contains('radio-filter__item--active')) return false;
    tab.click();
    const switched = await waitFor(() => activeSort() === label, 8000);
    if (!switched) throw new Error(`未能切换到排序「${label}」`);
    await waitFor(() => getItemCards().length > 0, 3000);
    await sleep(300);
    return true;
  }

  function listCurrentPage() {
    return getItemCards().map((card) => {
      const meta = cardMeta(card);
      const title = cardTitle(card);
      return {
        dead: title === '已失效视频',
        title,
        ...meta,
      };
    });
  }

  async function clickFolderByTitle(title) {
    const items = [...document.querySelectorAll('.fav-sidebar-item')].filter(visible);
    const target =
      items.find((el) => el.getAttribute('title') === title) ??
      items.find((el) => el.getAttribute('title')?.includes(title));
    if (!target) throw new Error(`侧栏未找到收藏夹「${title}」`);
    const before = location.href;
    (target.querySelector('.vui_sidebar-item') ?? target).click();
    await waitFor(() => location.href !== before && /fid=\d+/.test(location.href), 8000);
    await waitFor(() => getItemCards().length > 0, 3000);
    await sleep(300);
    return location.href;
  }

  // 只点击创建并提交；回源、恢复排序页码由面板侧适配器负责。
  async function clickCreateFolder(title) {
    const createBtn = [...document.querySelectorAll('.fav-collapse-create, [class*="collapse-create"]')].find(
      (el) => visible(el) && /新建收藏夹/.test(el.textContent),
    );
    if (!createBtn) throw new Error('未找到「新建收藏夹」入口');
    createBtn.click();

    const dialog = await waitFor(
      () =>
        [...document.querySelectorAll('[class*="dialog"], [class*="modal"]')]
          .filter(visible)
          .find((el) => /新建收藏夹|收藏夹/.test(el.textContent) && el.querySelector('input')),
      5000,
    );
    if (!dialog) throw new Error('未弹出新建收藏夹对话框');
    await sleep(300);

    const input = dialog.querySelector('input[type="text"], input:not([type])');
    if (!input) {
      dialog.querySelector('.close, [class*="close"]')?.click();
      throw new Error('对话框中无名称输入框');
    }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, title);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(120);

    const confirmBtn = [...dialog.querySelectorAll('button')].find(
      (b) => /确定|创建/.test(b.textContent) && !b.disabled,
    );
    if (!confirmBtn) throw new Error('对话框中无确定按钮');
    confirmBtn.click();
    await sleep(900);

    const errorText = [...document.querySelectorAll('[class*="dialog"], [class*="error"], [class*="toast"]')]
      .filter(visible)
      .map((el) => el.textContent.trim())
      .join(' ')
      .trim();
    return errorText.slice(0, 200);
  }

  async function clickMoveCard(card, targetFolder) {
    const trigger = cardDropdown(card);
    if (!trigger) throw new Error('卡片上未找到「⋯」按钮');
    trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    trigger.click();

    const menu = await waitFor(
      () =>
        [...document.querySelectorAll('.bili-card-dropdown .dropdown-list, .bili-dropdown, [class*="dropdown"]')]
          .filter(visible)
          .find((el) => /移动到|移动至/.test(el.textContent)),
      4000,
    );
    if (!menu) throw new Error('未弹出操作菜单');

    const moveItem = [...menu.querySelectorAll('li, [role="option"], div')].find((el) =>
      /^移动到|移动至/.test(el.textContent.trim()),
    );
    if (!moveItem) throw new Error('菜单中无「移动到」选项');
    moveItem.click();

    const dialog = await waitFor(
      () =>
        [...document.querySelectorAll('.bili-dialog, .van-dialog, [class*="dialog"], [class*="modal"]')]
          .filter(visible)
          .find((el) => /收藏夹|选择/.test(el.textContent)),
      5000,
    );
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

    const confirmBtn = [...dialog.querySelectorAll('button')].find((b) => /确定/.test(b.textContent));
    if (confirmBtn) {
      confirmBtn.click();
      await sleep(300);
    } else {
      dialog.querySelector('.close, [class*="close"]')?.click();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg?.type?.startsWith('FAV_')) return false;

    (async () => {
      try {
        if (msg.type === 'FAV_PING') {
          sendResponse({ ok: true, url: location.href });
          return;
        }

        if (msg.type === 'FAV_SNAPSHOT') {
          sendResponse({
            ok: true,
            url: location.href,
            sort: activeSort(),
            page: activePage(),
            items: listCurrentPage(),
            hasMore: hasMorePages(),
          });
          return;
        }

        if (msg.type === 'FAV_CLICK_NEXT') {
          const ok = await clickNextPage();
          sendResponse({ ok, hasMore: hasMorePages() });
          return;
        }

        if (msg.type === 'FAV_CLICK_SORT') {
          await switchSort(msg.label);
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'FAV_CLICK_FOLDER') {
          const url = await clickFolderByTitle(msg.title);
          sendResponse({ ok: true, url });
          return;
        }

        if (msg.type === 'FAV_CLICK_CREATE') {
          let error = '';
          try {
            error = await clickCreateFolder(msg.title);
          } catch (err) {
            error = String(err?.message ?? err);
          }
          sendResponse({ ok: true, error });
          return;
        }

        if (msg.type === 'FAV_CLICK_MOVE') {
          const cards = getItemCards();
          const hasBvid = typeof msg.bvid === 'string' && msg.bvid.startsWith('BV');
          const card =
            cards.find((item) => {
              const meta = cardMeta(item);
              if (hasBvid) return meta.bvid === msg.bvid;
              return cardTitle(item) === msg.title && (msg.up == null || meta.up === msg.up);
            }) ?? null;
          if (!card) {
            sendResponse({ ok: false, error: `页面上找不到条目「${msg.title}」` });
            return;
          }
          const title = cardTitle(card);
          await clickMoveCard(card, msg.targetFolder);
          await sleep(300);
          sendResponse({ ok: true, title });
          return;
        }

        sendResponse({ ok: false, error: `未知指令 ${msg.type}` });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message ?? err) });
      }
    })();

    return true;
  });
})();
