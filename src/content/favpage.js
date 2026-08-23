// Content script: drives the favlist page entirely through UI automation.
// No api.bilibili.com calls from here — reading entries and moving them are
// both done by simulating user interaction with the SPA.
//
// Protocol (messages from the side panel):
//   { type: 'FAV_PING' }
//   { type: 'FAV_LIST_ALL' }        -> walk pagination, return every entry
//   { type: 'FAV_MOVE_BY_TITLE', title, targetFolder } -> move & re-list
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

  function cardDropdown(card) {
    // "..." trigger rendered inside the title element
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

  // Walk every page and collect {index, title} per page position.
  async function listAllEntries(onProgress) {
    const all = [];
    for (;;) {
      await waitFor(() => getItemCards().length > 0, 8000);
      const cards = getItemCards();
      cards.forEach((c, i) => all.push({ pageIndex: i, title: cardTitle(c) }));
      onProgress?.(all.length);
      if (!(await gotoNextPage())) break;
    }
    // back to first page for subsequent moves
    const first = pageButtons().find((b) => b.textContent.trim() === '1' && !b.disabled);
    if (first) {
      const before = activePageBtn()?.textContent;
      first.click();
      await waitFor(() => activePageBtn()?.textContent !== before, 6000);
      await sleep(500);
    }
    return all;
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
    await sleep(300);

    const option = [...dialog.querySelectorAll('li, p, div')]
      .filter((el) => el.children.length === 0 || el.querySelector('img'))
      .find((el) => el.textContent.trim().includes(targetFolder));
    if (!option) {
      dialog.querySelector('.close, [class*="close"]')?.click();
      throw new Error(`对话框中无「${targetFolder}」`);
    }
    option.click();
    await sleep(250);

    const confirmBtn = [...dialog.querySelectorAll('button')]
      .find((b) => /确定/.test(b.textContent));
    if (confirmBtn) { confirmBtn.click(); await sleep(500); }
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

        if (msg.type === 'FAV_LIST_ALL') {
          const items = await listAllEntries(msg.onProgress);
          sendResponse({ ok: true, items });
          return;
        }

        if (msg.type === 'FAV_MOVE_BY_TITLE') {
          // find on current page first; otherwise walk pages until found
          let card = getItemCards().find((c) => cardTitle(c) === msg.title);
          if (!card) {
            let found = false;
            for (;;) {
              if (!(await gotoNextPage())) break;
              card = getItemCards().find((c) => cardTitle(c) === msg.title);
              if (card) { found = true; break; }
            }
            if (!found) { sendResponse({ ok: false, error: `全部分页中未找到「${msg.title}」` }); return; }
          }
          await uiMoveCard(card, msg.targetFolder);
          await sleep(400); // SPA re-render after move
          sendResponse({ ok: true });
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
