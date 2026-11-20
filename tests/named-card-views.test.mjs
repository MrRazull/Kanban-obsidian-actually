import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createNamedCardViewId,
  matchesNamedCardView,
  resolveNamedCardViews,
  upsertNamedCardView,
} from './.build/namedCardViews.js';

const TODAY = '2026-11-18';
const card = (overrides = {}) => ({ dateISO: null, tags: [], status: 'open', ...overrides });
const view = (conditions) => ({ id: 'work', name: 'Work', conditions });

test('re-saving unchanged named view preserves stored order and exact raw definitions', () => {
  const definitions = [
    { id: ' work ', name: 'Work', conditions: { status: 'open', tag: '#Urgent' }, extra: 'preserve' },
    { id: 'other', name: 'Other', conditions: {} },
  ];
  const before = JSON.stringify(definitions);
  const next = upsertNamedCardView(definitions, view({ tag: 'urgent', status: 'open' }));
  assert.equal(next, definitions, 'a no-op keeps the original array so callers skip persistence');
  assert.equal(JSON.stringify(next), before);
});

test('editing a named view retains its position and the unrelated definitions', () => {
  const original = [view({ status: 'open' }), { id: 'other', name: 'Other', conditions: {} }];
  const changed = view({ status: 'done' });
  const next = upsertNamedCardView(original, changed);
  assert.deepEqual(next.map(entry => entry.id), ['work', 'other']);
  assert.equal(next[0], changed);
  assert.equal(next[1], original[1]);
  assert.equal(original[0].conditions.status, 'open');
  const added = { id: 'new', name: 'New', conditions: {} };
  assert.deepEqual(upsertNamedCardView(next, added), [...next, added]);
});

test('board definitions override global definitions by ID and removing the override inherits global', () => {
  const global = [{ id: 'work', name: 'Global work', conditions: { tag: 'global' } }];
  const board = [{ id: 'work', name: 'Board work', conditions: { tag: 'board' } }];

  assert.deepEqual(resolveNamedCardViews(global, board).map((entry) => entry.name), ['Board work']);
  assert.deepEqual(resolveNamedCardViews(global, []).map((entry) => entry.name), ['Global work']);
  assert.deepEqual(resolveNamedCardViews(global, undefined).map((entry) => entry.name), ['Global work']);
});

test('invalid and duplicate definitions stay visible as unavailable, including invalid board overrides', () => {
  const resolved = resolveNamedCardViews(
    [{ id: 'broken', name: 'Valid inherited', conditions: { status: 'open' } }],
    [
      { id: 'broken', name: 'Broken override', conditions: { period: 'tomorrow' } },
      { id: 'duplicate', name: 'First', conditions: {} },
      { id: 'duplicate', name: 'Second', conditions: {} },
      { name: 'Missing ID', conditions: {} },
    ]
  );

  assert.equal(resolved.some((entry) => entry.name === 'Valid inherited'), false);
  assert.deepEqual(
    resolved.map((entry) => [entry.name, entry.valid, entry.valid ? null : entry.error]),
    [
      ['Broken override', false, 'invalid-period'],
      ['First', false, 'duplicate-id'],
      ['Missing ID', false, 'invalid-id'],
      ['Second', false, 'duplicate-id'],
    ]
  );
  assert.equal(resolveNamedCardViews(null)[0].error, 'definitions-not-a-list');
});

test('tag, status, and period conditions combine with AND semantics', () => {
  const filter = view({ tag: '#Urgent', status: 'open', period: 'today' });

  assert.equal(matchesNamedCardView(filter, card({ dateISO: TODAY, tags: ['#urgent'] }), TODAY), true);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: TODAY, tags: ['urgent'], status: 'done' }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: TODAY, tags: ['other'] }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-17', tags: ['urgent'] }), TODAY), false);
  assert.equal(matchesNamedCardView(null, card(), TODAY), false);
});

test('overdue means a dated open card before today', () => {
  const filter = view({ period: 'overdue' });

  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-17' }), TODAY), true);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: TODAY }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-19' }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-17', status: 'done' }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-02-31' }), TODAY), false);
});

test('this-week uses the ISO Monday through Sunday bounds', () => {
  const filter = view({ period: 'this-week' });

  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-16' }), TODAY), true);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: TODAY }), TODAY), true);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-22' }), TODAY), true);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-15' }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card({ dateISO: '2026-11-23' }), TODAY), false);
  assert.equal(matchesNamedCardView(filter, card(), TODAY), false);
});

test('IDs are stable strings for saved definitions and injectable for deterministic tests', () => {
  assert.equal(createNamedCardViewId(123, 0.5), 'view-3f-i');
});
