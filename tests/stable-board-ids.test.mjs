import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: ['src/parsers/helpers/stableBoardIds.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const bulkBundle = await build({
  entryPoints: ['src/helpers/bulkCards.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const stableIds = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);
const bulkCards = await import(
  'data:text/javascript;base64,' + Buffer.from(bulkBundle.outputFiles[0].text).toString('base64')
);

const item = (id, titleRaw, blockId, checkChar = ' ') => ({
  id,
  type: 'item',
  accepts: [],
  children: [],
  data: { titleRaw, blockId, checkChar, checked: checkChar === 'x' },
});
const lane = (id, title, children = [], extra = {}) => ({
  id,
  type: 'lane',
  accepts: ['item'],
  children,
  data: { title, maxItems: 0, shouldMarkItemsComplete: false, ...extra },
});
const board = (children, archive = []) => ({
  id: 'board.md',
  type: 'board',
  accepts: [],
  children,
  data: { archive, settings: {}, frontmatter: {}, isSearching: false, errors: [] },
});

test('unique block IDs and unique exact titles survive lane changes, title edits, and archive parsing', () => {
  const previous = board([
    lane('old-a', 'Todo', [item('block-old', 'Old title', 'block-1'), item('fallback-old', 'Unique fallback')]),
    lane('old-b', 'Doing', []),
  ], [item('archive-old', 'Archived card', 'archive-block')]);
  const parsed = board([
    lane('new-lane', 'Ideas', [item('new-idea', 'New lane card')]),
    lane('new-b', 'Doing', [item('fresh-block', 'Edited title', 'block-1'), item('fresh-fallback', 'Unique fallback')]),
    lane('new-a', 'Todo', []),
  ], [item('archive-fresh', 'Archived card', 'archive-block')]);

  const result = stableIds.reconcileStableBoardIds(previous, parsed);
  assert.equal(result.children[0].id, 'new-lane');
  assert.equal(result.children[1].id, 'old-b');
  assert.equal(result.children[2].id, 'old-a');
  assert.equal(result.children[1].children[0].id, 'block-old');
  assert.equal(result.children[1].children[1].id, 'fallback-old');
  assert.equal(result.data.archive[0].id, 'archive-old');
  assert.equal(previous.children[0].children[0].data.titleRaw, 'Old title');
  assert.equal(parsed.children[1].children[0].id, 'fresh-block');
});

test('an external insertion before unique cards cannot inherit their old index IDs', () => {
  const previous = board([lane('old-lane', 'Todo', [
    item('stable-a', 'A', 'block-a'),
    item('stable-b', 'B', 'block-b'),
  ])]);
  const parsed = board([lane('fresh-lane', 'Todo', [
    item('new-card', 'New card'),
    item('parsed-a', 'A', 'block-a'),
    item('parsed-b', 'B', 'block-b'),
  ])]);

  const result = stableIds.reconcileStableBoardIds(previous, parsed);
  assert.deepEqual(result.children[0].children.map((entry) => entry.id), ['new-card', 'stable-a', 'stable-b']);
  assert.equal(result.children[0].id, 'old-lane');
});

test('duplicate identities reuse IDs only for an unchanged lane or archive sequence', () => {
  const previous = board([lane('old', 'Todo', [
    item('dup-one', 'Repeated'),
    item('dup-two', 'Repeated'),
  ])], [item('archive-one', 'Archive duplicate'), item('archive-two', 'Archive duplicate')]);
  const unchangedParse = board([lane('new', 'Todo', [
    item('parse-one', 'Repeated'),
    item('parse-two', 'Repeated'),
  ])], [item('archive-parse-one', 'Archive duplicate'), item('archive-parse-two', 'Archive duplicate')]);

  const unchanged = stableIds.reconcileStableBoardIds(previous, unchangedParse);
  assert.deepEqual(unchanged.children[0].children.map((entry) => entry.id), ['dup-one', 'dup-two']);
  assert.deepEqual(unchanged.data.archive.map((entry) => entry.id), ['archive-one', 'archive-two']);

  const changedParse = board([lane('new', 'Todo', [
    item('external-new', 'Repeated'),
    item('parse-one', 'Repeated'),
    item('parse-two', 'Repeated'),
  ])], [item('archive-parse-one', 'Archive duplicate'), item('archive-parse-two', 'Archive duplicate')]);
  const changed = stableIds.reconcileStableBoardIds(previous, changedParse);
  assert.deepEqual(changed.children[0].children.map((entry) => entry.id), ['external-new', 'parse-one', 'parse-two']);
  assert.deepEqual(changed.data.archive.map((entry) => entry.id), ['archive-one', 'archive-two']);
});

test('duplicate lane containers keep IDs only when their card sequences identify them safely', () => {
  const previous = board([
    lane('same-a', 'Same', [item('card-a', 'A', 'block-a')]),
    lane('same-b', 'Same', [item('card-b', 'B', 'block-b')]),
  ]);
  const reordered = board([
    lane('parse-b', 'Same', [item('new-b', 'B', 'block-b')]),
    lane('parse-a', 'Same', [item('new-a', 'A', 'block-a')]),
  ]);
  const result = stableIds.reconcileStableBoardIds(previous, reordered);
  assert.deepEqual(result.children.map((entry) => entry.id), ['same-b', 'same-a']);

  const ambiguousPrevious = board([
    lane('duplicate-a', 'Same', [item('old-one', 'Same card', 'shared')]),
    lane('duplicate-b', 'Same', [item('old-two', 'Same card', 'shared')]),
  ]);
  const externallyInserted = board([
    lane('new-column', 'Other', [item('new-column-card', 'Other card')]),
    lane('fresh-a', 'Same', [item('new-one', 'Same card', 'shared')]),
    lane('fresh-b', 'Same', [item('new-two', 'Same card', 'shared')]),
  ]);
  const ambiguous = stableIds.reconcileStableBoardIds(ambiguousPrevious, externallyInserted);
  assert.deepEqual(ambiguous.children.slice(1).map((entry) => entry.id), ['fresh-a', 'fresh-b']);
  assert.deepEqual(ambiguous.children.slice(1).map((entry) => entry.children[0].id), ['new-one', 'new-two']);
});

test('lane rename with unchanged card identity keeps its ID; changed external lane sequence gets a new ID', () => {
  const previous = board([
    lane('planning-id', 'Planning', [item('card-id', 'Plan', 'plan-block')]),
    lane('doing-id', 'Doing', [item('doing-card', 'Work', 'work-block')]),
  ]);
  const renamedAndReordered = board([
    lane('parsed-doing', 'Doing', [item('fresh-work', 'Work', 'work-block')]),
    lane('parsed-ideas', 'Ideas', [item('fresh-plan', 'Plan', 'plan-block')]),
  ]);
  const renamed = stableIds.reconcileStableBoardIds(previous, renamedAndReordered);
  assert.deepEqual(renamed.children.map((entry) => entry.id), ['doing-id', 'planning-id']);
  assert.equal(renamed.children[1].data.title, 'Ideas');

  const externallyChanged = board([
    lane('parsed-doing', 'Doing', [item('fresh-work', 'Work', 'work-block')]),
    lane('parsed-ideas', 'Ideas', [item('fresh-plan', 'Different plan', 'plan-block'), item('extra', 'Extra')]),
  ]);
  const changed = stableIds.reconcileStableBoardIds(previous, externallyChanged);
  assert.notEqual(changed.children[1].id, 'planning-id');
  assert.throws(
    () => bulkCards.applyBulkCardAction(changed, ['card-id'], { kind: 'move', laneId: 'planning-id' }),
    (error) => error instanceof bulkCards.BulkCardConflictError && /destination lane/i.test(error.message)
  );
});

test('enumerable source symbols survive reconciliation without mutating previous snapshots', () => {
  const source = Symbol('source snapshot');
  const previous = board([lane('old-lane', 'Todo', [item('old-card', 'Card', 'block')])]);
  const parsed = board([lane('new-lane', 'Todo', [item('new-card', 'Changed card', 'block')])]);
  Object.defineProperty(previous, source, { value: { text: 'old source' }, enumerable: true });
  Object.defineProperty(parsed, source, { value: { text: 'new source' }, enumerable: true });
  Object.defineProperty(parsed.children[0], source, { value: 'lane source', enumerable: true });
  Object.defineProperty(parsed.children[0].children[0], source, { value: 'card source', enumerable: true });

  const result = stableIds.reconcileStableBoardIds(previous, parsed);
  assert.equal(result[source], parsed[source]);
  assert.equal(result.children[0][source], parsed.children[0][source]);
  assert.equal(result.children[0].children[0][source], parsed.children[0].children[0][source]);
  assert.equal(previous.children[0].id, 'old-lane');
  assert.equal(previous.children[0].children[0].id, 'old-card');
  assert.equal(parsed.children[0].id, 'new-lane');
  assert.equal(parsed.children[0].children[0].id, 'new-card');
});
