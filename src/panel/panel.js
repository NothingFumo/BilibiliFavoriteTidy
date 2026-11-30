import { startTidyRun } from './start-tidy.js';

const $ = (id) => document.getElementById(id);
const state = { run: null, paused: false };

function logLine(text, cls = 'log-info') {
  const box = $('log');
  const line = document.createElement('div');
  line.className = `log-line ${cls}`;
  line.textContent = text;
  box.append(line);
  box.scrollTop = box.scrollHeight;
}

function setStatus(text) {
  $('status').textContent = text ?? '';
}

function fmtDur(ms) {
  if (!Number.isFinite(ms)) return '—';
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds >= 60
    ? `${Math.floor(seconds / 60)}分${seconds % 60}秒`
    : `${seconds}秒`;
}

function selectedFolder() {
  const radio = document.querySelector('#folders input:checked');
  if (!radio) return null;
  const row = radio.closest('.folder');
  return {
    id: Number(radio.value),
    title: row?.querySelector('span')?.textContent.trim() ?? '',
    count: Number(row?.querySelector('.folder-count')?.dataset.count) || 0,
  };
}

function refreshButtons() {
  $('scan').disabled = !selectedFolder() || Boolean(state.run);
}

async function loadFolders() {
  $('folders').textContent = '加载收藏夹中…';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'listFolders' });
    if (!response?.ok) throw new Error(response?.error ?? '加载收藏夹失败');
    renderFolders(response.folders ?? []);
  } catch (err) {
    $('folders').textContent = `加载收藏夹失败：${err.message}`;
    $('scan').disabled = true;
  }
}

function renderFolders(folders) {
  const box = $('folders');
  box.textContent = '';
  for (const folder of folders) {
    const row = document.createElement('label');
    row.className = 'folder';
    row.dataset.folderId = folder.id;

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'source-folder';
    radio.value = String(folder.id);
    radio.addEventListener('change', refreshButtons);

    const label = document.createElement('span');
    label.textContent = `${folder.title} `;

    const count = document.createElement('b');
    count.className = 'folder-count';
    count.dataset.count = folder.media_count ?? 0;
    count.textContent = `(${folder.media_count ?? 0})`;

    row.append(radio, label, count);
    box.append(row);
  }
  refreshButtons();
}

function adjustCounts(sourceId, targetTitle) {
  for (const row of document.querySelectorAll('#folders .folder')) {
    const id = Number(row.dataset.folderId);
    const title = row.querySelector('span')?.textContent.trim();
    const count = row.querySelector('.folder-count');
    if (!count) continue;
    const current = Number(count.dataset.count) || 0;
    if (id === sourceId) {
      count.dataset.count = Math.max(0, current - 1);
      count.textContent = `(${count.dataset.count})`;
    } else if (targetTitle && title === targetTitle) {
      count.dataset.count = current + 1;
      count.textContent = `(${count.dataset.count})`;
    }
  }
}

function showView(name) {
  $('view-select').hidden = name !== 'select';
  $('view-plan').hidden = name !== 'report';
  $('scan').hidden = name !== 'select';
  if (name === 'select') refreshButtons();
}

function renderReport(result) {
  showView('report');
  const list = $('result-list');
  list.textContent = '';

  if (result.entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'card';
    empty.textContent = '本轮没有可移动的条目（全部留原地或失败）';
    list.append(empty);
  }

  for (const entry of result.entries) {
    const card = document.createElement('div');
    card.className = 'card' + (entry.outcome === 'failed' ? ' low' : '');

    const row = document.createElement('div');
    row.className = 'title-row';

    const title = document.createElement('span');
    title.className = 'entry-title';
    title.textContent = entry.title;
    if (entry.bvid) {
      const link = document.createElement('a');
      link.href = `https://www.bilibili.com/video/${entry.bvid}`;
      link.target = '_blank';
      link.append(title);
      row.append(link);
    } else {
      row.append(title);
    }

    const status = document.createElement('span');
    status.className = 'conf';
    status.textContent =
      entry.outcome === 'moved'
        ? `→ ${entry.target}`
        : entry.outcome === 'skipped'
          ? '留原地'
          : `✗ ${entry.error?.slice(0, 40) ?? '失败'}`;
    row.append(status);
    card.append(row);
    list.append(card);
  }

  const elapsed = fmtDur(result.elapsedMs);
  const total = result.entries.length;
  if (result.status === 'aborted') {
    setStatus(`已中止：处理 ${total} 条，耗时 ${elapsed}`);
  } else if (result.status === 'interrupted') {
    setStatus(`已中断：处理 ${total} 条，耗时 ${elapsed}${result.error ? `（${result.error}）` : ''}`);
  } else {
    setStatus(
      `完成：移动 ${result.counts.moved} / 失败 ${result.counts.failed} / 留原地 ${result.counts.skipped} · 共 ${total} 条 · 耗时 ${elapsed}`,
    );
  }
}

function handleEvent(event) {
  if (event.type === 'log') {
    logLine(event.text, `log-${event.level}`);
  } else if (event.type === 'progress') {
    $('progress').textContent = `已处理${event.done}条耗时${fmtDur(event.elapsedMs)}`;
  }
}

$('pause').addEventListener('click', () => {
  if (!state.run) return;
  state.paused = !state.paused;
  if (state.paused) state.run.pause();
  else state.run.resume();
  $('pause').textContent = state.paused ? '继续' : '暂停';
  logLine(state.paused ? '⏸ 已暂停（点「继续」恢复）' : '▶ 继续');
});

$('stop').addEventListener('click', () => {
  if (!state.run) return;
  state.run.abort();
  $('stop').disabled = true;
  logLine('■ 请求中止…', 'log-fail');
});

$('log-clear').addEventListener('click', () => {
  $('log').textContent = '';
});

$('back').addEventListener('click', () => showView('select'));

$('settings').addEventListener('click', () => {
  $('settings-overlay').classList.add('open');
});

$('settings-close').addEventListener('click', () => {
  $('settings-overlay').classList.remove('open');
});

$('reload').addEventListener('click', loadFolders);

$('custom-prompt-save').addEventListener('click', async () => {
  const text = $('custom-prompt').value.trim();
  await chrome.storage.local.set({ customPrompt: text });
  logLine(text ? '✓ 自定义提示词已保存' : '✓ 自定义提示词已清空', 'log-ok');
});

(async () => {
  try {
    const { customPrompt } = await chrome.storage.local.get('customPrompt');
    if (customPrompt) $('custom-prompt').value = customPrompt;
  } catch {
    // 首次无值
  }
})();

$('scan').addEventListener('click', async () => {
  const source = selectedFolder();
  if (!source || state.run) return;

  clearLog();
  setStatus(`开始整理「${source.title}」…`);
  $('pause').hidden = false;
  $('stop').hidden = false;
  $('stop').disabled = false;
  $('pause').textContent = '暂停';
  $('scan').disabled = true;
  state.paused = false;

  let handle;
  try {
    handle = await startTidyRun({
      source: { id: source.id, title: source.title },
      customPrompt: $('custom-prompt').value.trim(),
      onEvent: handleEvent,
    });
  } catch (err) {
    setStatus(`失败：${err.message}`);
    logLine(`✗ ${err.message}`, 'log-fail');
    $('pause').hidden = true;
    $('stop').hidden = true;
    refreshButtons();
    return;
  }

  state.run = handle;

  try {
    const result = await handle.done;
    for (const entry of result.entries) {
      if (entry.outcome === 'moved') adjustCounts(source.id, entry.target);
    }
    renderReport(result);
  } catch (err) {
    setStatus(`失败：${err.message}`);
    logLine(`✗ ${err.message}`, 'log-fail');
  } finally {
    state.run = null;
    state.paused = false;
    $('pause').hidden = true;
    $('stop').hidden = true;
    $('progress').textContent = '';
    refreshButtons();
  }
});

function clearLog() {
  $('log').textContent = '';
}

loadFolders();
