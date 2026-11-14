import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PromiseCapability } from './.build/util.js';

test('R27: capability завершается ровно один раз', () => {
  const capability = new PromiseCapability();

  capability.resolve();
  capability.resolve();
  capability.reject(new Error('поздно'));

  assert.equal(capability.settled, true);
});

test('R28: отмена до завершения даёт отклонённое ожидание', async () => {
  const capability = new PromiseCapability();
  const reason = new Error('render-cancel');

  capability.reject(reason);

  await assert.rejects(capability.promise, reason);
  assert.equal(capability.settled, true);
});

test('R28: reject после resolve не меняет исход', async () => {
  const capability = new PromiseCapability();

  capability.resolve();
  capability.reject(new Error('лишний'));

  await capability.promise;
  assert.equal(capability.settled, true);
});
