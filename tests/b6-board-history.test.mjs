/**
 * B6.6: undo/redo доски — чистая логика истории.
 *
 * Проверяем контракт `src/helpers/boardHistory.ts`: снимки markdown,
 * лимит, слияние пакетных операций в одну транзакцию, инвалидацию
 * при внешнем изменении файла.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  boardHistorySize,
  canRedoBoardHistory,
  canUndoBoardHistory,
  clearBoardHistory,
  createBoardHistory,
  describeLastBoardChange,
  detectExternalBoardChange,
  invalidateBoardHistory,
  noteBoardHistoryContent,
  pushBoardHistoryEntry,
  redoBoardHistory,
  undoBoardHistory,
} from './.build/boardHistory.js';

const entry = (before, after, label = 'Изменение доски', at = 0) => ({ before, after, label, at });

test('zero merge window keeps distinct commands separate even at the same timestamp', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B', 'Capture', 1000), { mergeWindowMs: 0 });
  state = pushBoardHistoryEntry(state, entry('B', 'C', 'Capture', 1000), { mergeWindowMs: 0 });
  assert.equal(boardHistorySize(state), 2);
  assert.equal(undoBoardHistory(state).entry.before, 'B');
});

test('push: запись добавляет снимок и делает undo доступным', () => {
  let state = createBoardHistory(50, 'A');

  state = pushBoardHistoryEntry(state, entry('A', 'B'));

  assert.equal(canUndoBoardHistory(state), true);
  assert.equal(canRedoBoardHistory(state), false);
  assert.equal(boardHistorySize(state), 1);
  assert.equal(state.knownContent, 'B');
});

test('undo: возвращает содержимое до изменения и разрешает redo', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));

  const step = undoBoardHistory(state);

  assert.equal(step.entry.before, 'A');
  assert.equal(step.state.knownContent, 'A');
  assert.equal(canUndoBoardHistory(step.state), false);
  assert.equal(canRedoBoardHistory(step.state), true);
});

test('redo: возвращает содержимое после изменения и восстанавливает undo', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));
  state = undoBoardHistory(state).state;

  const step = redoBoardHistory(state);

  assert.equal(step.entry.after, 'B');
  assert.equal(step.state.knownContent, 'B');
  assert.equal(canUndoBoardHistory(step.state), true);
  assert.equal(canRedoBoardHistory(step.state), false);
});

test('undo/redo: пустая история возвращает null и не меняет состояние', () => {
  const state = createBoardHistory(50, 'A');

  assert.equal(undoBoardHistory(state).entry, null);
  assert.equal(redoBoardHistory(state).entry, null);
  assert.equal(boardHistorySize(undoBoardHistory(state).state), 0);
});

test('push: новая запись сбрасывает redo-стек', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));
  state = undoBoardHistory(state).state;
  assert.equal(canRedoBoardHistory(state), true);

  state = pushBoardHistoryEntry(state, entry('A', 'C'));

  assert.equal(canRedoBoardHistory(state), false);
  assert.equal(state.knownContent, 'C');
});

test('push: лимит обрезает самые старые снимки', () => {
  let state = createBoardHistory(2, 'A');

  state = pushBoardHistoryEntry(state, entry('A', 'B', 'Изменение доски', 1000));
  state = pushBoardHistoryEntry(state, entry('B', 'C', 'Изменение доски', 2000));
  state = pushBoardHistoryEntry(state, entry('C', 'D', 'Изменение доски', 3000));

  assert.equal(boardHistorySize(state), 2);
  assert.deepEqual(
    state.undo.map((item) => [item.before, item.after]),
    [
      ['B', 'C'],
      ['C', 'D'],
    ]
  );
});

test('push: пустое изменение (before === after) не пишется в историю', () => {
  let state = createBoardHistory(50, 'A');

  state = pushBoardHistoryEntry(state, entry('A', 'A'));

  assert.equal(boardHistorySize(state), 0);
  assert.equal(canUndoBoardHistory(state), false);
  assert.equal(state.knownContent, 'A');
});

test('clear: очищает оба стека и обновляет известное содержимое', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));
  state = undoBoardHistory(state).state;

  state = clearBoardHistory(state, 'B');

  assert.equal(canUndoBoardHistory(state), false);
  assert.equal(canRedoBoardHistory(state), false);
  assert.equal(state.knownContent, 'B');
  assert.equal(state.invalidations, 0);
});

test('invalidate: внешнее изменение сбрасывает историю и считается отдельно', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));
  state = undoBoardHistory(state).state;

  state = invalidateBoardHistory(state, 'внешний текст');

  assert.equal(canUndoBoardHistory(state), false);
  assert.equal(canRedoBoardHistory(state), false);
  assert.equal(state.knownContent, 'внешний текст');
  assert.equal(state.invalidations, 1);
});

test('detectExternalBoardChange: различает свою запись и чужую', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));

  assert.equal(detectExternalBoardChange(state, 'B'), false);
  assert.equal(detectExternalBoardChange(state, 'B + внешняя правка'), true);
  assert.equal(detectExternalBoardChange(createBoardHistory(50, null), 'что угодно'), false);
});

test('detectExternalBoardChange: noteBoardHistoryContent снимает ложное срабатывание', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B'));

  // Внешняя правка положила в файл другое содержимое.
  assert.equal(detectExternalBoardChange(state, 'B + внешняя правка'), true);

  // После того как плагин перечитал файл и запомнил его, ложного срабатывания нет.
  const noted = noteBoardHistoryContent(state, 'B + внешняя правка');
  assert.equal(detectExternalBoardChange(noted, 'B + внешняя правка'), false);
});

test('батч: записи с одной меткой в окне слияния — одна транзакция', () => {
  let state = createBoardHistory(50, 'A');

  state = pushBoardHistoryEntry(state, entry('A', 'B', 'Пакетный перенос', 1000), {
    mergeWindowMs: 400,
  });
  state = pushBoardHistoryEntry(state, entry('B', 'C', 'Пакетный перенос', 1200), {
    mergeWindowMs: 400,
  });
  state = pushBoardHistoryEntry(state, entry('C', 'D', 'Пакетный перенос', 1400), {
    mergeWindowMs: 400,
  });

  assert.equal(boardHistorySize(state), 1);
  assert.equal(state.undo[0].before, 'A');
  assert.equal(state.undo[0].after, 'D');

  const step = undoBoardHistory(state);
  assert.equal(step.entry.before, 'A');
  assert.equal(step.state.knownContent, 'A');
});

test('батч: за пределами окна слияния записи остаются отдельными', () => {
  let state = createBoardHistory(50, 'A');

  state = pushBoardHistoryEntry(state, entry('A', 'B', 'Пакетный перенос', 1000), {
    mergeWindowMs: 400,
  });
  state = pushBoardHistoryEntry(state, entry('B', 'C', 'Пакетный перенос', 5000), {
    mergeWindowMs: 400,
  });

  assert.equal(boardHistorySize(state), 2);
});

test('батч: разные метки не сливаются даже в окне', () => {
  let state = createBoardHistory(50, 'A');

  state = pushBoardHistoryEntry(state, entry('A', 'B', 'Перемещение карточки', 1000), {
    mergeWindowMs: 400,
  });
  state = pushBoardHistoryEntry(state, entry('B', 'C', 'Архив завершённых карточек', 1100), {
    mergeWindowMs: 400,
  });

  assert.equal(boardHistorySize(state), 2);
});

test('describeLastBoardChange: отдаёт метку для меню/подсказки', () => {
  let state = createBoardHistory(50, 'A');
  state = pushBoardHistoryEntry(state, entry('A', 'B', 'Архив завершённых карточек'));

  assert.equal(describeLastBoardChange(state, 'undo'), 'Архив завершённых карточек');
  assert.equal(describeLastBoardChange(state, 'redo'), null);

  state = undoBoardHistory(state).state;
  assert.equal(describeLastBoardChange(state, 'redo'), 'Архив завершённых карточек');
});
