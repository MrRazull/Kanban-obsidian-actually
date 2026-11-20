import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

async function loadQueueModule() {
  const bundled = await build({
    entryPoints: ['src/helpers/boardWriteQueue.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
}

function enqueue(state, operation) {
  const result = state.tail.then(operation);
  state.tail = result.then(() => undefined, () => undefined);
  return result;
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

test('module copies share one state for the exact vault and file and serialize operations', async () => {
  const [firstModule, secondModule] = await Promise.all([loadQueueModule(), loadQueueModule()]);
  const vault = {};
  const file = {};
  const firstState = firstModule.getBoardWriteQueueState(vault, file);
  const secondState = secondModule.getBoardWriteQueueState(vault, file);
  assert.equal(secondState, firstState);

  const events = [];
  const started = deferred();
  const release = deferred();
  const first = enqueue(firstState, async () => {
    events.push('first:start');
    started.resolve();
    await release.promise;
    events.push('first:end');
  });
  const second = enqueue(secondState, async () => { events.push('second'); });
  await started.promise;
  assert.deepEqual(events, ['first:start']);
  release.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(events, ['first:start', 'first:end', 'second']);
});

test('different vault/file pairs have independent queues', async () => {
  const queueModule = await loadQueueModule();
  const vault = {};
  const otherVault = {};
  const file = {};
  const otherFile = {};
  const blocked = queueModule.getBoardWriteQueueState(vault, file);
  const sameVaultOtherFile = queueModule.getBoardWriteQueueState(vault, otherFile);
  const otherVaultSameFile = queueModule.getBoardWriteQueueState(otherVault, file);
  assert.notEqual(blocked, sameVaultOtherFile);
  assert.notEqual(blocked, otherVaultSameFile);

  const gate = deferred();
  const blockedOperation = enqueue(blocked, async () => { await gate.promise; });
  let completed = false;
  const independentOperation = enqueue(sameVaultOtherFile, async () => { completed = true; });
  let otherVaultCompleted = false;
  const otherVaultOperation = enqueue(otherVaultSameFile, async () => { otherVaultCompleted = true; });
  await Promise.all([independentOperation, otherVaultOperation]);
  assert.equal(completed, true, 'another file in the same vault is not blocked');
  assert.equal(otherVaultCompleted, true, 'the same file object in another vault is not blocked');
  gate.resolve();
  await blockedOperation;
});

test('a rejected operation does not poison the shared tail', async () => {
  const queueModule = await loadQueueModule();
  const state = queueModule.getBoardWriteQueueState({}, {});
  const failed = enqueue(state, async () => { throw new Error('write failed'); });
  await assert.rejects(failed, /write failed/);
  const recovered = enqueue(state, async () => 'recovered');
  assert.equal(await recovered, 'recovered');
  await state.tail;
});

test('the vault registry is non-enumerable and does not add a config key', async () => {
  const queueModule = await loadQueueModule();
  const vault = { config: { existing: true } };
  queueModule.getBoardWriteQueueState(vault, {});
  const key = Symbol.for('obsidian-kanban.writeQueues');
  const descriptor = Object.getOwnPropertyDescriptor(vault, key);

  assert.equal(descriptor.enumerable, false);
  assert.equal(Object.keys(vault).includes('obsidian-kanban.writeQueues'), false);
  assert.equal(JSON.stringify(vault), '{"config":{"existing":true}}');
});
