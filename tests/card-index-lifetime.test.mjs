import { build } from 'esbuild';
import assert from 'node:assert/strict';
import test from 'node:test';

const bundle = await build({
  entryPoints: ['src/features/cardIndex.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { CardIndex } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);

const row = (board, text = 'Card') => ({ board, text, lane: 'Inbox', tags: ['#work'] });
function gate() {
  let finish;
  const promise = new Promise((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

test('unrelated vault events retain no paths and do not touch cached tasks or their order', async () => {
  const index = new CardIndex();
  const expected = [row('A'), row('B')];
  await index.refresh(['A', 'B'], async (path) => [row(path)]);
  for (let i = 0; i < 20000; i++) index.invalidate('Folder/file-' + i + '.md');
  assert.equal(index.pending.size, 0);
  assert.equal(index.unsettledPaths.size, 0);
  assert.deepEqual([...index.rows.keys()], ['A', 'B']);
  assert.deepEqual(index.search('card #work'), expected);
  index.all().pop();
  assert.deepEqual(
    await index.refresh(['A', 'B'], async () => assert.fail('cache miss')),
    expected
  );
  index.invalidate('A');
  assert.deepEqual(index.all(), [row('B')]);
});

test('invalidating while loading retries once and reports a second conflict without publishing stale data', async () => {
  const index = new CardIndex();
  let calls = 0;
  const attempt = async (path) => {
    index.invalidate(path);
    calls++;
    return [row(path, 'old')];
  };
  assert.deepEqual(await index.refresh(['A'], attempt), []);
  assert.equal(calls, 2);
  assert.deepEqual([...index.unsettledPaths], ['A']);
  assert.equal(index.pending.size, 0);
  const rows = await index.refresh(['A'], async (path) => [row(path, 'new')]);
  assert.deepEqual(rows, [row('A', 'new')]);
  assert.equal(index.unsettledPaths.size, 0);
});

test('clear while a refresh is pending cancels queued reads and cannot overwrite a later snapshot', async () => {
  const index = new CardIndex(),
    wait = gate(),
    reads = [];
  const old = index.refresh(['A', 'B'], async (path) => {
    reads.push(path);
    return wait.promise;
  });
  index.clear();
  assert.equal(index.pending.size, 0);
  await index.refresh(['A'], async (path) => [row(path, 'new')]);
  wait.finish([row('A', 'old')]);
  assert.deepEqual(await old, []);
  assert.deepEqual(reads, ['A']);
  assert.deepEqual(index.all(), [row('A', 'new')]);
});

test('an inventory evicts cached, pending and queued paths even after same-name recreation', async () => {
  const index = new CardIndex(),
    wait = gate(),
    reads = [];
  await index.refresh(['A'], async (path) => [row(path)]);
  const old = index.refresh(['A', 'B', 'C'], async (path) => {
    reads.push(path);
    return wait.promise;
  });
  await index.refresh([], async () => assert.fail('empty inventory'));
  assert.deepEqual(index.all(), []);
  const fresh = index.refresh(['B'], async () => [row('B', 'recreated')]);
  wait.finish([row('B', 'removed')]);
  await Promise.all([old, fresh]);
  assert.deepEqual(index.all(), [row('B', 'recreated')]);
  assert.deepEqual(reads, ['B']);
  assert.equal(index.pending.size, 0);
});

test('two invalidated readers cannot overwrite a newer successful read or mark it unsettled', async () => {
  const index = new CardIndex(),
    wait = gate();
  const first = index.refresh(['A'], async () => wait.promise);
  const second = index.refresh(['A'], async () => wait.promise);
  index.invalidate('A');
  await index.refresh(['A'], async (path) => [row(path, 'fresh')]);
  wait.finish([row('A', 'old')]);
  await Promise.all([first, second]);
  assert.deepEqual(index.all(), [row('A', 'fresh')]);
  assert.equal(index.unsettledPaths.size, 0);
  assert.equal(index.pending.size, 0);
});

test('errors and cancelled reads release pending state, null is retried and an empty array stays cached', async () => {
  const index = new CardIndex();
  await assert.rejects(
    index.refresh(['A'], async () => {
      throw new Error('test');
    }),
    /test/
  );
  assert.equal(index.pending.size, 0);
  let stop = false;
  await index.refresh(
    ['A'],
    async () => {
      stop = true;
      return [row('A')];
    },
    () => stop
  );
  assert.equal(index.pending.size, 0);
  await index.refresh(['A'], async () => null);
  assert.equal(index.rows.has('A'), false);
  await index.refresh(['A'], async () => []);
  await index.refresh(['A'], async () => assert.fail('empty board is already cached'));
  assert.equal(index.rows.size, 1);
});
