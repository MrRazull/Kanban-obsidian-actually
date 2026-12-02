import assert from 'node:assert/strict';
import test from 'node:test';

import {
  flushWorkspaceNoteAutosave,
  scheduleWorkspaceNoteAutosave,
} from './.build/workspaceNoteAutosave.js';

class ManualTimers {
  now = 0;
  nextId = 0;
  pending = new Map();

  setTimeout(callback, delay = 0, ...args) {
    const id = ++this.nextId;
    this.pending.set(id, {
      at: this.now + Math.max(0, Number(delay) || 0),
      callback: () => callback(...args),
    });
    return id;
  }

  clearTimeout(id) {
    this.pending.delete(id);
  }

  async tick(milliseconds) {
    const target = this.now + milliseconds;
    for (;;) {
      const next = [...this.pending.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
      if (!next) break;

      const [id, timer] = next;
      this.pending.delete(id);
      this.now = timer.at;
      timer.callback();
      await settleMicrotasks();
    }
    this.now = target;
    await settleMicrotasks();
  }
}

async function settleMicrotasks() {
  for (let index = 0; index < 8; index++) await Promise.resolve();
}

async function withManualTimers(run) {
  const timers = new ManualTimers();
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = timers.setTimeout.bind(timers);
  globalThis.clearTimeout = timers.clearTimeout.bind(timers);
  try {
    await run(timers);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

test('default debounce coalesces changes and writes only after the latest timer', async () => {
  await withManualTimers(async timers => {
    const writes = [];
    let latestDraft = 'first edit';
    const write = async () => { writes.push(latestDraft); };

    scheduleWorkspaceNoteAutosave('draft-a', write);
    await timers.tick(300);
    latestDraft = 'latest edit';
    scheduleWorkspaceNoteAutosave('draft-a', write);

    await timers.tick(499);
    assert.deepEqual(writes, [], 'the replaced timer must not write early');
    await timers.tick(1);
    assert.deepEqual(writes, ['latest edit'], 'the writer reads the latest draft when it runs');
  });
});

test('flush cancels the debounce wait and awaits the pending write', async () => {
  await withManualTimers(async timers => {
    const writes = [];
    const completion = deferred();
    scheduleWorkspaceNoteAutosave('draft-a', async () => {
      writes.push('saved');
      await completion.promise;
    }, 500);

    await timers.tick(200);
    let flushed = false;
    const flush = flushWorkspaceNoteAutosave('draft-a').then(() => { flushed = true; });
    await settleMicrotasks();
    assert.deepEqual(writes, ['saved'], 'flush starts a pending write immediately');
    assert.equal(flushed, false, 'flush waits for the writer to finish');

    completion.resolve();
    await flush;
    await timers.tick(1000);
    assert.deepEqual(writes, ['saved'], 'the canceled timer does not write a second time');
  });
});

test('same-draft writes serialize and coalesce trailing edits to the newest draft', async () => {
  await withManualTimers(async timers => {
    const writes = [];
    const firstWrite = deferred();
    let latestDraft = 'first';
    let activeWrites = 0;
    let maxActiveWrites = 0;
    const write = async () => {
      const text = latestDraft;
      writes.push(text);
      activeWrites++;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      if (text === 'first') await firstWrite.promise;
      activeWrites--;
    };

    scheduleWorkspaceNoteAutosave('draft-a', write, 100);
    await timers.tick(100);
    assert.deepEqual(writes, ['first']);

    latestDraft = 'draft when the trailing timer expires';
    scheduleWorkspaceNoteAutosave('draft-a', write, 100);
    await timers.tick(100);
    assert.deepEqual(writes, ['first'], 'a timer cannot start a second write concurrently');

    latestDraft = 'newest trailing edit';

    firstWrite.resolve();
    await flushWorkspaceNoteAutosave('draft-a');
    assert.deepEqual(writes, ['first', 'newest trailing edit'],
      'the queued trailing writer reads the newest draft instead of writing stale text');
    assert.equal(maxActiveWrites, 1, 'one draft never has overlapping writes');
  });
});

test('different draft keys keep independent timers and write queues', async () => {
  await withManualTimers(async timers => {
    const writes = [];
    const firstWrite = deferred();
    scheduleWorkspaceNoteAutosave('draft-a', async () => {
      writes.push('a');
      await firstWrite.promise;
    }, 100);
    scheduleWorkspaceNoteAutosave('draft-b', async () => { writes.push('b'); }, 200);

    await timers.tick(100);
    assert.deepEqual(writes, ['a']);
    await timers.tick(100);
    assert.deepEqual(writes, ['a', 'b'],
      'one draft can write while a different key has an active writer');

    firstWrite.resolve();
    await flushWorkspaceNoteAutosave('draft-a');
  });
});
