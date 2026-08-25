const $ = (id) => document.getElementById(id);
const state = { session: null, lastResult: null };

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

// 选中收藏夹的 {id, title}：跳转侧栏时需要标题来定位点击目标
function selectedFolders() {
  return [...document.querySelectorAll('#folders input:checked')].map((cb) => ({
    id: Number(cb.value),
    title: cb.closest('.folder')?.querySelector('span')?.textContent.trim() ?? '',
  }));
}

function refreshButtons() {
  $('scan').disabled = !selectedIds().length;
}

// 识别建夹上限错误（UI 建夹失败文案或接口错误均可能包含）
function isLimitError(text) {
  return /上限|最多.*收藏夹|无法创建更多|收藏夹数量已达/.test(String(text ?? ''));
}


// 暂停/继续 + 中止：面板侧闸门，不中断流水线状态
$('pause').addEventListener('click', () => {
  state.paused = !state.paused;
  $('pause').textContent = state.paused ? '继续' : '暂停';
  logLine(state.paused ? '⏸ 已暂停（点「继续」恢复）' : '▶ 继续', 'log-info');
});

// 中止：设置 stop 标志，下一个 gate 检查点抛出 __STOP__ 结束整轮
$('stop').addEventListener('click', () => {
  if (!state.running) return;
  state.stop = true;
  state.paused = false; // 若正挂起在暂停闸门，解除以尽快到达检查点
  $('stop').disabled = true; // 防重复点击；流水线结束后由 setBusy 复位
  logLine('■ 请求中止…', 'log-fail');
});

function clearLog() {
  const box = $('log');
  box.textContent = '';
}
$('log-clear').addEventListener('click', clearLog);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 轮询等待异步谓词为真；超时返回 null。供移动消失确认使用。
async function waitFor(predicate, timeoutMs, stepMs = 300) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(stepMs);
  }
}

function fmtDur(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒`;
}
function showView(name) {
  // 'select' = 源夹选择；'report' = 结果卡片。无返回按钮：一轮结束即停在报告页。
  const planLike = name === 'plan' || name === 'report';
  $('view-select').hidden = name !== 'select';
  $('view-plan').hidden = !planLike;
  $('scan').hidden = name !== 'select';
  if (name === 'select') refreshButtons();
}

// 报告页「← 返回」：回到源夹选择视图，恢复「开始整理」按钮
$('back').addEventListener('click', () => showView('select'));

// 自定义提示词：追加到 LLM 分类规则末尾，storage 持久化
$('custom-prompt-save').addEventListener('click', async () => {
  const text = $('custom-prompt').value.trim();
  await chrome.storage.local.set({ customPrompt: text });
  logLine(text ? '✓ 自定义提示词已保存' : '✓ 自定义提示词已清空', 'log-ok');
});
(async () => {
  try {
    const { customPrompt } = await chrome.storage.local.get('customPrompt');
    if (customPrompt) $('custom-prompt').value = customPrompt;
  } catch { /* 首次无值 */ }
})();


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
  // 「Frame with ID 0 was removed」是页面正在导航/刷新时的瞬态错误，
  // 等 1.5s 重试一次即可；仍失败才报错
  let lastInjectErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(1500);
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/favpage.js'] });
      lastInjectErr = null;
      break;
    } catch (err) {
      lastInjectErr = err;
      if (!/Frame with ID .* was removed|The tab was closed|cannot be scripted/.test(err.message)) break;
    }
  }
  if (lastInjectErr) {
    return { error: `无法向收藏页注入脚本：${lastInjectErr.message}。若反复出现请刷新收藏页后重试` };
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

  // ── 阶段0.5：跳转到第一个选中收藏夹的页面 ──
  // 多选时逐夹整理；模拟点击侧栏项切换（SPA 内切换，不整页刷新，
  // 避免 Frame removed 瞬态错误与 content script 重注入等待）
  const first = selectedFolders().find((f) => f.id === ids[0]);
  if (!first) return;
  if (!found.tab.url || !found.tab.url.includes(`fid=${first.id}`)) {
    setStatus(`跳转到收藏夹「${first.title}」…`);
    logLine(`→ 跳转收藏夹「${first.title}」`, 'log-info');
    const nav = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_GOTO_FOLDER', title: first.title });
    if (!nav.ok) {
      logLine(`✗ 侧栏跳转失败：${nav.error}，回退整页跳转`, 'log-fail');
      const targetUrl = `https://space.bilibili.com/${state.session.mid}/favlist?fid=${first.id}&ftype=create`;
      await chrome.tabs.update(tab.id, { url: targetUrl });
      await sleep(2500);
      for (let w = 1; w <= 10; w++) {
        try {
          const pong = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_PING' });
          if (pong?.ok) break;
        } catch { /* 尚未注入完成 */ }
        await sleep(1200);
      }
    }
  }

  state.paused = false;
  state.stop = false;
  state.running = true;
  state.pausedMs = 0; // 暂停累计时长，gate 里累加；必须初始化否则计时 NaN
  state.customPrompt = $('custom-prompt').value.trim(); // 输入框实时值即本轮提示词
  const runStart = Date.now();
  let doneCount = 0; // 已处理条目（含失败/留原地），驱动进度行
  $('pause').hidden = false;
  $('pause').textContent = '暂停';
  $('stop').hidden = false;
  setBusy(true);
  clearLog();
  const results = [];

  function updateProgress() {
    const elapsed = Date.now() - runStart - state.pausedMs;
    $('progress').textContent = `已处理${doneCount}条耗时${fmtDur(elapsed)}`;
  }

  // 暂停闸门：挂起期间累计 pausedMs，计时自动扣除暂停时长
  async function gate() {
    if (!state.paused) { if (state.stop) throw new Error('__STOP__'); return; }
    state.pausedMs = state.pausedMs || 0;
    const p0 = Date.now();
    while (state.paused) await sleep(300);
    state.pausedMs += Date.now() - p0;
    if (state.stop) throw new Error('__STOP__');
  }
  try {
    // 收藏夹清单走一次接口（建新夹需要 title->id 映射）
    const init = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids, skipEntries: true }).catch(() => null);
    const existing = init?.ok ? init.existing : [];
    const folderByTitle = init?.ok ? init.folderByTitle : {};
    const folderCounts = init?.ok ? init.folderCounts : {}; // 夹名 -> 条目数，用于 1000 上限判断
    const FOLDER_LIMIT = 1000;

    // ── 一页一页处理：分类→移动本页全部条目，再翻下一页 ──
    let pageNo = 0;
    let okCount = 0, skipCount = 0;
    let created = {}; // category -> id

    // ── 条目身份稳定化 ──
    // SPA 重渲染的过渡期里，卡片会短暂丢失 /video/BV 链接，导致同一张卡
    // 在相邻两次快照中 bvid 一有一无。若直接用 bvid||标题 当键，键会在两次
    // 快照间翻转 → 已处理判断失效（重复分类/移动）、移动定位失败（假报
    // 「条目已不在」）。因此：见到过 bvid 就记入 标题->bvid 映射并永久复用，
    // 缺 bvid 的快照归一到已知 bvid；从未见过的才退回标题键。
    const knownBv = new Map(); // title -> bvid，跨页累积
    const keyOf = (it) => {
      if (it.bvid) { knownBv.set(it.title, it.bvid); return it.bvid; }
      return knownBv.get(it.title) ?? `t:${it.title}`;
    };

    for (;;) {
      pageNo += 1;
      // 每页开始刷新收藏夹清单：本轮新建的夹也要进 LLM 的「可用类别」，
      // 否则后续条目会重复提出已存在的类别名
      const ref = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids, skipEntries: true }).catch(() => null);
      if (ref?.ok) {
        existing.length = 0;
        existing.push(...ref.existing);
        Object.assign(folderByTitle, ref.folderByTitle);
      }
      const list = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' });

      logLine(`[第 ${pageNo} 页] 共 ${list.items.length} 条`, 'log-info');

      // 批量模式：本页全部未缓存的活条目合并分类（条数以实际页面为准，
      // 不假设固定值——B站每页数量随设置与内容变化）。
      // 判定写入 verdictByKey，下方逐条循环只做移动。
      const batchSize = Math.max(1, Number(init.cfg?.batchSize) || 1);
      const verdictByKey = new Map();
      const processed = new Set();
      if (batchSize > 1) {
        await gate();
        // 缓存命中与失效条目不需要 LLM，先分流
        const needLlm = [];
        for (const it of list.items) {
          processed.add(keyOf(it));
          const cv = await chrome.runtime.sendMessage({ type: 'cachedVerdict', bvid: it.bvid, existingFolders: existing });
          if (cv.ok && cv.hit) {
            verdictByKey.set(keyOf(it), { category: cv.hit.category, reason: `${cv.hit.reason}（缓存）` });
            logLine(`[第${pageNo}页] 判定：${cv.hit.category ?? '留原地'}（缓存）`, 'log-info');
          } else if (it.dead) {
            verdictByKey.set(keyOf(it), { category: '失效', reason: '失效视频直移' });
            logLine(`[第${pageNo}页] 失效视频 → 「失效」`, 'log-info');
          } else {
            needLlm.push(it);
          }
        }
        for (let i = 0; i < needLlm.length; i += batchSize) {
          await gate();
          const slice = needLlm.slice(i, i + batchSize);
          setStatus(`第${pageNo}页 批量分类：${slice.length} 条（${Math.floor(i / batchSize) + 1}/${Math.ceil(needLlm.length / batchSize)} 批）`);
          logLine(`[第${pageNo}页] 批量分类 ${slice.length} 条`, 'log-info');
          // enrich 并行补全元数据（读限速 400ms 由 SW 侧 pace 排队）。
          // 失败的条目整批重试一轮：分区/简介/标签必须拿全才送 LLM，
          // 避免残缺数据悄悄降低分类质量。
          const fallbackEntry = (it) => ({
            title: it.title, intro: '', upper: { name: it.up ?? '' }, duration: null, bvid: it.bvid, id: -1, folderId: -1,
          });
          let enrichedSlice = await Promise.all(slice.map((it) =>
            chrome.runtime.sendMessage({
              type: 'enrichEntry',
              entry: { title: it.title, bvid: it.bvid, intro: '', upper: { name: it.up ?? '' }, duration: null },
              cookies: init.cookies,
            }).then((en) => en.ok ? en.entry : fallbackEntry(it)).catch(() => fallbackEntry(it))
          ));
          const incomplete = enrichedSlice.filter((e) =>
            !e.tname || !e.intro || !Array.isArray(e.tags) || e.tags.length === 0);
          if (incomplete.length) {
            logLine(`⏳ ${incomplete.length} 条元数据不全，等待 2 秒后重试`, 'log-info');
            await sleep(2000);
            await Promise.all(incomplete.map((e) =>
              chrome.runtime.sendMessage({
                type: 'enrichEntry',
                entry: { title: e.title, bvid: e.bvid, intro: '', upper: { name: e.upper?.name ?? '' }, duration: null },
                cookies: init.cookies,
              }).then((en) => { if (en.ok) Object.assign(e, en.entry); })
                .catch(() => {})
            ));
          }
          const cResp = await chrome.runtime.sendMessage({
            type: 'classifyOneBatch',
            entries: enrichedSlice,
            existingFolders: existing,
            customPrompt: state.customPrompt,
          });
          if (cResp.ok) {
            slice.forEach((it, j) => verdictByKey.set(keyOf(it), cResp.verdicts[j]));
          } else {
            // 拆分降级已在 classifier 内部做过；到这里说明单条也失败
            slice.forEach((it) => verdictByKey.set(keyOf(it), { category: null, reason: `分类失败：${cResp.error}` }));
          }
        }
      }

      // 逐条循环：批量模式下只做移动；单条模式走完整 enrich→LLM→移动
      for (;;) {
        const cur = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' });
        if (!cur.ok) throw new Error(cur.error);
        const entry = cur.items.find((it) => !processed.has(keyOf(it)));
        if (!entry) break; // 本页全部处理完
        await gate();

        processed.add(keyOf(entry));

        let v;
        if (batchSize > 1) {
          v = verdictByKey.get(keyOf(entry)) ?? { category: null, reason: '批量判定缺失' };
          logLine(`判定：${v.category ?? '留原地'} — ${v.reason ?? ''}`, 'log-info');
          if (!v.category) { skipCount++; doneCount++; updateProgress(); continue; }
        } else {
        // 快路径：缓存命中直接出判定（省 enrich + LLM 共约 3.5s）
        const cv = await chrome.runtime.sendMessage({ type: 'cachedVerdict', bvid: entry.bvid, existingFolders: existing });
        if (cv.ok && cv.hit) {
          v = { category: cv.hit.category, reason: `${cv.hit.reason}（缓存）` };
          logLine(`[第${pageNo}页] 判定：${v.category ?? '留原地'}（缓存）`, 'log-info');
        } else if (entry.dead) {
          // 失效视频：元数据全被 B 站抹掉，分类无意义——直接移入固定「失效」夹
          v = { category: '失效', reason: '失效视频直移' };
          logLine(`[第${pageNo}页] 失效视频 → 「失效」`, 'log-info');
        } else {
          // 正常条目：enrich 元数据后走 LLM 分类；gate 放在每步之间，
          // 暂停即时生效而不是跑完当前条目
          await gate();
          setStatus(`第${pageNo}页 获取详情：${entry.title}`);
          const en = await chrome.runtime.sendMessage({
            type: 'enrichEntry',
            entry: { title: entry.title, bvid: entry.bvid, intro: '', upper: { name: entry.up ?? '' }, duration: null },
            cookies: init.cookies,
          });
          const enriched = en.ok ? en.entry : null;

          await gate();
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
            customPrompt: state.customPrompt,
          });
          if (!cResp.ok) {
            logLine(`✗ 分类失败：${cResp.error}（跳过）`, 'log-fail');
            skipCount++; doneCount++; updateProgress();
            continue;
          }
          v = cResp.verdicts[0];
        }
        }
        logLine(`判定：${v.category ?? '留原地'} — ${v.reason ?? ''}`, 'log-info');
        if (!v.category) { skipCount++; doneCount++; updateProgress(); continue; } // 无类别留原地

        // 目标夹不存在则建：纯页面 UI 路线（接口建夹易触发风控，已弃用）
        if (!folderByTitle[v.category] && !created[v.category]) {
          setStatus(`第${pageNo}页 新建收藏夹「${v.category}」`);
          let cr = null;

          // 页面 UI 建夹；撞自建夹个数上限时改用「类别名·N」序号后缀重试
          state.folderSeq = state.folderSeq || {};
          let seq = 0;
          for (;;) {
            const attemptTitle = seq === 0 ? v.category : `${v.category}·${seq}`;
            try {
              cr = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_CREATE_FOLDER', title: attemptTitle });
            } catch (err) {
              cr = { ok: false, error: String(err.message ?? err) };
            }
            if (cr.ok) {
              logLine(`[建夹·UI] 「${attemptTitle}」成功，等待页面回到源夹…`, 'log-ok');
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
              if (ref?.ok && ref.folderByTitle[attemptTitle]) {
                Object.assign(folderByTitle, ref.folderByTitle);
                Object.assign(folderCounts, ref.folderCounts ?? {});
                created[attemptTitle] = folderByTitle[attemptTitle];
                if (seq > 0) v.category = attemptTitle; // 序号夹：后续移动指向新名
                logLine(`[页面] 源夹已恢复`, 'log-info');
                break;
              }
              // 映射刷新失败：可能夹没建成。上限错误时递增序号重试，否则放弃
              logLine(`[建夹·UI] 「${attemptTitle}」映射未确认`, 'log-info');
            } else if (isLimitError(cr.error)) {
              seq += 1;
              logLine(`⏳ 自建收藏夹达上限，改用序号「${v.category}·${seq}」重试…`, 'log-fail');
              continue;
            } else {
              logLine(`✗ [建夹·UI] 失败：${cr.error}`, 'log-fail');
              break;
            }
          }
          if (cr?.ok && folderByTitle[v.category]) {
            created[v.category] = folderByTitle[v.category];
          } else if (!cr?.ok) {
            continue; // 建夹彻底失败：跳过该条目
          }
        }

        // ── 目标夹容量检查：夹内条目达 1000 上限则切换到序号夹 ──
        // B站单个收藏夹最多 1000 条；满夹移动会失败。
        // 查找「类别名·N」序号夹：未满的优先复用，全满则新建下一个序号。
        if (folderCounts[v.category] != null && folderCounts[v.category] >= FOLDER_LIMIT) {
          state.folderSeq = state.folderSeq || {};
          let seq = (state.folderSeq[v.category] ?? 0) + 1;
          let switched = false;
          for (;;) {
            const seqTitle = `${v.category}·${seq}`;
            // 已有序号夹且未满 → 直接复用
            if (folderByTitle[seqTitle] && (folderCounts[seqTitle] ?? 0) < FOLDER_LIMIT) {
              v.category = seqTitle;
              switched = true;
              logLine(`↪ 「${v.category.replace(/·\d+$/, '')}」已满，改用未满序号夹「${seqTitle}」`, 'log-info');
              break;
            }
            // 无此序号夹 → 页面 UI 创建（纯 UI，不走接口——接口建夹易触发风控）
            logLine(`[建夹·UI] 尝试创建序号夹「${seqTitle}」…`, 'log-info');
            try {
              const uiCr = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_CREATE_FOLDER', title: seqTitle });
              if (uiCr.ok) {
                await sleep(2500);
                for (let w = 1; w <= 10; w++) {
                  try {
                    const pong = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_PING' });
                    if (pong?.ok) break;
                  } catch { /* 尚未注入完成 */ }
                  await sleep(1200);
                }
                const ref = await chrome.runtime.sendMessage({ type: 'fetchEntries', sourceFolderIds: ids, skipEntries: true }).catch(() => null);
                if (ref?.ok && ref.folderByTitle[seqTitle]) {
                  created[seqTitle] = ref.folderByTitle[seqTitle];
                  folderByTitle[seqTitle] = ref.folderByTitle[seqTitle];
                  folderCounts[seqTitle] = 0;
                  v.category = seqTitle;
                  switched = true;
                  logLine(`✓ [建夹·UI] 序号夹「${seqTitle}」创建成功`, 'log-ok');
                } else {
                  logLine(`✗ [建夹·UI] 已创建但刷新映射失败「${seqTitle}」`, 'log-fail');
                }
              } else {
                logLine(`✗ [建夹·UI] 失败：${uiCr.error}`, 'log-fail');
              }
            } catch (err) {
              logLine(`✗ [建夹·UI] 异常：${err.message ?? err}`, 'log-fail');
            }
            break; // 无论成败都不再重试其他路线（纯 UI 策略）
          }
          if (!switched) { skipCount++; doneCount++; updateProgress(); continue; }
        }

        setStatus(`第${pageNo}页 移动：${entry.title} → ${v.category}`);
        // 移动 + 确认：uiMoveCard 点完确定只等 400ms，SPA 重渲染可能更久，
        // 期间旧卡仍在/新列表未就绪。以「该 key 从当前页消失」为移动成功的
        // 唯一标准，轮询最多 8s；期间瞬时失败退避重试。
        let mResp = null;
        for (let attempt = 0; attempt <= 2; attempt++) {
          if (attempt > 0) {
            logLine(`⏳ 移动失败：${mResp?.error ?? '未知'}，${attempt === 1 ? '2' : '5'} 秒后重试（${attempt}/2）`, 'log-info');
            await sleep(attempt === 1 ? 2000 : 5000);
            await gate(); // 重试等待期间也可即时暂停
          }
          const fresh = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' });
          if (!fresh.ok) { mResp = { ok: false, error: fresh.error }; continue; }
          const idx = fresh.items.findIndex((it) => keyOf(it) === keyOf(entry));
          if (idx < 0) {
            // 卡片已不在当前页 —— 视为移动成功（SPA 已把它移出源夹）
            mResp = { ok: true };
            break;
          }
          mResp = await chrome.tabs.sendMessage(tab.id, {
            type: 'FAV_MOVE_BY_INDEX', index: idx, targetFolder: v.category,
          });
          if (mResp.ok) {
            // 点击已发出：确认消失（最多再等 8s），消失才算真成功
            const gone = await waitFor(
              async () => {
                const cur = await chrome.tabs.sendMessage(tab.id, { type: 'FAV_LIST_CURRENT' }).catch(() => null);
                return cur?.ok && !cur.items.some((it) => keyOf(it) === keyOf(entry));
              },
              8000, 500);
            if (gone) break;
            mResp = { ok: false, error: '移动后条目仍停留在源夹页面' };
          }
        }
        if (!mResp.ok) {
          logLine(`✗ ${entry.title} 移动失败：${mResp.error}`, 'log-fail');
          results.push({ entry: { title: entry.title, bvid: entry.bvid }, toFolderTitle: v.category, ok: false, error: mResp.error });
        } else {
          logLine(`✓ ${entry.title} → ${v.category}`, 'log-ok');
          results.push({ entry: { title: entry.title }, toFolderTitle: v.category, ok: true });
          okCount++;
          adjustCounts(ids[0] ?? 0, -1, v.category, +1);
          if (folderCounts[v.category] != null) folderCounts[v.category]++;
        }
        doneCount++;
        updateProgress();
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

    // 正常完成：落报告页
    finishRun(results, okCount, skipCount, fmtDur(Date.now() - runStart - state.pausedMs));
  } catch (err) {
    if (err.message === '__STOP__') {
      const elapsed = fmtDur(Date.now() - runStart - state.pausedMs);
      setStatus(`已中止：处理 ${doneCount} 条，耗时 ${elapsed}`);
      logLine(`■ 已中止：处理 ${doneCount} 条 / 耗时 ${elapsed}`, 'log-fail');
      // 中止也展示已处理部分，避免已移动条目无据可查
      if (results.length) { state.lastResult = { results }; renderResults(results); showView('report'); }
    } else {
      setStatus(`失败: ${err.message}`);
      logLine(`✗ ${err.message}`, 'log-fail');
    }
  } finally {
    setBusy(false);
    state.running = false;
    state.paused = false;
    $('pause').hidden = true;
    $('stop').hidden = true;
    $('progress').textContent = '';
  }
});

// 一轮结束（正常完成）：写结果、切报告页、汇总状态（含耗时与均速）
function finishRun(results, okCount, skipCount, elapsed) {
  state.lastResult = { results };
  renderResults(results);
  showView('report');
  const total = results.length + skipCount;
  const rate = elapsed && total ? `，均速 ${fmtDur(Math.round(msOf(elapsed) / Math.max(total, 1)))}/条` : '';
  setStatus(`完成：移动 ${okCount} / 失败 ${results.length - okCount} / 留原地 ${skipCount} · 共 ${total} 条 · 耗时 ${elapsed}${rate}`);
}

// 「x分y秒」/「y秒」 → 毫秒（仅供均速换算）
function msOf(text) {
  const m = text.match(/(?:(\d+)分)?(\d+)秒/);
  return m ? (+m[1] || 0) * 60_000 + (+m[2]) * 1000 : 0;
}

function renderResults(results) {
  const view = $('view-plan');
  // 只重绘卡片流容器，保留返回按钮栏
  let list = document.getElementById('result-list');
  if (!list) {
    list = document.createElement('div');
    list.id = 'result-list';
    view.append(list);
  }
  list.textContent = '';
  if (!results.length) {
    const empty = document.createElement('div');
    empty.className = 'card';
    empty.textContent = '本轮没有可移动的条目（全部留原地或失败）';
    list.append(empty);
    return;
  }
  for (const r of results) {
    const card = document.createElement('div');
    card.className = 'card' + (!r.ok ? ' low' : '');
    const row = document.createElement('div');
    row.className = 'title-row';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'entry-title';
    titleSpan.textContent = r.entry.title;
    if (r.entry.bvid) {
      const link = document.createElement('a');
      link.href = `https://www.bilibili.com/video/${r.entry.bvid}`;
      link.target = '_blank';
      link.append(titleSpan);
      row.append(link);
    } else {
      // 失效视频无 bvid：不可链接
      row.append(titleSpan);
    }
    const st = document.createElement('span');
    st.className = 'conf';
    st.textContent = r.ok ? `→ ${r.toFolderTitle}` : `✗ ${r.error?.slice(0, 40)}`;
    row.append(st);
    card.append(row);
    list.append(card);
  }
}

function setBusy(b) {
  // 运行中锁住「开始整理」，防止与重跑操作并发驱动收藏页
  $('scan').disabled = b || !selectedIds().length;
  if (!b) $('stop').disabled = false; // 复位中止按钮，供下一轮使用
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
