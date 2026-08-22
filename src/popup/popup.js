import { getBilibiliCookies, isLoggedIn } from '../background/bilibili-cookies.js';
import { listOwnFolders } from '../background/bilibili-favorites.js';
import { getMyMid } from '../background/bilibili-user.js';

const $ = (id) => document.getElementById(id);
const state = { plan: null };

function setStatus(text) { $('status').textContent = text ?? ''; }

async function loadFolders() {
  const cookies = await getBilibiliCookies();
  if (!isLoggedIn(cookies)) {
    $('folders').textContent = '未检测到 B 站登录态，请先登录 bilibili.com 后重开本插件。';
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
    cb.dataset.title = f.title;
    cb.addEventListener('change', () => { $('scan').disabled = ![...box.querySelectorAll('input:checked')].length; });
    row.append(cb, `${f.title} (${f.media_count})`);
    box.append(row);
  }
}

function renderPlan(plan) {
  const tbody = $('planBody');
  tbody.textContent = '';
  for (const a of plan.actions) {
    const tr = document.createElement('tr');
    if (a.confidence < 0.6) tr.className = 'low';

    const td1 = document.createElement('td');
    const link = document.createElement('a');
    link.href = `https://www.bilibili.com/video/${a.entry.bvid}`;
    link.target = '_blank';
    link.textContent = a.entry.title.slice(0, 40);
    td1.append(link);

    const td2 = document.createElement('td');
    td2.className = 'target';
    if (!a.toFolderTitle) {
      td2.textContent = '留在原处';
    } else if (a.toFolderId === null && plan.toCreate.includes(a.toFolderTitle)) {
      const b = document.createElement('span'); b.className = 'badge new'; b.textContent = '新建 ';
      td2.append(b, a.toFolderTitle);
    } else {
      td2.textContent = a.toFolderTitle;
    }

    const td3 = document.createElement('td');
    td3.textContent = `${Math.round(a.confidence * 100)}%`;

    const td4 = document.createElement('td');
    td4.className = 'reason';
    td4.textContent = a.reason ?? '';

    tr.append(td1, td2, td3, td4);
    tbody.append(tr);
  }
  const moved = plan.actions.filter((a) => a.toFolderTitle).length;
  const created = plan.toCreate.length;
  $('summary').textContent = `共 ${plan.actions.length} 条：${moved} 条将移动${created ? `，新建 ${created} 个收藏夹` : ''}`;
  $('plan').hidden = false;
  $('execute').disabled = false;
}

$('scan').addEventListener('click', async () => {
  const ids = [...document.querySelectorAll('#folders input:checked')].map((i) => Number(i.value));
  if (!ids.length) return;
  $('scan').disabled = true;
  $('execute').disabled = true;
  setStatus('正在拉取条目并调用 LLM 分类…（条目多时较慢）');
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'buildPlan', sourceFolderIds: ids });
    if (!resp.ok) throw new Error(resp.error);
    state.plan = resp.plan;
    renderPlan(resp.plan);
    setStatus('');
  } catch (err) {
    setStatus(`失败: ${err.message}`);
  } finally {
    $('scan').disabled = false;
  }
});

$('execute').addEventListener('click', async () => {
  if (!state.plan) return;
  if (!confirm('确认按预览执行？将新建缺失收藏夹并移动/移除对应条目。')) return;
  $('execute').disabled = true;
  setStatus('执行中…');
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'executePlan', plan: state.plan });
    if (!resp.ok) throw new Error(resp.error);
    const failed = resp.result.results.filter((r) => !r.ok);
    setStatus(failed.length
      ? `完成，${resp.result.results.length - failed.length} 成功 / ${failed.length} 失败（详见控制台）`
      : `全部完成，共处理 ${resp.result.results.length} 条`);
    console.table(failed.map((f) => ({ title: f.entry.title, error: f.error })));
  } catch (err) {
    setStatus(`执行失败: ${err.message}`);
  }
});

$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

loadFolders();
