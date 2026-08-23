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
    const root = document.querySelector('.fav-list-main');
    if (!root) return [];
    return [...root.querySelectorAll('.items .small-item, .items .fav-content-item')].filter(Boolean);
  }

  function cardTitle(card) {
    return card.querySelector('.title')?.textContent?.trim()
        ?? card.querySelector('a[title]')?.getAttribute('title')
        ?? '';
  }

  // ── pagination ──
  function pagerButtons() {
    return [...document.querySelectorAll('.be-pager li, .pagination li, [class*="pager"] li')];
  }

  function currentPageLi() {
    return pagerButtons().find((li) => li.classList.contains('be-pager__item--active')
      || li.classList.contains('active') || li.getAttribute('aria-current') === 'true');
  }

  function nextButton() {
    return pagerButtons().find((li) => (li.textContent.trim() === '下一页' || li.querySelector('.icon-next'))
      && !li.classList.contains('disabled') && !li.classList.contains('be-pager__item--disabled'));
  }

  async function gotoNextPage() {
    const next = nextButton();
    if (!next) return false;
    next.click();
    // wait until active page number changes or list re-renders
    const before = currentPageLi()?.textContent;
    await waitFor(() => currentPageLi()?.textContent !== before, 6000);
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
    const first = pagerButtons().find((li) => li.textContent.trim() === '1');
    first?.click();
    await sleep(600);
    return all;
  }

  // ── single move via UI ──
  async function uiMoveCard(card, targetFolder) {
    card.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await sleep(200);
    const moreBtn = card.querySelector('.be-dropdown-item .icon-more, .more-btn, [class*="more"]') ?? card;
    moreBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleep(150);

    const trigger = card.querySelector('.be-dropdown-item, .dropdown-trigger, .more') ?? moreBtn;
    trigger.click();
    const menu = await waitFor(() =>
      [...document.querySelectorAll('.be-dropdown-menu, .bili-dropdown, .van-popover')]
        .find((m) => m.offsetParent !== null), 4000);
    if (!menu) throw new Error('未弹出操作菜单');

    const moveItem = [...menu.querySelectorAll('li, .be-dropdown-item__item, [role="option"]')]
      .find((li) => /移动到|移动至/.test(li.textContent));
    if (!moveItem) throw new Error('菜单中无「移动到」选项');
    moveItem.click();

    const dialog = await waitFor(() =>
      [...document.querySelectorAll('.bili-dialog, .van-dialog, [class*="move-fav"], .dialog-2QicE')]
        .find((d) => d.offsetParent !== null), 5000);
    if (!dialog) throw new Error('未出现选择收藏夹对话框');
    await sleep(300);

    const option = [...dialog.querySelectorAll('li, .fav-select-item, [class*="item"]')]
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
