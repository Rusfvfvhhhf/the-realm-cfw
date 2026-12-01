const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 1_000;

function describeError(error) {
  return error && error.message ? error.message : String(error || 'Unknown outbox error');
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Outbox operation timed out after ' + timeoutMs + 'ms.')), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createOutboxWorker(store, options = {}) {
  const runJob = options.runJob;
  const onResult = options.onResult || (() => {});
  const timeoutMs = Math.max(25, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const pollIntervalMs = Math.max(50, Number(options.pollIntervalMs) || DEFAULT_POLL_INTERVAL_MS);
  if (typeof runJob !== 'function') throw new Error('createOutboxWorker requires a runJob function.');

  let timer = null;
  let active = null;
  let stopped = false;

  async function runOnce() {
    if (active) return active;
    active = (async () => {
      const job = store.claimOutboxJob();
      if (!job) return null;

      let result;
      try {
        result = await withTimeout(Promise.resolve(runJob(job)), timeoutMs);
      } catch (error) {
        result = { ok: false, error: describeError(error) };
      }
      result = result || { ok: false, error: 'Outbox handler returned no result.' };

      const now = Date.now();
      if (result.skipped) {
        store.finishOutboxJob(job.id, { status: 'skipped', nextAttemptAt: now, lastError: result.error || '', now });
        await onResult(job, result, 'skipped');
      } else if (result.ok) {
        store.finishOutboxJob(job.id, { status: 'sent', nextAttemptAt: now, lastError: '', now });
        await onResult(job, result, 'sent');
      } else if (job.attempts >= job.maxAttempts) {
        store.finishOutboxJob(job.id, { status: 'failed', nextAttemptAt: now, lastError: result.error || '', now });
        await onResult(job, result, 'failed');
      } else {
        const delay = Math.min(60_000, 2_000 * Math.pow(2, Math.max(0, job.attempts - 1)));
        const nextAttemptAt = now + delay;
        store.finishOutboxJob(job.id, { status: 'pending', nextAttemptAt, lastError: result.error || '', now });
        await onResult(job, result, 'retrying');
      }
      return { job, result };
    })();

    try {
      return await active;
    } finally {
      active = null;
    }
  }

  function start() {
    if (timer || stopped) return;
    const tick = () => {
      runOnce().catch((error) => console.error('[realm] outbox worker failed:', describeError(error)));
    };
    timer = setInterval(tick, pollIntervalMs);
    timer.unref?.();
    tick();
  }

  async function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    if (active) {
      try { await active; } catch { /* best effort */ }
    }
  }

  return { start, stop, runOnce };
}
