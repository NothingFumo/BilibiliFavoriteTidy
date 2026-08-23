const $ = (id) => document.getElementById(id);
const state = { plan: null, session: null, lastResult: null, created: null };

// 状态行 + 日志面板双写：所有 setStatus 的事件都会进日志区
function setStatus(text) {
  $('status').textContent = text ?? '';
  if (text) logLine(text, 'log-info');
}

async function loadFolders() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'listFolders' });
    if (!resp.ok) throw new Error(resp.error);
    state.session = { cookies: resp.cookies, mid: resp.mid };
    const box = $('folders');
    box.textContent = '';
    for (const f of resp.folders) {
      const row = document.createElement('label');
      row.className = 'folder';
      row.dataset.folderId = f.id;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = f.id;
      cb.addEventListener('change', refreshButtons);
      const label = document.createElement('span');
      label.textContent = `${f.title} `;
      const count = document.createElement('b');
      count.className = 'folder-count';
      count.dataset.count = f.media_count;
      count.textContent = `(${f.media_count})`;
      row.append(cb, label, count);
      box.append(row);
    }
  } catch (err) {
    $('folders').textContent = `加载收藏夹失败：${err.message}`;
  }
}


// 实时同步源夹/目标夹显示数量（B 站 media_count 有延迟，本地即时增减）
function adjustCounts(srcFolderId, srcDelta, targetTitle, dstDelta) {
  const rows = document.querySelectorAll('#folders .folder');
  for (const row of rows) {
    const id = Number(row.dataset.folderId);
    const title = row.querySelector('span')?.textContent.trim();
    const count = row.querySelector('.folder-count');
    if (!count) continue;
    if (id === srcFolderId) {
      const n = Math.max(0, (Number(count.dataset.count) || 0) + srcDelta);
      count.dataset.count = n; count.textContent = `(${n})`;
    } else if (targetTitle && title === targetTitle) {
      const n = (Number(count.dataset.count) || 0) + dstDelta;
      count.dataset.count = n; count.textContent = `(${n})`;
    }
  }
}
function selectedIds() {
  return [...document.querySelectorAll('#folders input:checked')].map((i) => Number(i.value));
}

function refreshButtons() {
  $('scan').disabled = !selectedIds().length;
}

function renderPlan(plan) {
  const view = $('view-plan');
  view.textContent = '';

  for (const a of plan.actions) {
    const card = document.createElement('div');
    card.className = 'card';

    const titleRow = document.createElement('div');
    titleRow.className = 'title-row';
    const link = document.createElement('a');
    link.href = `https://www.bilibili.com/video/${a.entry.bvid}`;
    link.target = '_blank';
    link.textContent = a.entry.title;
    const conf = document.createElement('span');
    conf.className = 'conf';
    conf.textContent = `${Math.round(a.confidence * 100)}%`;
    titleRow.append(link, conf);

    const target = document.createElement('div');
    target.className = 'target';
    if (!a.toFolderTitle) {
      target.textContent = '→ 留在原处';
    } else if (plan.toCreate.includes(a.toFolderTitle)) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = '新建';
      target.append(b, `→ ${a.toFolderTitle}`);
    } else {
      target.textContent = `→ ${a.toFolderTitle}`;
    }

    const reason = document.createElement('div');
    reason.className = 'reason';
    reason.textContent = a.reason ?? '';

    card.append(titleRow, target, reason);
    view.append(card);
  }
}

// 暂停/继续：面板侧闸门，不中断流水线状态
$('pause').addEventListener('click', () => {
  state.paused = !state.paused;
  $('pause').textContent = state.paused ? '继续' : '暂停';
  logLine(state.paused ? '⏸ 已暂停（点「继续」恢复）' : '▶ 继续', 'log-info');
});

function clearLog() {
  const box = $('log');
  box.textContent = '';
}
$('log-clear').addEventListener('click', clearLog);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function showView(name) {
  // 'select' = 源夹选择；'report' = 结果卡片。无返回按钮：一轮结束即停在报告页。
  const planLike = name === 'plan' || name === 'report';
  $('view-select').hidden = name !== 'select';
  $('view-plan').hidden = !planLike;
  $('scan').hidden = name !== 'select';
  if (name === 'select') refreshButtons();
}


// 详细日志：逐条追加，自动滚底。
function logLine(text, cls = 'log-info') {
  const box = $('log');
  const line = document.createElement('div');
  line.className = `log-line ${cls}`;
  line.textContent = text; // textContent：远端文本不可信
  box.append(line);
  box.scrollTop = box.scrollHeight;
}

// 定位收藏页标签页；content script 未注入（旧标签页/插件重载后）时补注入。
async function findFavlistTab() {
  let [tab] = await chrome.tabs.query({ url: 'https://space.bilibili.com/*/favlist*' });
  if (!tab) [tab] = await chrome.tabs.query({ url: 'https://space.bilibili.com/*' });
  if (!tab) return { error: '未找到收藏夹页面：请先打开 space.bilibili.com 的 favlist 页面' };

  // probe: content script alive?
  try {
    const pong = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_PING' });
    if (pong?.ok) return { tab };
  } catch { /* not injected — fall through to inject */ }

  // inject then re-probe
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/favpage.js'] });
  } catch (err) {
    return { error: `无法向收藏页注入脚本：${err.message}` };
  }
  try {
    const pong = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_PING' });
    if (pong?.ok) return { tab };
  } catch (err) {
    return { error: `注入后仍无法通信：${err.message}。请刷新收藏页后重试` };
  }
  return { error: '收藏页通信异常' };
}

$('scan').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return;
  if (!state.session) { setStatus('登录态丢失，请点「刷新」'); return; }

  // ── 阶段0：定位收藏页标签页（页面自动化必需）──
  const found = await findFavlistTab();
  if (found.error || !found.tab) {
    setStatus(found.error ?? '未找到收藏夹页面');
    logLine(`✗ ${found.error ?? '未找到收藏夹页面'}`, 'log-fail');
    return;
  }
  const tab = found.tab;

  state.paused = false;
  state.stop = false;
  state.running = true;
  $('pause').hidden = false;
  $('pause').textContent = '暂停';
  setBusy(true);
  clearLog();
  const results = [];

  // 暂停闸门：每条处理前检查，暂停期间挂起；stop 时直接抛出结束
  async function gate() {
    while (state.paused) await sleep(300);
    if (state.stop) throw new Error('__STOP__');
  }
  try {
    // 收藏夹清单走一次接口（建新夹需要 title->id 映射）
    const init = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids, skipEntries: true }).catch(() => null);
    const existing = init?.ok ? init.existing : [];
    const folderByTitle = init?.ok ? init.folderByTitle : {};

    // ── 一页一页处理：分类→移动本页全部条目，再翻下一页 ──
    let pageNo = 0;
    let okCount = 0, skipCount = 0;
    let created = {}; // category -> id
    for (;;) {
      pageNo += 1;
      const list = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' });
      if (!list.ok) throw new Error(list.error);
      if (!list.items.length) break; // 空页=到底

      logLine(`[第 ${pageNo} 页] 共 ${list.items.length} 条`, 'log-info');

      // 处理本页：以「标题集合」为准。移动成功后 SPA 前移补位；
      // 跳过的条目标记已处理，取下一条未处理的。
      const pageTitles = new Set(list.items.map((it) => it.title));
      const processed = new Set();
      for (;;) {
        const cur = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' });
        if (!cur.ok) throw new Error(cur.error);
        const entry = cur.items.find((it) => !processed.has(it.title));
        if (!entry) break; // 本页全部处理完
        await gate();

        processed.add(entry.title);

        // 快路径：缓存命中直接出判定（省 enrich + LLM 共约 3.5s）
        const cv = await chrome.runtime.sendMessage({ type: 'cachedVerdict', bvid: entry.bvid });
        let v;
        if (cv.ok && cv.hit) {
          v = { category: cv.hit.category, confidence: cv.hit.confidence, reason: `${cv.hit.reason}（缓存）` };
          logLine(`[第${pageNo}页] 判定：${v.category ?? '留原地'}（缓存）`, 'log-info');
        } else {
          setStatus(`第${pageNo}页 获取详情：${entry.title}`);
          const en = await chrome.runtime.sendMessage({
            type: 'enrichEntry',
            entry: { title: entry.title, bvid: entry.bvid, intro: '', upper: { name: entry.up ?? '' }, duration: null },
            cookies: init.cookies,
          });
          const enriched = en.ok ? en.entry : null;

          setStatus(`第${pageNo}页 分类：${entry.title}`);
          const cResp = await chrome.runtime.sendMessage({
            type: 'classifyOneBatch',
            entries: [enriched ?? {
              title: entry.title,
              intro: '',
              upper: { name: entry.up ?? '' },
              duration: null,
              bvid: entry.bvid,
              id: -1,
              folderId: -1,
            }],
            existingFolders: existing,
          });
          if (!cResp.ok) {
            logLine(`✗ 分类失败：${cResp.error}（跳过）`, 'log-fail');
            skipCount++;
            continue;
          }
          v = cResp.verdicts[0];
        }
        logLine(`判定：${v.category ?? '留原地'} — ${v.reason ?? ''}`, 'log-info');
        if (!v.category) { skipCount++; continue; } // 无类别留原地

        // 目标夹不存在则建：优先页面 UI（无风控），失败回退接口
        if (!folderByTitle[v.category] && !created[v.category]) {
          setStatus(`第${pageNo}页 新建收藏夹「${v.category}」`);
          let cr = null;

          // 路线1：页面 UI 建夹
          try {
            cr = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_CREATE_FOLDER', title: v.category });
            if (cr.ok) {
              logLine(`[建夹·UI] 「${v.category}」成功，等待页面回到源夹…`, 'log-ok');
              // uiCreateFolder 会 location.assign 回源夹 → 整页重载。
              // 等待 content script 重新注入（最多 ~15s）。
              await sleep(2500);
              for (let w = 1; w <= 10; w++) {
                try {
                  const pong = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_PING' });
                  if (pong?.ok) break;
                } catch { /* 尚未注入完成 */ }
                await sleep(1200);
              }
              // 刷新夹映射（UI 建夹拿不到 mlid）
              const ref = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids, skipEntries: true }).catch(() => null);
              if (ref?.ok && ref.folderByTitle[v.category]) {
                Object.assign(folderByTitle, ref.folderByTitle);
                created[v.category] = folderByTitle[v.category];
                logLine(`[页面] 源夹已恢复`, 'log-info');
              } else {
                // 页面没恢复成功：视为 UI 路线失败，让接口路线接管
                cr = { ok: false, error: '建夹后页面未能恢复到源夹' };
              }
            } else {
              logLine(`[建夹·UI] 失败：${cr.error}，改用接口…`, 'log-info');
            }
          } catch { /* 页面不在/未注入，走接口 */ }

          // 路线2：接口建夹 + 412 冷却重试
          if (!cr?.ok) {
            for (let attempt = 1; attempt <= 3; attempt++) {
              cr = await chrome.runtime.sendMessage({ type: 'createFolderIfMissing', title: v.category, cookies: init.cookies });
              if (cr.ok) break;
              if (!/412/.test(cr.error) || attempt === 3) break;
              logLine(`⏳ 建夹风控，冷却 15 秒（${attempt}/3）`, 'log-info');
              await new Promise((r) => setTimeout(r, 15000));
            }
            if (!cr.ok) { logLine(`✗ 建夹失败「${v.category}」：${cr.error}`, 'log-fail'); continue; }
            created[v.category] = cr.id;
            logLine(`[建夹·接口] 「${v.category}」成功`, 'log-ok');
          }
          folderByTitle[v.category] = folderByTitle[v.category] ?? cr.id;
        }

        setStatus(`第${pageNo}页 移动：${entry.title} → ${v.category}`);
        // 移动 + 内联重试：瞬时失败（风控/渲染未就绪）等 2s 再试，最多 2 次
        let mResp = null;
        for (let attempt = 0; attempt <= 2; attempt++) {
          if (attempt > 0) {
            logLine(`⏳ 移动失败，${attempt === 1 ? '2' : '5'} 秒后重试（${attempt}/2）`, 'log-info');
            await sleep(attempt === 1 ? 2000 : 5000);
          }
          const fresh = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' });
          const idx = fresh.ok ? fresh.items.findIndex((it) => it.title === entry.title) : -1;
          if (idx < 0) { mResp = { ok: false, error: '条目已不在当前源夹页面' }; break; }
          mResp = await chrome.tabs.sendMessage(tab.id, {
            type: 'FAV_MOVE_BY_INDEX', index: idx, targetFolder: v.category,
          });
          if (mResp.ok) break;
        }
        if (!mResp.ok) {
          logLine(`✗ ${entry.title} 移动失败：${mResp.error}`, 'log-fail');
          results.push({ entry: { title: entry.title }, toFolderTitle: v.category, ok: false, error: mResp.error });
        } else {
          logLine(`✓ ${entry.title} → ${v.category}`, 'log-ok');
          results.push({ entry: { title: entry.title }, toFolderTitle: v.category, ok: true });
          okCount++;
          adjustCounts(ids[0] ?? 0, -1, v.category, +1);
        }
        $('progress').textContent = `${okCount}`;
      }

      logLine(`[第 ${pageNo} 页] 完成`, 'log-info');
      if (!list.hasMore) break;
      let nxt = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_NEXT_PAGE' });
      if (!nxt.ok) {
        // 建夹对话框等操作可能让分页组件失焦——重试一次
        await sleep(1500);
        nxt = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_NEXT_PAGE' });
      }
      if (!nxt.ok) { logLine('✗ 翻页失败，停止', 'log-fail'); break; }
    }

    state.lastResult = { results };
    renderResults(results);
    showView('report');
    $('retry').hidden = !results.some((r) => !r.ok);
    setStatus(`完成：移动 ${okCount} / 失败 ${results.length - okCount} / 留原地 ${skipCount}`);
  } catch (err) {
    if (err.message === '__STOP__') setStatus('已中止');
    else setStatus(`失败: ${err.message}`);
  } finally {
    setBusy(false);
    state.running = false;
    state.paused = false;
    $('pause').hidden = true;
    $('progress').textContent = '';
  }
});





function renderResults(results, total, skipped) {
  const view = $('view-plan');
  view.textContent = '';
  for (const r of results) {
    const card = document.createElement('div');
    card.className = 'card' + (!r.ok ? ' low' : '');
    const row = document.createElement('div');
    row.className = 'title-row';
    const link = document.createElement('a');
    link.href = `https://www.bilibili.com/video/${r.entry.bvid}`;
    link.target = '_blank';
    link.textContent = r.entry.title;
    const st = document.createElement('span');
    st.className = 'conf';
    st.textContent = r.ok ? `→ ${r.toFolderTitle}` : `✗ ${r.error?.slice(0, 40)}`;
    row.append(link, st);
    card.append(row);
    view.append(card);
  }
}

// 重试：仅重跑上一轮失败的条目（逐条流水线复用）。
$('retry').addEventListener('click', async () => {
  const last = state.lastResult;
  if (!last) return;
  const failed = last.results.filter((r) => !r.ok);
  if (!failed.length) { $('retry').hidden = true; return; }
  setBusy(true);
  const [tab] = await chrome.tabs.query({ url: 'https://space.bilibili.com/*/favlist*' });
  if (!tab) { setStatus('未找到收藏夹页面，无法重试'); setBusy(false); return; }
  let fixed = 0;
  for (const r of failed) {
    setStatus(`重试：${r.entry.title}`);
    // 失败条目仍在源夹某页：逐页找它（重试量小，可接受）
    const mResp = await retryMoveByTitle(tab.id, r.entry.title, r.toFolderTitle);
    if (mResp.ok) { fixed++; r.ok = true; logLine(`✓ 重试成功 ${r.entry.title} → ${r.toFolderTitle}`, 'log-ok'); }
    else logLine(`✗ 重试仍失败 ${r.entry.title}：${mResp.error}`, 'log-fail');
  }
  setBusy(false);
  if (!state.lastResult.results.some((x) => !x.ok)) $('retry').hidden = true;
  setStatus(`重试完成：${fixed}/${failed.length} 成功`);
});

// 重试辅助：逐页找标题对应的卡片并移动（重试量小）。
async function retryMoveByTitle(tabId, title, targetFolder) {
  for (;;) {
    const cur = await chrome.tabs.sendMessage(tabId, { type: 'FAV_LIST_CURRENT' });
    if (!cur.ok) return { ok: false, error: cur.error };
    const hit = cur.items.find((it) => it.title === title);
    if (hit) {
      return chrome.tabs.sendMessage(tabId, { type: 'FAV_MOVE_BY_INDEX', index: hit.index, targetFolder });
    }
    if (!cur.hasMore) return { ok: false, error: `全部分页未找到「${title}」` };
    const nxt = await chrome.tabs.sendMessage(tabId, { type: 'FAV_NEXT_PAGE' });
    if (!nxt.ok) return { ok: false, error: '翻页失败' };
  }
}


function setBusy(b) {
  $('scan').disabled = b || !selectedIds().length;
}
$('settings').addEventListener('click', () => {
  $('settings-overlay').classList.add('open');
});


$('settings-close').addEventListener('click', () => {
  $('settings-overlay').classList.remove('open');
  loadFolders(); // settings may have changed LLM config; refresh nothing critical but stay consistent
});

$('reload').addEventListener('click', async () => {
  $('folders').textContent = '加载收藏夹中…';
  await loadFolders();
});

loadFolders();
