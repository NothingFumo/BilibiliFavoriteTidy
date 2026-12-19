// 整理轮次：一轮从源夹读取、分类、建夹、移动的完整编排。
// 不接触 chrome.*、fetch、setTimeout；页面、目录、分类、缓存全部由调用方注入。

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
  cache,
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
      emit({ type: 'result', item });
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
        entries: outcomes,
        foldersCreated: [...createdFolders],
        elapsedMs: Math.max(0, now() - startedAt - pausedMs),
        pausedMs,
        warnings: [...warnings],
        error,
      };
    }

    async function processSlice(slice) {
      const verdictByKey = new Map();
      const needClassification = [];

      for (const entry of slice) {
        if (entry.dead) {
          verdictByKey.set(entry.key, { category: '失效', reason: '失效视频直移' });
          continue;
        }
        let hit = null;
        if (entry.bvid) {
          try {
            hit = await cache.lookup(entry.bvid, catalog.titles());
          } catch (err) {
            warnings.push({ code: 'cache-degraded', message: String(err?.message ?? err) });
          }
        }
        if (hit?.category) {
          verdictByKey.set(entry.key, {
            category: hit.category,
            reason: `${hit.reason ?? ''}（缓存）`,
          });
        } else {
          needClassification.push(entry);
        }
      }

      if (needClassification.length > 0) {
        try {
          const verdicts = await classify(needClassification, catalog.titles(), { customPrompt });
          needClassification.forEach((entry, index) => {
            verdictByKey.set(entry.key, verdicts[index] ?? { category: null, reason: '' });
          });
        } catch (err) {
          warnings.push({ code: 'classify-failed', message: String(err?.message ?? err) });
          needClassification.forEach((entry) => {
            verdictByKey.set(entry.key, {
              category: null,
              reason: `分类失败：${err?.message ?? err}`,
            });
          });
        }
      }

      for (const entry of slice) {
        await checkpoint();
        const verdict = verdictByKey.get(entry.key) ?? { category: null, reason: '' };
        emit({
          type: 'log',
          level: 'info',
          text: `判定：${verdict.category ?? '留原地'} — ${verdict.reason ?? ''}`,
        });
        if (!verdict.category) {
          record(entry, 'skipped', { reason: verdict.reason });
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
          } else {
            warnings.push({ code: 'target-failed', message: String(err?.message ?? err) });
            record(entry, 'failed', { error: err.message });
          }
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
          continue;
        }

        if (moveResult === 'failed') {
          record(entry, 'failed', { target: target.title, error: '移动未确认' });
        } else {
          catalog.noteMoved(target.title);
          record(entry, 'moved', { target: target.title });
          emit({ type: 'log', level: 'ok', text: `✓ ${entry.title} → ${target.title}` });
        }
      }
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
              slice.forEach((entry) => seen.add(entry.key));
              await processSlice(slice);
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
