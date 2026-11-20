import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PromiseQueue } from './.build/util.js';
import { yieldToUi } from './.build/uiYield.js';

test('yieldToUi calls scheduler.yield with its receiver and skips setTimeout', async () => {
  let schedulerCalls = 0;
  let timerCalls = 0;
  const scheduler = {
    yield() {
      assert.equal(this, scheduler);
      schedulerCalls++;
      return Promise.resolve('ignored scheduler result');
    },
  };
  const host = {
    scheduler,
    setTimeout() {
      timerCalls++;
      return 0;
    },
  };

  await yieldToUi(host);

  assert.equal(schedulerCalls, 1);
  assert.equal(timerCalls, 0);
});

test('yieldToUi timer fallback is asynchronous and bound to the host', async () => {
  let timerCallback;
  let timerDelay;
  let settled = false;
  const host = {
    setTimeout(callback, delay) {
      assert.equal(this, host);
      timerCallback = callback;
      timerDelay = delay;
      return 1;
    },
  };

  const yielded = yieldToUi(host).then(() => {
    settled = true;
  });

  assert.equal(timerDelay, 0);
  assert.equal(settled, false);
  timerCallback();
  await yielded;
  assert.equal(settled, true);
});

test('yieldToUi propagates scheduler rejection', async () => {
  const expected = new Error('scheduler failed');
  const scheduler = {
    yield() {
      assert.equal(this, scheduler);
      return Promise.reject(expected);
    },
  };

  await assert.rejects(yieldToUi({ scheduler, setTimeout: () => 0 }), (error) => error === expected);
});

test('PromiseQueue resolves the host callback for each batch yield', async () => {
  const hosts = [];
  const makeHost = (name) => {
    const scheduler = {
      yield() {
        assert.equal(this, scheduler);
        hosts.push(name);
        return Promise.resolve();
      },
    };
    return { scheduler, setTimeout: () => 0 };
  };
  const firstHost = makeHost('first');
  const secondHost = makeHost('second');
  let hostCalls = 0;
  const queue = new PromiseQueue(() => undefined, () => (hostCalls++ === 0 ? firstHost : secondHost));

  for (let index = 0; index < 6; index++) queue.add(async () => undefined);
  await queue.whenIdle();

  assert.equal(hostCalls, 2);
  assert.deepEqual(hosts, ['first', 'second']);
});

test('PromiseQueue keeps activeWindow as its default host', async () => {
  const previousActiveWindow = globalThis.activeWindow;
  let schedulerCalls = 0;
  const scheduler = {
    yield() {
      assert.equal(this, scheduler);
      schedulerCalls++;
      return Promise.resolve();
    },
  };
  globalThis.activeWindow = { scheduler, setTimeout: () => 0 };

  try {
    const queue = new PromiseQueue(() => undefined);
    queue.add(async () => undefined);
    await queue.whenIdle();
    assert.equal(schedulerCalls, 1);
  } finally {
    if (previousActiveWindow === undefined) delete globalThis.activeWindow;
    else globalThis.activeWindow = previousActiveWindow;
  }
});
