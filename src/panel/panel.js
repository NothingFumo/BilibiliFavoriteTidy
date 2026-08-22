import { getBilibiliCookies, isLoggedIn } from '../background/bilibili-cookies.js';
import { listOwnFolders } from '../background/bilibili-favorites.js';
import { getMyMid } from '../background/bilibili-user.js';

const $ = (id) => document.getElementById(id);
const state = { plan: null };

function setStatus(html) { $('status').innerHTML = html ?? ''; }

async function loadFolders() {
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
    card.className = 'card' + (a.confidence < 0.6 ? ' low' : '');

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
  const moved = plan.actions.filter((a) => a.toFolderTitle).length;
  $('summary').textContent = `${moved}/${plan.actions.length} 条移动` + (plan.toCreate.length ? `，新建 ${plan.toCreate.length} 夹` : '');
}

function showView(name) {
  $('view-select').hidden = name !== 'select';
  $('view-plan').hidden = name !== 'plan';
  $('back').hidden = name !== 'plan';
  $('execute').hidden = name !== 'plan';
  $('scan').hidden = name !== 'select';
}

$('scan').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return;
  setBusy(true);
  setStatus('正在拉取条目并调用 LLM 分类…（条目多时较慢）');
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'buildPlan', sourceFolderIds: ids });
    if (!resp.ok) throw new Error(resp.error);
    state.plan = resp.plan;
    renderPlan(resp.plan);
    showView('plan');
    setStatus('');
  } catch (err) {
    setStatus(`失败: ${err.message}`);
  } finally {
    setBusy(false);
  }
});

$('execute').addEventListener('click', async () => {
  if (!state.plan) return;
  if (!confirm('确认按预览执行？将新建缺失收藏夹并移动/移除对应条目。')) return;
  setBusy(true);
  const done = (ok, total) => { $('progress').textContent = total ? `${ok}/${total}` : ''; };
  try {
    // Chunked progress: executor reports via runtime messages.
    const onMsg = (msg) => { if (msg?.type === 'execProgress') done(msg.done, msg.total); };
    chrome.runtime.onMessage.addListener(onMsg);
    const resp = await chrome.runtime.sendMessage({ type: 'executePlan', plan: state.plan });
    chrome.runtime.onMessage.removeListener(onMsg);
    if (!resp.ok) throw new Error(resp.error);
    const failed = resp.result.results.filter((r) => !r.ok);
    setStatus(failed.length
      ? `<span style="color:#d97706">完成：${resp.result.results.length - failed.length} 成功 / ${failed.length} 失败</span>`
      : `全部完成，共处理 ${resp.result.results.length} 条`);
    showView('plan'); // keep cards visible as the report
    state.plan = null;
    $('execute').disabled = true;
  } catch (err) {
    setStatus(`执行失败: ${err.message}`);
  } finally {
    setBusy(false);
    done(0, 0);
  }
});

$('back').addEventListener('click', () => { showView('select'); refreshButtons(); });

$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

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
