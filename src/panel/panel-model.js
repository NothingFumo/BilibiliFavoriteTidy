// 整理面板模型：持有收藏夹计数、源夹选择、轮次状态与报告。
// 不接触 DOM 与 chrome.*；面板视图只读取 state 做单向渲染。

export function formatDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds >= 60
    ? `${Math.floor(seconds / 60)}分${seconds % 60}秒`
    : `${seconds}秒`;
}

export function createPanelModel() {
  let folders = [];
  let selectedId = null;
  let view = 'select';
  let run = { active: false, paused: false, stopRequested: false };
  let statusText = '';
  const logs = [];
  let progress = null;
  let report = null;
  let foldersError = null;

  function findSelected() {
    return folders.find((folder) => folder.id != null && folder.id === selectedId) ?? null;
  }

  function pushLog(level, text) {
    logs.push({ level: level ?? 'info', text: String(text ?? '') });
  }

  function loadFolders(list) {
    folders = (Array.isArray(list) ? list : []).map((folder) => ({
      id: folder?.id != null ? Number(folder.id) : null,
      title: String(folder?.title ?? ''),
      count: Number(folder?.media_count ?? folder?.count ?? 0) || 0,
      created: Boolean(folder?.created),
    }));
    foldersError = null;
    if (selectedId != null && !folders.some((folder) => folder.id === selectedId)) {
      selectedId = null;
    }
  }

  function setFoldersError(message) {
    foldersError = message ? String(message) : null;
  }

  function selectSource(id) {
    const target = Number(id);
    const folder = folders.find((item) => item.id != null && item.id === target);
    if (!folder) return false;
    selectedId = target;
    return true;
  }

  function getSource() {
    const folder = findSelected();
    return folder ? { id: folder.id, title: folder.title, count: folder.count } : null;
  }

  function canStart() {
    return Boolean(findSelected()) && !run.active;
  }

  function beginRun() {
    const source = findSelected();
    if (!source || run.active) return false;
    run = { active: true, paused: false, stopRequested: false };
    view = 'select';
    report = null;
    progress = null;
    logs.length = 0;
    statusText = `开始整理「${source.title}」…`;
    return true;
  }

  function togglePause() {
    if (!run.active) return null;
    run.paused = !run.paused;
    pushLog('info', run.paused ? '⏸ 已暂停（点「继续」恢复）' : '▶ 继续');
    return run.paused;
  }

  function requestStop() {
    if (!run.active || run.stopRequested) return false;
    run.stopRequested = true;
    pushLog('fail', '■ 请求中止…');
    return true;
  }

  function applyEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'log') {
      pushLog(event.level, event.text);
      return;
    }
    if (event.type === 'progress') {
      progress = {
        done: Number(event.done) || 0,
        elapsedMs: Number(event.elapsedMs) || 0,
      };
    }
  }

  function clearLog() {
    logs.length = 0;
  }

  function applyMoves(next) {
    const moves = next.folderMoves ?? next;
    const movedOut = Number(moves?.movedOut ?? next.counts?.moved ?? 0) || 0;
    if (movedOut > 0) {
      const sourceId = moves?.sourceId ?? next.source?.id;
      const sourceTitle = moves?.sourceTitle ?? next.source?.title;
      const source =
        folders.find((folder) => folder.id != null && sourceId != null && folder.id === Number(sourceId)) ??
        folders.find((folder) => folder.title === sourceTitle);
      if (source) source.count = Math.max(0, source.count - movedOut);
    }

    const targets = moves?.targets && typeof moves.targets === 'object' ? moves.targets : {};
    for (const [title, count] of Object.entries(targets)) {
      const add = Number(count) || 0;
      if (!add) continue;
      const existing = folders.find((folder) => folder.title === title);
      if (existing) existing.count += add;
      else folders.push({ id: null, title, count: add, created: true });
    }

    for (const title of next.foldersCreated ?? []) {
      if (!folders.some((folder) => folder.title === title)) {
        folders.push({ id: null, title, count: 0, created: true });
      }
    }
  }

  function describeReport(next) {
    const total = Array.isArray(next.entries) ? next.entries.length : 0;
    const elapsed = formatDuration(next.elapsedMs);
    if (next.status === 'aborted') {
      return `已中止：处理 ${total} 条，耗时 ${elapsed}`;
    }
    if (next.status === 'interrupted') {
      return `已中断：处理 ${total} 条，耗时 ${elapsed}${next.error ? `（${next.error}）` : ''}`;
    }
    const counts = next.counts ?? {};
    return `完成：移动 ${counts.moved ?? 0} / 失败 ${counts.failed ?? 0} / 留原地 ${counts.skipped ?? 0} · 共 ${total} 条 · 耗时 ${elapsed}`;
  }

  function applyReport(next) {
    if (!next || typeof next !== 'object') return;
    report = next;
    run = { active: false, paused: false, stopRequested: false };
    progress = null;
    view = 'report';
    applyMoves(next);
    statusText = describeReport(next);
  }

  function syncRun(snapshot) {
    if (snapshot?.running) {
      run = { active: true, paused: Boolean(snapshot.paused), stopRequested: false };
      view = 'select';
    } else if (run.active) {
      run = { active: false, paused: false, stopRequested: false };
    }
  }

  function goSelect() {
    view = 'select';
  }

  function failRun(message) {
    run = { active: false, paused: false, stopRequested: false };
    progress = null;
    statusText = `失败：${message}`;
    pushLog('fail', `✗ ${message}`);
  }

  function getState() {
    return { folders, selectedId, view, run, statusText, logs, progress, report, foldersError };
  }

  return {
    loadFolders,
    setFoldersError,
    selectSource,
    getSource,
    canStart,
    beginRun,
    togglePause,
    requestStop,
    applyEvent,
    addLog: pushLog,
    clearLog,
    applyReport,
    syncRun,
    goSelect,
    failRun,
    getState,
  };
}
