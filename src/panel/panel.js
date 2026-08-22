import { getBilibiliCookies, isLoggedIn } from '../background/bilibili-cookies.js';
import { listOwnFolders } from '../background/bilibili-favorites.js';
import { getMyMid } from '../background/bilibili-user.js';
import { loadConfig, ensureLlmOriginAllowed } from '../shared/config.js';

const $ = (id) => document.getElementById(id);
const state = { plan: null, threshold: 0.6 };

function setStatus(text) { $('status').textContent = text ?? ''; } // textContent: API 错误文本不可信

async function loadFolders() {
  try {
    const cookies = await getBilibiliCookies();
    if (!isLoggedIn(cookies)) {
      $('folders').textContent =
        '未检测到 B 站登录态（SESSDATA/bili_jct 缺失）。请打开 bilibili.com 登录后重开侧边栏。';
      return;
    }
    const mid = await getMyMid(cookies);
    const folders = await listOwnFolders(cookies, mid);
    const box = $('folders');
    box.textContent = '';
    for (const f of folders) {
      const row = document.createElement('label');
      row.className = 'folder';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = f.id;
      cb.addEventListener('change', refreshButtons);
      row.append(cb, `${f.title} (${f.media_count})`);
      box.append(row);
    }
    const cfg = await loadConfig();
    state.threshold = cfg.confidenceThreshold;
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
    card.className = 'card' + (a.confidence < state.threshold ? ' low' : '');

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

// 一键整理：分批分类 + 直接执行移动，无需逐条确认。
$('scan').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return;
  setBusy(true);
  clearLog();
  logLine(`[开始] 整理 ${ids.length} 个源夹`, 'log-info');
  // permissions.request 需要用户手势上下文：必须在面板点击内发起，
  // 放到 service worker 里弹窗不会出现，fetch 依旧被 CORS 拦截。
  try {
    const cfg = await loadConfig();
    await ensureLlmOriginAllowed(cfg.llmBaseUrl);
  } catch (err) {
    setStatus(`失败: ${err.message}`);
    setBusy(false);
    return;
  }
  const prog = (msg) => {
    if (msg?.type === 'fetchProgress') {
      logLine(`[拉取] ${msg.folder}：共 ${msg.total} 条，失效 ${msg.dead}、重复 ${msg.dup}，保留 ${msg.kept}`, 'log-info');
    }
    if (msg?.type === 'fetchDone') logLine(`[拉取] 完成，待分类 ${msg.entries} 条`, 'log-info');
    if (msg?.type === 'cacheStats') {
      logLine(`[缓存] 命中 ${msg.hits} 条（零 token），新分类 ${msg.fresh} 条`, 'log-info');
    }
    if (msg?.type === 'classifyProgress') {
      setStatus(`分批分类中 ${msg.done}/${msg.total} 批…`);
      logLine(`[分类] 批次 ${msg.done}/${msg.total} 完成`, 'log-info');
    }
    if (msg?.type === 'execPhase') logLine('[移动] 开始逐条移动', 'log-info');
    if (msg?.type === 'execProgress') {
      const t = msg.current ?? {};
      setStatus(`逐条移动 ${msg.done}/${msg.total}`);
      logLine(`[${msg.done}/${msg.total}] ${t.title} → ${t.to}`, 'log-ok');
    }
    if (msg?.type === 'execItemResult') {
      logLine(`✗ ${msg.title} 失败：${msg.error}`, 'log-fail');
    }
  };
  chrome.runtime.onMessage.addListener(prog);
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'buildPlan', sourceFolderIds: ids });
    if (!resp.ok) throw new Error(resp.error);
    const plan = resp.plan;
    state.plan = plan;

    const movable = plan.actions.filter((a) => a.toFolderTitle).length;
    if (!movable && !plan.toCreate.length) {
      setStatus('没有可移动的条目（全部低置信或已在目标位置）');
      showView('plan');
      return;
    }

    // 直接操作：跳过预览确认，立即执行。
    const ok = await runPlan(plan);
    if (ok) {
      renderPlan(plan); // cards now serve as the execution report
      showView('report');
    }
  } catch (err) {
    setStatus(`失败: ${err.message}`);
  } finally {
    chrome.runtime.onMessage.removeListener(prog);
    setBusy(false);
  }
});

async function runPlan(plan) {
  const done = (ok, total) => { $('progress').textContent = total ? `${ok}/${total}` : ''; };
  try {
    // Chunked progress: executor reports via runtime messages.
    const onMsg = (msg) => { if (msg?.type === 'execProgress') done(msg.done, msg.total); };
    chrome.runtime.onMessage.addListener(onMsg);
    const resp = await chrome.runtime.sendMessage({ type: 'executePlan', plan });
    chrome.runtime.onMessage.removeListener(onMsg);
    if (!resp.ok) throw new Error(resp.error);
    const failed = resp.result.results.filter((r) => !r.ok);
    setStatus(failed.length
      ? `完成：${resp.result.results.length - failed.length} 成功 / ${failed.length} 失败`
      : `全部完成，共处理 ${resp.result.results.length} 条`);
    state.lastResult = resp.result;
    $('retry').hidden = !failed.length;
    return true;
  } catch (err) {
    setStatus(`执行失败: ${err.message}`);
    return false;
  } finally {
    setBusy(false);
    done(0, 0);
  }
}

// O3: rerun only the failed actions of the last execution.
$('retry').addEventListener('click', async () => {
  const last = state.lastResult;
  if (!last) return;
  const failedActions = last.results.filter((r) => !r.ok).map((r) => r.action ?? r);
  const ok = await runPlan({ toCreate: [], actions: failedActions });
  if (ok && !state.lastResult.results.some((r) => !r.ok)) $('retry').hidden = true;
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
