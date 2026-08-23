// Content script: injects into bilibili favlist pages and drives the page UI
// to move favorites — simulating real user clicks instead of calling APIs.
// Protocol (messages from side panel via service-worker relay or directly):
//   { type: 'FAV_PING' }                          -> { ok, url }
//   { type: 'FAV_LIST_VISIBLE' }                  -> { ok, items: [{title, index}] }  (current page)
//   { type: 'FAV_MOVE_ONE', index, targetFolder } -> { ok } | { ok: false, error }
//
// The favlist SPA renders one page of items at a time; moving an item is done
// through its hover "..." menu -> 移动到 -> pick folder dialog.

(() => {
  if (window.__bftInjected) return;
  window.__bftInjected = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Wait until selector appears anywhere or timeout.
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
    // favlist item cards live under .fav-list-main; each has a title link.
    const root = document.querySelector('.fav-list-main');
    if (!root) return [];
    return [...root.querySelectorAll('.items .small-item, .items .fav-content-item')].filter(Boolean);
  }

  function cardTitle(card) {
    return card.querySelector('.title')?.textContent?.trim()
        ?? card.querySelector('a[title]')?.getAttribute('title')
        ?? '';
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg?.type?.startsWith('FAV_')) return false;

    (async () => {
      try {
        if (msg.type === 'FAV_PING') {
          sendResponse({ ok: true, url: location.href, isFavlist: /space\.bilibili\.com\/\d+\/favlist/.test(location.href) });
          return;
        }

        if (msg.type === 'FAV_LIST_VISIBLE') {
          const cards = getItemCards();
          sendResponse({ ok: true, items: cards.map((c, i) => ({ index: i, title: cardTitle(c) })) });
          return;
        }

        if (msg.type === 'FAV_MOVE_ONE') {
          const cards = getItemCards();
          const card = cards[msg.index];
          if (!card) { sendResponse({ ok: false, error: `页面上找不到第 ${msg.index} 个条目` }); return; }

          // 1. hover to reveal the "..." more-actions button
          card.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          await sleep(200);
          const moreBtn = card.querySelector('.be-dropdown-item .icon-more, .more-btn, [class*="more"]') ?? card;
          moreBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          await sleep(150);

          // 2. open the dropdown menu
          const trigger = card.querySelector('.be-dropdown-item, .dropdown-trigger, .more') ?? moreBtn;
          trigger.click();
          const menu = await waitFor(() =>
            [...document.querySelectorAll('.be-dropdown-menu, .bili-dropdown, .van-popover')]
              .find((m) => m.offsetParent !== null), 4000);
          if (!menu) { sendResponse({ ok: false, error: '未弹出操作菜单' }); return; }

          // 3. click "移动到" item
          const moveItem = [...menu.querySelectorAll('li, .be-dropdown-item__item, [role="option"]')]
            .find((li) => /移动到|移动至/.test(li.textContent));
          if (!moveItem) { sendResponse({ ok: false, error: '菜单中无「移动到」选项' }); return; }
          moveItem.click();

          // 4. wait for the folder-picker dialog and choose the target folder
          const dialog = await waitFor(() =>
            [...document.querySelectorAll('.bili-dialog, .van-dialog, .dialog-2QicE, [class*="move-fav"]')]
              .find((d) => d.offsetParent !== null), 5000);
          if (!dialog) { sendResponse({ ok: false, error: '未出现选择收藏夹对话框' }); return; }
          await sleep(300);

          const option = [...dialog.querySelectorAll('li, .fav-select-item, [class*="item"]')]
            .find((el) => el.textContent.trim().includes(msg.targetFolder));
          if (!option) {
            dialog.querySelector('.close, [class*="close"]')?.click();
            sendResponse({ ok: false, error: `对话框中无「${msg.targetFolder}」` });
            return;
          }
          option.click();
          await sleep(250);

          // 5. confirm
          const confirmBtn = [...dialog.querySelectorAll('button')]
            .find((b) => /确定|确定移动/.test(b.textContent));
          if (confirmBtn) { confirmBtn.click(); await sleep(400); }
          else { dialog.querySelector('.close, [class*="close"]')?.click(); }

          sendResponse({ ok: true });
          return;
        }

        sendResponse({ ok: false, error: `未知指令 ${msg.type}` });
      } catch (err) {
        sendResponse({ ok: false, error: String(err.message || err) });
      }
    })();

    return true; // async response
  });
})();
