/**
 * B6.4: сохранённые фильтры-пресеты (сегодня / просрочено / тег / статус).
 *
 * Проверяется чистый контракт: нормализация сохранённого пресета, семантика
 * каждого пресета и то, что неактивный фильтр ничего не скрывает (то есть
 * «Все карточки» действительно равно отсутствию фильтра).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EMPTY_CARD_FILTER,
  collectFilterTags,
  describeCardFilter,
  isCardFilterActive,
  matchesCardFilter,
  normalizeCardFilter,
  normalizeTag,
} from './.build/cardFilters.js';

const TODAY = '2026-11-15';

const card = (overrides = {}) => ({
  dateISO: null,
  tags: [],
  status: 'open',
  ...overrides,
});

test('B6.4: нормализация сохранённого пресета', () => {
  assert.deepEqual(normalizeCardFilter(undefined), EMPTY_CARD_FILTER);
  assert.deepEqual(normalizeCardFilter(null), EMPTY_CARD_FILTER);
  assert.deepEqual(normalizeCardFilter({ preset: 'nonsense' }), { preset: 'none' });
  assert.deepEqual(normalizeCardFilter({ preset: 'today' }), { preset: 'today' });
  assert.deepEqual(normalizeCardFilter({ preset: 'tag', tag: '#Работа' }), {
    preset: 'tag',
    tag: 'работа',
  });
  assert.deepEqual(normalizeCardFilter({ preset: 'status' }), { preset: 'status', status: 'open' });
  assert.deepEqual(normalizeCardFilter({ preset: 'status', status: 'wrong' }), {
    preset: 'status',
    status: 'open',
  });
  // «today/overdue» не тащат за собой старые параметры
  assert.deepEqual(normalizeCardFilter({ preset: 'today', tag: 'x', status: 'done' }), {
    preset: 'today',
  });
});

test('B6.4: активность фильтра', () => {
  assert.equal(isCardFilterActive({ preset: 'none' }), false);
  assert.equal(isCardFilterActive(null), false);
  assert.equal(isCardFilterActive({ preset: 'today' }), true);
  assert.equal(isCardFilterActive({ preset: 'overdue' }), true);
  assert.equal(isCardFilterActive({ preset: 'tag' }), false, 'тег без значения не фильтрует');
  assert.equal(isCardFilterActive({ preset: 'status', status: 'open' }), true);
});

test('B6.4: «Все карточки» ничего не скрывает', () => {
  const cards = [
    card(),
    card({ dateISO: TODAY }),
    card({ dateISO: '2020-01-01', status: 'done' }),
    card({ tags: ['#работа'] }),
  ];

  for (const preset of [EMPTY_CARD_FILTER, { preset: 'none' }, null, undefined]) {
    assert.ok(cards.every((c) => matchesCardFilter(preset, c, TODAY)));
  }
});

test('B6.4: пресет «Сегодня» — только карточки с сегодняшней датой', () => {
  const filter = { preset: 'today' };

  assert.equal(matchesCardFilter(filter, card({ dateISO: TODAY }), TODAY), true);
  assert.equal(matchesCardFilter(filter, card({ dateISO: '2026-11-14' }), TODAY), false);
  assert.equal(matchesCardFilter(filter, card({ dateISO: '2026-11-16' }), TODAY), false);
  assert.equal(matchesCardFilter(filter, card({ dateISO: null }), TODAY), false);
});

test('B6.4: пресет «Просрочено» — прошлое и только незавершённое', () => {
  const filter = { preset: 'overdue' };

  assert.equal(matchesCardFilter(filter, card({ dateISO: '2026-11-14' }), TODAY), true);
  assert.equal(matchesCardFilter(filter, card({ dateISO: '2026-11-01' }), TODAY), true);
  assert.equal(matchesCardFilter(filter, card({ dateISO: TODAY }), TODAY), false);
  assert.equal(matchesCardFilter(filter, card({ dateISO: '2026-11-16' }), TODAY), false);
  assert.equal(matchesCardFilter(filter, card({ dateISO: null }), TODAY), false);
  // завершённая и отменённая «вчера» просроченными не считаются
  assert.equal(
    matchesCardFilter(filter, card({ dateISO: '2026-11-14', status: 'done' }), TODAY),
    false
  );
  assert.equal(
    matchesCardFilter(filter, card({ dateISO: '2026-11-14', status: 'cancelled' }), TODAY),
    false
  );
});

test('B6.4: пресет «Тег» — без учёта регистра и решётки', () => {
  assert.equal(normalizeTag('#Работа'), 'работа');
  assert.equal(normalizeTag('  РАБОТА '), 'работа');
  assert.equal(normalizeTag(undefined), '');

  const filter = { preset: 'tag', tag: 'Работа' };

  assert.equal(matchesCardFilter(filter, card({ tags: ['#работа'] }), TODAY), true);
  assert.equal(matchesCardFilter(filter, card({ tags: ['#работа', '#дом'] }), TODAY), true);
  assert.equal(matchesCardFilter(filter, card({ tags: ['#дом'] }), TODAY), false);
  assert.equal(matchesCardFilter(filter, card({ tags: [] }), TODAY), false);
  // пустое значение тега не фильтрует
  assert.equal(matchesCardFilter({ preset: 'tag' }, card({ tags: [] }), TODAY), true);
});

test('B6.4: пресет «Статус»', () => {
  assert.equal(matchesCardFilter({ preset: 'status', status: 'open' }, card({ status: 'open' }), TODAY), true);
  assert.equal(matchesCardFilter({ preset: 'status', status: 'open' }, card({ status: 'done' }), TODAY), false);
  assert.equal(matchesCardFilter({ preset: 'status', status: 'done' }, card({ status: 'done' }), TODAY), true);
  assert.equal(
    matchesCardFilter({ preset: 'status', status: 'cancelled' }, card({ status: 'cancelled' }), TODAY),
    true
  );
});

test('B6.4: список тегов доски — нормализованный и без повторов', () => {
  const cards = [
    card({ tags: ['#Работа', '#дом'] }),
    card({ tags: ['#работа', '#срочно'] }),
    card({ tags: [] }),
  ];

  assert.deepEqual(collectFilterTags(cards), ['дом', 'работа', 'срочно']);
  assert.deepEqual(collectFilterTags([]), []);
});

test('B6.4: подпись активного пресета', () => {
  assert.equal(describeCardFilter({ preset: 'none' }), '');
  assert.equal(describeCardFilter({ preset: 'today' }), 'today');
  assert.equal(describeCardFilter({ preset: 'overdue' }), 'overdue');
  assert.equal(describeCardFilter({ preset: 'tag', tag: '#Работа' }), 'tag:работа');
  assert.equal(describeCardFilter({ preset: 'status', status: 'done' }), 'status:done');
});