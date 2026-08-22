import { getBilibiliCookies, isLoggedIn } from '../background/bilibili-cookies.js';
import { listOwnFolders } from '../background/bilibili-favorites.js';
import { getMyMid } from '../background/bilibili-user.js';
import { loadConfig } from '../shared/config.js';

const $ = (id) => document.getElementById(id);
const state = { plan: null, threshold: 0.6 };

function setStatus(text) { $('status').textContent = text ?? ''; } // textContent: API 错误文本不可信

async function loadFolders() {
  try {
    const cookies = await getBilibiliCookies();
    if (!isLoggedIn(cookies)) {
      $('folders').textContent = '未检测到 B 站登录态，请先登录 bilibili.com 后刷新本面板。';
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

function renderPlan(plan) {
  const view = $('view-plan');
  view.textContent = '';
  plan.actions.forEach((a, idx) => { a.enabled = true; });

  for (const a of plan.actions) {
    const card = document.createElement('div');
    card.className = 'card' + (a.confidence < state.threshold ? ' low' : '');

    const titleRow = document.createElement('div');
    titleRow.className = 'title-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.title = '取消勾选则本条不执行';
    cb.addEventListener('change', () => {
      a.enabled = cb.checked;
      updateSummary();
    });
    const link = document.createElement('a');
    link.href = `https://www.bilibili.com/video/${a.entry.bvid}`;
    link.target = '_blank';
    link.textContent = a.entry.title;
    const conf = document.createElement('span');
    conf.className = 'conf';
    conf.textContent = `${Math.round(a.confidence * 100)}%`;
    titleRow.append(cb, link, conf);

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
  updateSummary();
}

function updateSummary() {
  const plan = state.plan;
  if (!plan) return;
  const active = plan.actions.filter((a) => a.enabled !== false && a.toFolderTitle);
  const total = plan.actions.filter((a) => a.enabled !== false).length;
  const willCreate = [...new Set(
    active.filter((a) => a.toFolderId === null).map((a) => a.toFolderTitle),
  )];
  $('summary').textContent =
    `${active.length}/${total} 条移动` + (willCreate.length ? `，新建 ${willCreate.length} 夹` : '');
}

function showView(name) {
  // 'plan' = pre-execution preview; 'report' = post-execution result view.
  const planLike = name === 'plan' || name === 'report';
  $('view-select').hidden = name !== 'select';
  $('view-plan').hidden = !planLike;
  $('back').hidden = name !== 'select';
  $('execute').hidden = name !== 'plan';
  $('scan').hidden = name !== 'select';
}

$('scan').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return;
  setBusy(true);
  setStatus('正在拉取条目并调用 LLM 分类…（条目多时较慢）');
  try {
    if (!resp.ok) throw new Error(resp.error);
    const resp = await chrome.runtime.sendMessage({
      type: 'buildPlan',
      sourceFolderIds: ids,
      incremental: $('incremental').checked,
    });
    renderPlan(resp.plan);
    showView('plan');
    setStatus('');
  } catch (err) {
    setStatus(`失败: ${err.message}`);
  } finally {
    setBusy(false);
  }
});

async function runPlan(plan) {
  setBusy(true);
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

$('execute').addEventListener('click', async () => {
  const plan = { ...state.plan, actions: state.plan.actions.filter((a) => a.enabled !== false) };
  if (!plan.actions.length) { setStatus('没有勾选任何条目'); return; }
  if (!confirm(`确认执行 ${plan.actions.length} 条？将新建缺失收藏夹并移动对应条目。`)) return;
  const ok = await runPlan(plan);
  if (ok) showView('report'); // keep cards visible as the report
});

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
  $('execute').disabled = b || !state.plan;
}
$('settings').addEventListener('click', () => {
  $('settings-overlay').classList.add('open');
});


$('settings-close').addEventListener('click', () => {
  $('settings-overlay').classList.remove('open');
  loadFolders(); // settings may have changed LLM config; refresh nothing critical but stay consistent
});
loadFolders();
