import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ScrollStateManager } from './.build/ScrollStateManager.js';

const state = (x, y) => ({ x, y });

test('R25: unmountScope снимает только свой scope', () => {
  const manager = new ScrollStateManager();

  manager.setScrollState('scope-a', 'item-1', state(1, 1));
  manager.setScrollState('scope-b', 'item-1', state(2, 2));

  manager.unmountScope('scope-a');

  assert.deepEqual(manager.idScopes.get('item-1'), new Set(['scope-b']));
  assert.deepEqual(manager.getScrollState('item-1'), state(2, 2));
});

test('R25: последний scope удаляет запись полностью', () => {
  const manager = new ScrollStateManager();

  manager.setScrollState('scope-a', 'item-1', state(1, 1));
  manager.unmountScope('scope-a');

  assert.equal(manager.idScopes.has('item-1'), false);
  assert.equal(manager.scrollStates.has('item-1'), false);
  assert.deepEqual(manager.getScrollState('item-1'), { x: 0, y: 0, maxX: 0, maxY: 0 });
});

test('R26: повторный и неизвестный cleanup безопасен', () => {
  const manager = new ScrollStateManager();

  manager.setScrollState('scope-a', 'item-1', state(1, 1));

  manager.unmountScope('scope-a');
  manager.unmountScope('scope-a');
  manager.unmountScope('generated-scope-that-never-existed');

  assert.equal(manager.idScopes.size, 0);
  assert.equal(manager.scrollStates.size, 0);
});
