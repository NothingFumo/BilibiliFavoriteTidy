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

$('scan').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return;
  if (!state.session) { setStatus('登录态丢失，请点「刷新」'); return; }
  setBusy(true);
  clearLog();

  const results = [];

  try {
    // ── 阶段1：拉取全部条目 ──
    logLine('[阶段] 拉取源夹条目…', 'log-info');
    const init = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids });
    if (!init.ok) throw new Error(init.error);
    const { entries, existing, folderByTitle, cookies, mid } = init;
    logLine(`[拉取] 共 ${entries.length} 条有效条目`, 'log-info');

    // ── 阶段2：逐条处理（分类 → 建夹 → 移动）──
    let created = {}; // title -> id
    let okCount = 0, skipCount = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const label = `[${i + 1}/${entries.length}]`;

      // 2a. 分类：单条一请求，缓存命中则 SW 内零 LLM 消耗
      setStatus(`${label} 分类中：${entry.title}`);
      logLine(`${label} 分类 ${entry.title}`, 'log-info');
      const cResp = await chrome.runtime.sendMessage({
        type: 'classifyOneBatch',
        entries: [entry],
        existingFolders: existing,
      });
      if (!cResp.ok) { logLine(`✗ ${label} 分类失败：${cResp.error}（跳过）`, 'log-fail'); results.push({ entry: pick(entry), ok: false, error: cResp.error }); continue; }
      const v = cResp.verdicts[0];
      logLine(`${label} 判定：${v.category ?? '留在原处'}（置信度 ${Math.round(v.confidence * 100)}%）${v.reason ? ' — ' + v.reason : ''}`, 'log-info');

      const action = decide(entry, v, folderByTitle);
      if (!action.toFolderTitle) { skipCount++; continue; } // LLM 判定无类别则留原地

      // 2b. 目标夹不存在则先建
      let dstId = action.toFolderId;
      if (!dstId) {
        if (created[action.toFolderTitle]) dstId = created[action.toFolderTitle];
        else {
          setStatus(`${label} 新建收藏夹「${action.toFolderTitle}」`);
          let cr = null;
          // 风控冷却重试：412 时等 15s 再试，最多 3 次
          for (let attempt = 1; attempt <= 3; attempt++) {
            cr = await chrome.runtime.sendMessage({ type: 'createFolderIfMissing', title: action.toFolderTitle, cookies });
            if (cr.ok) break;
            if (!/412/.test(cr.error) || attempt === 3) break;
            logLine(`⏳ 建夹触发风控，冷却 15 秒后重试（${attempt}/3）`, 'log-info');
            await new Promise((r) => setTimeout(r, 15000));
          }
          if (!cr.ok) { logLine(`✗ 建夹失败「${action.toFolderTitle}」：${cr.error}`, 'log-fail'); results.push({ entry: pick(entry), toFolderTitle: action.toFolderTitle, ok: false, error: cr.error }); continue; }
          created[action.toFolderTitle] = cr.id; dstId = cr.id;
          logLine(`[建夹] 「${action.toFolderTitle}」创建成功`, 'log-ok');
        }
      }
      action.toFolderId = dstId;
      if (dstId === entry.folderId) { skipCount++; continue; } // 已在目标位置

      // 2c. 移动这一条：驱动收藏页 UI（content script 模拟点击），失败回退 API
      setStatus(`${label} 移动：${entry.title} → ${action.toFolderTitle}`);
      let mResp = null;
      try {
        const [tab] = await chrome.tabs.query({ url: 'https://space.bilibili.com/*/favlist*' });
        if (tab) {
          const visible = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_VISIBLE' });
          const idx = visible.items.findIndex((it) => it.title === entry.title);
          if (idx >= 0) {
            mResp = await chrome.tabs.sendMessage(tab.id, {
              type: 'FAV_MOVE_ONE', index: idx, targetFolder: action.toFolderTitle,
            });
            if (mResp.ok) logLine(`✓ [页面] ${entry.title} → ${action.toFolderTitle}`, 'log-ok');
            else logLine(`[页面] UI 移动失败（${mResp.error}），改用接口…`, 'log-info');
          } else {
            logLine(`[页面] 当前页未找到该条目（可能已翻页），改用接口…`, 'log-info');
          }
        }
      } catch { /* content script 不在：直接走接口 */ }
      if (!mResp?.ok) {
        mResp = await chrome.runtime.sendMessage({ type: 'moveSingle', action, mid, cookies });
      }
      if (!mResp.ok) {
        logLine(`✗ [${i + 1}/${entries.length}] ${entry.title} 移动失败：${mResp.error}`, 'log-fail');
        results.push({ entry: pick(entry), toFolderTitle: action.toFolderTitle, confidence: v.confidence, reason: v.reason, ok: false, error: mResp.error });
      } else {
        logLine(`✓ [${i + 1}/${entries.length}] ${entry.title} → ${action.toFolderTitle}`, 'log-ok');
        results.push({ entry: pick(entry), toFolderTitle: action.toFolderTitle, confidence: v.confidence, reason: v.reason, ok: true });
        okCount++;
      }
      $('progress').textContent = `${okCount}/${entries.length}`;
    }

    // ── 阶段3：汇总 ──
    state.lastResult = { results, createdFolderIds: created };
    state.created = created;
    renderResults(results, entries.length, skipCount);
    showView('report');
    $('retry').hidden = !results.some((r) => !r.ok);
    setStatus(`完成：成功 ${okCount} / 失败 ${results.length - okCount} / 留原地或跳过 ${entries.length - results.length}`);
  } catch (err) {
    setStatus(`失败: ${err.message}`);
  } finally {
    setBusy(false);
    $('progress').textContent = '';
  }
});

function pick(e) {
  return { id: e.id, bvid: e.bvid ?? String(e.id), title: e.title, upper: e.upper?.name ?? '', fromFolderId: e.folderId };
}
function decide(entry, v, folderByTitle) {
  // 直接信任 LLM 判定：有类别就归，无类别留原地。
  const targetTitle = v.category ?? null;
  return {
    entry: pick(entry),
    toFolderTitle: targetTitle,
    toFolderId: targetTitle ? (folderByTitle[targetTitle] ?? null) : null,
    confidence: v.confidence,
    reason: v.reason ?? '',
  };
}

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
  let fixed = 0;
  for (const r of failed) {
    setStatus(`重试：${r.entry.title}`);
    const mResp = await chrome.runtime.sendMessage({ type: 'moveSingle', action: { ...r, toFolderId: state.created?.[r.toFolderTitle] ?? null }, mid: state.session.mid, cookies: state.session.cookies });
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
