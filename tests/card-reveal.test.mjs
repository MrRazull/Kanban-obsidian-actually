import assert from 'node:assert/strict';
import test from 'node:test';

import {
  filterCardRowsForReveal,
  findBlockTarget,
  parseBlockSubpath,
} from './.build/cardReveal.js';

const card = (id, blockId) => ({ id, data: { blockId } });

test('only block subpaths from ephemeral state are reveal requests', () => {
  assert.equal(parseBlockSubpath('#^feature-overdue'), 'feature-overdue');
  assert.equal(parseBlockSubpath('#^  block-id  '), 'block-id');
  assert.equal(parseBlockSubpath('#heading'), null);
  assert.equal(parseBlockSubpath(''), null);
  assert.equal(parseBlockSubpath(null), null);
});

test('block target lookup distinguishes live, archived, and missing cards', () => {
  const live = card('item-1', 'live-block');
  const archived = card('item-2', 'archived-block');
  const board = {
    children: [{ id: 'doing', children: [live] }],
    archive: [archived],
  };

  assert.deepEqual(findBlockTarget(board, 'live-block'), {
    status: 'found', blockId: 'live-block', itemId: 'item-1', laneId: 'doing', item: live,
  });
  assert.deepEqual(findBlockTarget(board, 'archived-block'), {
    status: 'archived', blockId: 'archived-block', item: archived,
  });
  assert.deepEqual(findBlockTarget(board, 'missing'), { status: 'missing', blockId: 'missing' });
});

test('table row filtering temporarily preserves just the revealed row', () => {
  const rows = [{ item: card('match', 'a') }, { item: card('hidden', 'b') }];
  const visible = filterCardRowsForReveal(rows, true, (item) => item.id === 'match', 'hidden');

  assert.deepEqual(visible, rows);
  assert.deepEqual(filterCardRowsForReveal(rows, true, () => false, null), []);
  assert.deepEqual(filterCardRowsForReveal(rows, false, () => false, null), rows);
});

test('archive lookup accepts the actual Board.data.archive shape', () => {
  const archived = card('archive-item', 'archived-native');
  assert.deepEqual(findBlockTarget({ children: [], data: { archive: [archived] } }, 'archived-native'), {
    status: 'archived', blockId: 'archived-native', item: archived,
  });
});
