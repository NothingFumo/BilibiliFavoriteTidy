import { connectTidyHost } from './tidy-host.js';
import { createPanelModel, formatDuration } from './panel-model.js';
import { loadConfig, saveConfig } from '../shared/config.js';
import { buildListFoldersMessage } from '../shared/extension-protocol.js';

const $ = (id) => document.getElementById(id);
const model = createPanelModel();
let hostClient = null;
let hostPromise = null;
let renderedLogs = 0;

function renderView() {
  const { view } = model.getState();
  $('view-select').hidden = view !== 'select';
  $('view-plan').hidden = view !== 'report';
  $('scan').hidden = view !== 'select';
}

function renderFolders() {
  const box = $('folders');
  const { folders, selectedId, foldersError } = model.getState();
  if (foldersError) {
    box.textContent = foldersError;
    return;
  }

  box.textContent = '';
  for (const folder of folders) {
    const row = document.createElement('label');
    row.className = 'folder';
    if (folder.id != null) row.dataset.folderId = folder.id;

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'source-folder';
    radio.value = folder.id == null ? '' : String(folder.id);
    radio.checked = folder.id != null && folder.id === selectedId;
    radio.disabled = folder.id == null;
    radio.addEventListener('change', () => {
      model.selectSource(Number(radio.value));
      renderControls();
    });

    const label = document.createElement('span');
    label.textContent = folder.created ? `${folder.title}（本轮新建）` : `${folder.title} `;

    const count = document.createElement('b');
    count.className = 'folder-count';
    count.dataset.count = folder.count;
    count.textContent = `(${folder.count})`;

    row.append(radio, label, count);
    box.append(row);
  }
}

function renderLogs() {
  const box = $('log');
  const { logs } = model.getState();
  if (logs.length < renderedLogs) {
    box.textContent = '';
    renderedLogs = 0;
  }
  for (let index = renderedLogs; index < logs.length; index += 1) {
    const line = document.createElement('div');
    line.className = `log-line log-${logs[index].level}`;
    line.textContent = logs[index].text;
    box.append(line);
  }
  renderedLogs = logs.length;
  box.scrollTop = box.scrollHeight;
}

function renderReport() {
  const { report } = model.getState();
  const list = $('result-list');
  list.textContent = '';
  if (!report) return;

  if (report.entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'card';
    empty.textContent = '本轮没有可移动的条目（全部留原地或失败）';
    list.append(empty);
  }

  for (const entry of report.entries) {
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
}

function renderControls() {
  const state = model.getState();
  $('scan').disabled = !model.canStart();
  $('pause').hidden = !state.run.active;
  $('stop').hidden = !state.run.active;
  $('stop').disabled = !state.run.active || state.run.stopRequested;
  $('pause').textContent = state.run.paused ? '继续' : '暂停';
  $('status').textContent = state.statusText ?? '';
  $('progress').textContent = state.progress
    ? `已处理${state.progress.done}条耗时${formatDuration(state.progress.elapsedMs)}`
    : '';
}

function renderAll() {
  renderView();
  renderFolders();
  renderLogs();
  renderReport();
  renderControls();
}

function handleHostMessage(message) {
  const { kind, payload } = message;
  if (kind === 'event') {
    model.applyEvent(payload);
    renderLogs();
    renderControls();
  } else if (kind === 'report') {
    model.applyReport(payload);
    renderAll();
  } else if (kind === 'error') {
    model.failRun(payload);
    renderAll();
  }
}

function ensureHostClient() {
  if (hostClient) return Promise.resolve(hostClient);
  if (!hostPromise) {
    hostPromise = connectTidyHost({
      onMessage: handleHostMessage,
      onState: ({ running, paused }) => {
        model.syncRun({ running, paused });
        renderAll();
      },
    })
      .then((client) => {
        hostClient = client;
        return client;
      })
      .catch((err) => {
        hostPromise = null;
        throw err;
      });
  }
  return hostPromise;
}

async function initHost() {
  try {
    await ensureHostClient();
    renderControls();
  } catch (err) {
    model.addLog('fail', `✗ 整理宿主连接失败：${err.message}`);
    renderLogs();
  }
}

function clearLog() {
  model.clearLog();
  renderLogs();
}

async function loadFolders() {
  $('folders').textContent = '加载收藏夹中…';
  try {
    const response = await chrome.runtime.sendMessage(buildListFoldersMessage());
    if (!response?.ok) throw new Error(response?.error ?? '加载收藏夹失败');
    model.loadFolders(response.folders ?? []);
    renderAll();
  } catch (err) {
    model.setFoldersError(`加载收藏夹失败：${err.message}`);
    renderAll();
  }
}

$('pause').addEventListener('click', async () => {
  if (!model.getState().run.active) return;
  const paused = model.togglePause();
  renderLogs();
  renderControls();
  try {
    const client = await ensureHostClient();
    if (paused) await client.pause();
    else await client.resume();
  } catch (err) {
    model.addLog('fail', `✗ ${err.message}`);
    renderLogs();
  }
});

$('stop').addEventListener('click', async () => {
  if (!model.requestStop()) return;
  renderLogs();
  renderControls();
  try {
    const client = await ensureHostClient();
    await client.abort();
  } catch (err) {
    model.addLog('fail', `✗ ${err.message}`);
    renderLogs();
  }
});

$('log-clear').addEventListener('click', clearLog);

$('back').addEventListener('click', () => {
  model.goSelect();
  renderAll();
});

$('settings').addEventListener('click', () => {
  $('settings-overlay').classList.add('open');
});

$('settings-close').addEventListener('click', () => {
  $('settings-overlay').classList.remove('open');
});

$('reload').addEventListener('click', loadFolders);

$('custom-prompt-save').addEventListener('click', async () => {
  const text = $('custom-prompt').value.trim();
  await saveConfig({ customPrompt: text });
  model.addLog('ok', text ? '✓ 自定义提示词已保存' : '✓ 自定义提示词已清空');
  renderLogs();
});

$('scan').addEventListener('click', async () => {
  const source = model.getSource();
  if (!source || !model.beginRun()) return;
  renderAll();

  try {
    const client = await ensureHostClient();
    await client.start({
      source: { id: source.id, title: source.title },
      customPrompt: $('custom-prompt').value.trim(),
    });
  } catch (err) {
    model.failRun(err.message);
    renderAll();
  }
});

$('log').textContent = '';
model.addLog('info', '等待操作…');
renderLogs();
renderControls();

(async () => {
  try {
    const { customPrompt } = await loadConfig();
    if (customPrompt) $('custom-prompt').value = customPrompt;
  } catch {
    // 首次无值
  }
})();

loadFolders().then(initHost);
