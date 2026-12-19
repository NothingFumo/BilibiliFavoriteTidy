// 整理轮次：一轮从源夹读取、分类、建夹、移动的完整编排。
// 不接触 chrome.*、fetch、setTimeout；页面、目录、分类全部由调用方注入。

class RunAborted extends Error {
  constructor() {
    super('__ABORTED__');
    this.name = 'RunAborted';
  }
}

export function createTidyRunner({
  page,
  catalog,
  classify,
  onEvent = () => {},
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let running = false;

  function start({ source, batchSize = 1, customPrompt = '' }) {
    if (running) {
      return {
        done: Promise.reject(new Error('已有一轮整理在进行中')),
        pause() {},
        resume() {},
        abort() {},
      };
    }

    running = true;
    const control = { paused: false, aborted: false };
    const startedAt = now();
    let pausedMs = 0;

    function emit(event) {
      try {
        onEvent(event);
      } catch {
        // 渲染失败不能中断移动
      }
    }

    async function checkpoint() {
      if (control.aborted) throw new RunAborted();
      if (!control.paused) return;
      const pausedAt = now();
      while (control.paused && !control.aborted) await sleep(200);
      pausedMs += now() - pausedAt;
      if (control.aborted) throw new RunAborted();
    }

    const counts = { seen: 0, moved: 0, skipped: 0, failed: 0 };
    const outcomes = [];
    const createdFolders = [];
    const warnings = [];
    const seen = new Set();
    let folderLimitWarned = false;

    function record(entry, outcome, extra = {}) {
      if (outcome === 'moved') counts.moved += 1;
      else if (outcome === 'skipped') counts.skipped += 1;
      else counts.failed += 1;
      counts.seen = outcomes.length + 1;

      const item = {
        key: entry.key,
        title: entry.title,
        bvid: entry.bvid ?? '',
        dead: Boolean(entry.dead),
        outcome,
        target: extra.target,
        reason: extra.reason,
        error: extra.error,
      };
      outcomes.push(item);
      emit({
        type: 'progress',
        done: counts.moved + counts.skipped + counts.failed,
        elapsedMs: Math.max(0, now() - startedAt - pausedMs),
      });
    }

    function report(status, error) {
      return {
        status,
        source,
        counts: { ...counts, seen: outcomes.length },
        folderCounts: catalog.snapshot(),
        entries: outcomes,
        foldersCreated: [...createdFolders],
        elapsedMs: Math.max(0, now() - startedAt - pausedMs),
        pausedMs,
        warnings: [...warnings],
        error,
      };
    }

    async function processSlice(slice) {
      let verdicts = [];
      try {
        const outcome = await classify(slice, catalog.titles(), { customPrompt });
        verdicts = outcome?.verdicts ?? [];
        const classifyWarnings = Array.isArray(outcome?.warnings) ? outcome.warnings : [];
        if (classifyWarnings.length > 0) {
          warnings.push(...classifyWarnings);
          emit({
            type: 'log',
            level: 'fail',
            text: `⚠ ${classifyWarnings.length} 条详情获取失败，已使用页面信息分类`,
          });
        }
      } catch (err) {
        if (control.aborted) {
          verdicts = slice.map(() => ({ category: null, reason: '已中止' }));
        } else {
          warnings.push({ code: 'classify-failed', message: String(err?.message ?? err) });
          verdicts = slice.map(() => ({
            category: null,
            reason: `分类失败：${err?.message ?? err}`,
          }));
        }
      }

      const results = [];
      for (let index = 0; index < slice.length; index += 1) {
        const entry = slice[index];
        await checkpoint();
        const verdict = verdicts[index] ?? { category: null, reason: '' };
        emit({
          type: 'log',
          level: 'info',
          text: `判定：${verdict.category ?? '留原地'} — ${verdict.reason ?? ''}`,
        });
        if (!verdict.category) {
          record(entry, 'skipped', { reason: verdict.reason });
          results.push({ entry, outcome: 'skipped' });
          continue;
        }

        let target;
        try {
          target = await catalog.resolve(verdict.category);
        } catch (err) {
          const soft =
            err?.kind === 'ambiguous' ||
            err?.kind === 'exhausted' ||
            err?.kind === 'empty' ||
            err?.kind === 'limit';
          if (soft) {
            if (err.kind === 'limit' && !folderLimitWarned) {
              folderLimitWarned = true;
              warnings.push({ code: 'folder-limit', message: err.message });
              emit({ type: 'log', level: 'fail', text: `⚠ ${err.message}` });
            }
            record(entry, 'skipped', { reason: err.message });
            results.push({ entry, outcome: 'skipped' });
          } else {
            warnings.push({ code: 'target-failed', message: String(err?.message ?? err) });
            record(entry, 'failed', { error: err.message });
            results.push({ entry, outcome: 'failed' });
          }
          continue;
        }

        if (target.title === source?.title) {
          emit({ type: 'log', level: 'info', text: `留原地：目标夹即源夹「${target.title}」` });
          record(entry, 'skipped', { reason: '目标夹即源夹' });
          results.push({ entry, outcome: 'skipped' });
          continue;
        }

        if (target.created && !createdFolders.includes(target.title)) {
          createdFolders.push(target.title);
          emit({ type: 'log', level: 'ok', text: `新建收藏夹「${target.title}」` });
        }

        let moveResult;
        try {
          moveResult = await page.move(entry.key, target.title);
        } catch (err) {
          record(entry, 'failed', {
            target: target.title,
            error: String(err?.message ?? err),
          });
          results.push({ entry, outcome: 'failed' });
          continue;
        }

        if (moveResult === 'failed') {
          record(entry, 'failed', { target: target.title, error: '移动未确认' });
          results.push({ entry, outcome: 'failed' });
        } else if (moveResult === 'already-absent') {
          catalog.recordOutcome({
            outcome: 'already-absent',
            sourceTitle: source?.title,
            targetTitle: target.title,
          });
          record(entry, 'skipped', { target: target.title, reason: '条目已不在源夹' });
          results.push({ entry, outcome: 'skipped' });
        } else {
          catalog.recordOutcome({
            outcome: 'moved',
            sourceTitle: source?.title,
            targetTitle: target.title,
          });
          record(entry, 'moved', { target: target.title });
          results.push({ entry, outcome: 'moved' });
          emit({ type: 'log', level: 'ok', text: `✓ ${entry.title} → ${target.title}` });
        }
      }
      return results;
    }

    async function run() {
      let processing = false;
      try {
        await checkpoint();
        await catalog.refresh();
        await page.open(source);
        processing = true;

        const size = Math.max(1, Number(batchSize) || 1);
        let pageNo = 0;

        for (;;) {
          pageNo += 1;
          let state = await page.snapshot();
          emit({
            type: 'log',
            level: 'info',
            text: `[第 ${pageNo} 页] 共 ${state.entries.length} 条`,
          });

          for (;;) {
            await checkpoint();
            const current = await page.snapshot();
            const pending = current.entries.filter((entry) => !seen.has(entry.key));
            if (pending.length === 0) break;

            for (let index = 0; index < pending.length; index += size) {
              await checkpoint();
              const slice = pending.slice(index, index + size);
              slice.forEach((entry) => {
                if (!entry.dead) seen.add(entry.key);
              });
              const results = await processSlice(slice);
              results.forEach(({ entry, outcome }) => {
                if (entry.dead && outcome !== 'moved') seen.add(entry.key);
              });
            }
          }

          state = await page.snapshot();
          if (!state.hasMore) break;
          if (!(await page.nextPage())) break;
        }

        return report('completed');
      } catch (err) {
        if (err instanceof RunAborted) return report('aborted');
        if (!processing) throw err;
        warnings.push({ code: 'interrupted', message: String(err?.message ?? err) });
        return report('interrupted', String(err?.message ?? err));
      }
    }

    const done = run().finally(() => {
      running = false;
    });

    return {
      done,
      pause() {
        control.paused = true;
      },
      resume() {
        control.paused = false;
      },
      abort() {
        control.aborted = true;
        control.paused = false;
      },
    };
  }

  return { start };
}
