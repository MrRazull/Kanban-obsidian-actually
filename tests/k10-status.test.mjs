import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  collectDoneSymbols,
  DEFAULT_DONE_SYMBOLS,
  getCheckCharKind,
  isDoneSymbol,
} from './.build/taskStatus.js';

test('R27: без Tasks завершением считаются x и X', () => {
  const symbols = collectDoneSymbols(null);

  assert.deepEqual(symbols, [...DEFAULT_DONE_SYMBOLS]);
  assert.equal(isDoneSymbol('x', symbols), true);
  assert.equal(isDoneSymbol('X', symbols), true);
  assert.equal(isDoneSymbol(' ', symbols), false);
});

test('R28: все DONE-символы схемы Tasks считаются завершением', () => {
  const symbols = collectDoneSymbols({
    coreStatuses: [{ symbol: 'x', type: 'DONE' }],
    customStatuses: [
      { symbol: 'v', type: 'DONE' },
      { symbol: '/', type: 'IN_PROGRESS' },
      { symbol: '-', type: 'CANCELLED' },
    ],
  });

  assert.equal(isDoneSymbol('x', symbols), true);
  assert.equal(isDoneSymbol('v', symbols), true);
  assert.equal(isDoneSymbol('/', symbols), false);
  assert.equal(isDoneSymbol('-', symbols), false);
});

test('R29: CANCELLED и неизвестный символ не становятся DONE', () => {
  const symbols = collectDoneSymbols({ customStatuses: [{ symbol: 'v', type: 'DONE' }] });

  assert.equal(getCheckCharKind('-', symbols), 'cancelled');
  assert.equal(getCheckCharKind('?', symbols), 'open');
  assert.equal(getCheckCharKind('', symbols), 'open');
  assert.equal(getCheckCharKind(undefined, symbols), 'open');
});

test('R30: повторный DONE-символ не дублируется', () => {
  const symbols = collectDoneSymbols({
    coreStatuses: [{ symbol: 'x', type: 'DONE' }],
    customStatuses: [{ symbol: 'x', type: 'DONE' }],
  });

  assert.deepEqual(symbols, ['x', 'X']);
});
