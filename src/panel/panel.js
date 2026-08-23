const $ = (id) => document.getElementById(id);
const state = { plan: null, session: null, lastResult: null, created: null };

function setStatus(text) { $('status').textContent = text ?? ''; } // textContent: API 错误文本不可信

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
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = f.id;
      cb.addEventListener('change', refreshButtons);
      row.append(cb, `${f.title} (${f.media_count})`);
      box.append(row);
    }
  } catch (err) {
    $('folders').textContent = `加载收藏夹失败：${err.message}`;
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

function updateSummary() {
  const plan = state.plan;
  if (!plan) return;
  const active = plan.actions.filter((a) => a.toFolderTitle);
  const total = plan.actions.length;
  const willCreate = [...new Set(
    active.filter((a) => a.toFolderId === null).map((a) => a.toFolderTitle),
  )];
  $('summary').textContent =
    `${active.length}/${total} 条移动` + (willCreate.length ? `，新建 ${willCreate.length} 夹` : '');
}

function showView(name) {
  // 'plan' = result/report view; 'select' = folder picking.
  const planLike = name === 'plan' || name === 'report';
  $('view-select').hidden = name !== 'select';
  $('view-plan').hidden = !planLike;
  $('back').hidden = name !== 'select';
  $('scan').hidden = name !== 'select';
}

// 移动日志：逐条追加，自动滚底。
function logLine(text, cls = 'log-info') {
  const box = $('log');
  box.hidden = false;
  const line = document.createElement('div');
  line.className = `log-line ${cls}`;
  line.textContent = text; // textContent：远端文本不可信
  box.append(line);
  box.scrollTop = box.scrollHeight;
}

function clearLog() {
  const box = $('log');
  box.textContent = '';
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

  setBusy(true);
  clearLog();
  const results = [];

  try {
    // ── 阶段1：从页面读取全部条目（含自动翻页），零 API ──
    logLine('[阶段] 从收藏页读取全部条目（自动翻页中）…', 'log-info');
    const list = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_ALL' });
    if (!list.ok) throw new Error(list.error);
    const entries = list.items; // [{pageIndex, title}]
    logLine(`[拉取] 共 ${entries.length} 条条目`, 'log-info');
    if (!entries.length) { setStatus('源夹为空'); showView('select'); return; }

    // 收藏夹清单仍走一次接口（面板需要 title->id 建新夹映射）
    const init = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids, skipEntries: true }).catch(() => null);
    const existing = init?.ok ? init.existing : [];
    const folderByTitle = init?.ok ? init.folderByTitle : {};

    // ── 阶段2：逐条处理（分类 → 建夹 → UI 移动）──
    let created = {}; // title -> id
    let okCount = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const label = `[${i + 1}/${entries.length}]`;

      // 2a. 分类（元数据只有标题；intro/UP 主页面 DOM 不提供）
      setStatus(`${label} 分类中：${entry.title}`);
      logLine(`${label} 分类 ${entry.title}`, 'log-info');
      const cResp = await chrome.runtime.sendMessage({
        type: 'classifyOneBatch',
        entries: [{ title: entry.title, intro: '', upper: { name: '' }, duration: null, bvid: `page-${i}`, id: -1, folderId: -1 }],
        existingFolders: existing,
      });
      if (!cResp.ok) { logLine(`✗ ${label} 分类失败：${cResp.error}（跳过）`, 'log-fail'); continue; }
      const v = cResp.verdicts[0];
      logLine(`${label} 判定：${v.category ?? '留在原处'} — ${v.reason ?? ''}`, 'log-info');
      if (!v.category) { continue; } // LLM 判定无类别则留原地

      // 2b. 目标夹不存在则先建（建夹无 UI 入口，保留接口）
      if (init?.ok && !folderByTitle[v.category] && !created[v.category]) {
        setStatus(`${label} 新建收藏夹「${v.category}」`);
        let cr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          cr = await chrome.runtime.sendMessage({ type: 'createFolderIfMissing', title: v.category, cookies: init.cookies });
          if (cr.ok) break;
          if (!/412/.test(cr.error) || attempt === 3) break;
          logLine(`⏳ 建夹触发风控，冷却 15 秒后重试（${attempt}/3）`, 'log-info');
          await new Promise((r) => setTimeout(r, 15000));
        }
        if (!cr.ok) { logLine(`✗ 建夹失败「${v.category}」：${cr.error}`, 'log-fail'); continue; }
        created[v.category] = cr.id;
        folderByTitle[v.category] = cr.id;
        logLine(`[建夹] 「${v.category}」创建成功`, 'log-ok');
      }

      // 2c. 移动：纯页面 UI 自动化（按标题查找 + 自动翻页）
      setStatus(`${label} 移动：${entry.title} → ${v.category}`);
      const mResp = await chrome.tabs.sendMessage(tab.id, {
        type: 'FAV_MOVE_BY_TITLE', title: entry.title, targetFolder: v.category,
      });
      if (!mResp.ok) {
        logLine(`✗ [${i + 1}/${entries.length}] ${entry.title} 移动失败：${mResp.error}`, 'log-fail');
        results.push({ entry: { bvid: `page-${i}`, title: entry.title }, toFolderTitle: v.category, ok: false, error: mResp.error });
      } else {
        logLine(`✓ [${i + 1}/${entries.length}] ${entry.title} → ${v.category}`, 'log-ok');
        results.push({ entry: { bvid: `page-${i}`, title: entry.title }, toFolderTitle: v.category, ok: true });
        okCount++;
      }
      $('progress').textContent = `${okCount}/${entries.length}`;
    }

    // ── 阶段3：汇总 ──
    state.lastResult = { results };
    renderResults(results);
    showView('report');
    $('retry').hidden = !results.some((r) => !r.ok);
    setStatus(`完成：成功 ${okCount} / 失败 ${results.length - okCount} / 留原地 ${entries.length - results.length}`);
  } catch (err) {
    setStatus(`失败: ${err.message}`);
  } finally {
    setBusy(false);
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
    const mResp = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_MOVE_BY_TITLE', title: r.entry.title, targetFolder: r.toFolderTitle });
    if (mResp.ok) { fixed++; r.ok = true; logLine(`✓ 重试成功 ${r.entry.title} → ${r.toFolderTitle}`, 'log-ok'); }
    else logLine(`✗ 重试仍失败 ${r.entry.title}：${mResp.error}`, 'log-fail');
  }
  setBusy(false);
  if (!state.lastResult.results.some((x) => !x.ok)) $('retry').hidden = true;
  setStatus(`重试完成：${fixed}/${failed.length} 成功`);
});

$('back').addEventListener('click', () => { showView('select'); refreshButtons(); });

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
