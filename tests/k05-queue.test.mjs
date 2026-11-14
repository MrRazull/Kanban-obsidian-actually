import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GenerationQueue } from './.build/promiseQueue.js';

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });

  return { promise, resolve };
};

const tick = () => new Promise((res) => setTimeout(res, 0));

test('R20: обычная очередь завершается исходом completed', async () => {
  const completed = [];
  const queue = new GenerationQueue({ onComplete: (result) => completed.push(result) });

  queue.add(async () => undefined);
  queue.add(async () => undefined);

  const result = await queue.whenIdle();

  assert.deepEqual(result, { generation: 0, outcome: 'completed' });
  assert.equal(queue.isRunning, false);
  assert.deepEqual(completed, [{ generation: 0, outcome: 'completed' }]);
});

test('R21: clear во время await инвалидирует поколение и не эмитит завершение', async () => {
  const completed = [];
  const queue = new GenerationQueue({ onComplete: (result) => completed.push(result) });
  const gate = deferred();

  queue.add(() => gate.promise);

  await tick();
  queue.clear();

  const idle = await queue.whenIdle();

  assert.deepEqual(idle, { generation: 1, outcome: 'cancelled' });
  assert.equal(queue.isRunning, false);

  gate.resolve();
  await tick();

  assert.deepEqual(completed, [], 'старое поколение не должно объявлять queueEmpty');
});

test('R22: работа нового поколения продолжает выполняться после clear', async () => {
  const completed = [];
  const queue = new GenerationQueue({ onComplete: (result) => completed.push(result) });
  const gate = deferred();

  queue.add(() => gate.promise);
  await tick();
  queue.clear();

  queue.add(async () => undefined);

  const result = await queue.whenIdle();

  assert.equal(result.generation, 1);
  assert.equal(result.outcome, 'completed');
  assert.equal(completed.length, 1);
  assert.equal(completed[0].generation, 1);

  gate.resolve();
  await tick();
});

test('R23: ошибка задачи не вешает очередь и не теряет исход', async () => {
  const originalError = console.error;

  console.error = () => undefined;

  try {
    const queue = new GenerationQueue();

    queue.add(async () => {
      throw new Error('render failed');
    });

    const result = await queue.whenIdle();

    assert.equal(result.outcome, 'completed');
  } finally {
    console.error = originalError;
  }
});

test('R24: повторный clear безопасен и просто двигает поколение', async () => {
  const queue = new GenerationQueue();

  queue.add(async () => undefined);
  queue.clear();
  queue.clear();

  assert.equal(queue.generation, 2);
  assert.equal(queue.isRunning, false);
  assert.deepEqual(await queue.whenIdle(), { generation: 2, outcome: 'cancelled' });
});
