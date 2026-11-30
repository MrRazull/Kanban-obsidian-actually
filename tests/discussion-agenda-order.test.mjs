import assert from 'node:assert/strict';
import test from 'node:test';

import { moveAgendaOrder, orderAgendaEntries } from './.build/agendaOrder.js';

const entry = (itemId, decision = '') => ({
  itemId,
  title: itemId,
  laneTitle: 'Lane',
  status: 'pending',
  decision,
  nextStep: '',
});

test('restoring multiple parked topics keeps their original relative order and drafts', () => {
  const order = ['A', 'B', 'C', 'D'];
  let agenda = [entry('A'), entry('D')];
  const parked = new Map([
    ['B', entry('B', 'decision B')],
    ['C', entry('C', 'decision C')],
  ]);

  agenda = orderAgendaEntries([...agenda, parked.get('C')], order);
  agenda = orderAgendaEntries([...agenda, parked.get('B')], order);

  assert.deepEqual(agenda.map(({ itemId }) => itemId), ['A', 'B', 'C', 'D']);
  assert.equal(agenda[1].decision, 'decision B');
  assert.equal(agenda[2].decision, 'decision C');
});

test('restoring parked topics preserves a manual reorder of the remaining topics', () => {
  let order = ['A', 'B', 'C', 'D'];
  const parked = [entry('B', 'decision B'), entry('C', 'decision C')];
  let agenda = [entry('A'), entry('D')];

  order = moveAgendaOrder(order, 'D', 'A', -1);
  agenda = orderAgendaEntries([...agenda, ...parked], order);

  assert.deepEqual(order, ['D', 'A', 'B', 'C']);
  assert.deepEqual(agenda.map(({ itemId }) => itemId), ['D', 'A', 'B', 'C']);
});
