import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: ['src/helpers/bulkCards.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const bulkCards = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);

const card = (id, titleRaw = id) => ({
  id,
  type: 'item',
  accepts: [],
  children: [],
  data: { titleRaw, checkChar: ' ', checked: false },
});
const lane = (id, title, children = []) => ({
  id,
  type: 'lane',
  accepts: ['item'],
  children,
  data: { title },
});
const board = (children, archive = []) => ({
  id: 'board.md',
  type: 'board',
  accepts: [],
  children,
  data: { archive, settings: {}, frontmatter: {}, isSearching: false, errors: [] },
});

test('move preserves board order of movers around selected target anchors', () => {
  const original = board([
    lane('source-a', 'Source A', [card('move-a'), card('left-behind-a')]),
    lane('target', 'Target', [card('target-left'), card('anchor-a'), card('target-middle'), card('anchor-b'), card('target-right')]),
    lane('source-b', 'Source B', [card('move-b')]),
  ]);

  const desired = bulkCards.applyBulkCardAction(
    original,
    ['anchor-b', 'move-b', 'anchor-a', 'move-a'],
    { kind: 'move', laneId: 'target' }
  );

  assert.ok(desired);
  assert.deepEqual(desired.children[1].children.map((item) => item.id), [
    'target-left', 'move-a', 'anchor-a', 'target-middle', 'anchor-b', 'move-b', 'target-right',
  ]);
  assert.deepEqual(desired.children[0].children.map((item) => item.id), ['left-behind-a']);
  assert.deepEqual(desired.children[2].children, []);
  assert.deepEqual(original.children[0].children.map((item) => item.id), ['move-a', 'left-behind-a']);
});

test('move with no incoming cards is a no-op and invalid or stale selections abort the whole action', () => {
  const original = board([lane('target', 'Target', [card('one')]), lane('source', 'Source', [card('two')])]);
  assert.equal(bulkCards.applyBulkCardAction(original, ['one'], { kind: 'move', laneId: 'target' }), null);

  assert.throws(
    () => bulkCards.applyBulkCardAction(original, ['one', 'gone'], { kind: 'archive' }),
    (error) => error instanceof bulkCards.BulkCardConflictError && /missing or ambiguous/.test(error.message)
  );
  assert.throws(
    () => bulkCards.applyBulkCardAction(original, ['one'], { kind: 'move', laneId: 'missing' }),
    (error) => error instanceof bulkCards.BulkCardConflictError && /destination lane/i.test(error.message)
  );
  assert.deepEqual(original.children[0].children.map((item) => item.id), ['one']);
  assert.deepEqual(original.children[1].children.map((item) => item.id), ['two']);
});

test('archive appends selected cards in board order and applies the shared archive limit', () => {
  const oldArchive = card('old-archive');
  const original = board([
    lane('a', 'A', [card('a1'), card('a2')]),
    lane('b', 'B', [card('b1')]),
  ], [oldArchive]);

  const desired = bulkCards.applyBulkCardAction(original, ['b1', 'a2'], { kind: 'archive' }, 2);
  assert.ok(desired);
  assert.deepEqual(desired.data.archive.map((item) => item.id), ['a2', 'b1']);
  assert.deepEqual(desired.children.map((column) => column.children.map((item) => item.id)), [['a1'], []]);
  assert.deepEqual(original.data.archive.map((item) => item.id), ['old-archive']);

  const zeroLimit = bulkCards.applyBulkCardAction(original, ['a1'], { kind: 'archive' }, 0);
  assert.ok(zeroLimit);
  assert.deepEqual(zeroLimit.data.archive, []);
  assert.deepEqual(zeroLimit.children[0].children.map((item) => item.id), ['a2']);
});

test('bulk results preserve enumerable symbols on copied source-bearing objects', () => {
  const source = Symbol('source');
  const original = board([lane('a', 'A', [card('one')]), lane('b', 'B')]);
  Object.defineProperty(original, source, { value: { text: 'source snapshot' }, enumerable: true });
  Object.defineProperty(original.children[0], source, { value: 'lane source', enumerable: true });
  const desired = bulkCards.applyBulkCardAction(original, ['one'], { kind: 'move', laneId: 'b' });

  assert.ok(desired);
  assert.notEqual(desired, original);
  assert.equal(desired[source], original[source]);
  assert.equal(desired.children[0][source], original.children[0][source]);
  assert.deepEqual(original.children[0].children.map((item) => item.id), ['one']);
  assert.deepEqual(desired.children[1].children.map((item) => item.id), ['one']);
});

test('already archived IDs are a no-op for archive and do not expand the active batch', () => {
  const archived = card('archived');
  const original = board([lane('a', 'A', [card('active'), card('untouched')])], [archived]);
  assert.equal(bulkCards.applyBulkCardAction(original, ['archived'], { kind: 'archive' }), null);
  const desired = bulkCards.applyBulkCardAction(original, ['archived', 'active'], { kind: 'archive' });
  assert.deepEqual(desired.data.archive.map(item => item.id), ['archived', 'active']);
  assert.deepEqual(desired.children[0].children.map(item => item.id), ['untouched']);
  assert.throws(() => bulkCards.applyBulkCardAction(original, ['archived'], { kind: 'move', laneId: 'a' }), bulkCards.BulkCardConflictError);
});
