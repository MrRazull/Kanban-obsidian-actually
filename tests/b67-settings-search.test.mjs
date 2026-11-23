/** B6.7: поиск по настройкам — чистая логика. */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describeWipCompletedRules,
  filterSettingsEntries,
  isCompletedEntry,
  isWipEntry,
  matchesSettingsQuery,
  normalizeScope,
  normalizeSettingsQuery,
  normalizeWipCompletedRules,
  normalizeWipLimit,
  settingsScopeLabel,
} from './.build/settingsSearch.js';

const entries = [
  { key: 'new-note-folder', label: 'Folder for new notes', scope: 'global' },
  { key: 'lane-width', label: 'Lane width', scope: 'local' },
  { key: 'max-archive-size', label: 'Max archive size', scope: 'default', tags: ['wip', 'limit'] },
  { key: 'show-checkboxes', label: 'Display card checkbox', scope: 'local' },
  { key: 'archive-with-date', label: 'Archive with date', scope: 'global', tags: ['completed'] },
];

test('нормализация запроса: пробелы и регистр', () => {
  assert.equal(normalizeSettingsQuery('  Lane   WIDTH '), 'lane width');
  assert.equal(normalizeSettingsQuery(null), '');
});

test('области настроек нормализуются, неизвестное значение — default', () => {
  assert.equal(normalizeScope('local'), 'local');
  assert.equal(normalizeScope('global'), 'global');
  assert.equal(normalizeScope('nope'), 'default');
  assert.equal(settingsScopeLabel('local'), 'local');
  assert.equal(settingsScopeLabel('default'), 'default');
});

test('поиск ищет по имени, ключу, описанию и тегам', () => {
  assert.equal(matchesSettingsQuery(entries[0], 'folder'), true);
  assert.equal(matchesSettingsQuery(entries[0], 'new-note'), true);
  assert.equal(matchesSettingsQuery(entries[2], 'wip'), true);
  assert.equal(matchesSettingsQuery(entries[0], 'checkbox'), false);
});

test('пустой запрос совпадает со всем', () => {
  assert.equal(matchesSettingsQuery(entries[0], ''), true);
  assert.equal(matchesSettingsQuery(entries[0], '   '), true);
});

test('несколько слов запроса должны встретиться все', () => {
  assert.equal(matchesSettingsQuery({ key: 'x', label: 'Lane width', scope: 'local' }, 'lane width'), true);
  assert.equal(matchesSettingsQuery({ key: 'x', label: 'Lane width', scope: 'local' }, 'lane folder'), false);
});

test('фильтр ничего не скрыл — так и говорит', () => {
  const result = filterSettingsEntries(entries, '');
  assert.equal(result.matched.length, entries.length);
  assert.equal(result.filtered, false);
  assert.equal(result.description, `Показаны все настройки: ${entries.length}`);
});

test('фильтр скрыл строки — явное «показаны совпадения»', () => {
  const result = filterSettingsEntries(entries, 'folder');
  assert.equal(result.matched.length, 1);
  assert.equal(result.filtered, true);
  assert.match(result.description, /Показаны совпадения: 1 из 5/);
});

test('области local/global/default фильтруются', () => {
  assert.equal(filterSettingsEntries(entries, '', { onlyLocal: true }).matched.length, 2);
  assert.equal(filterSettingsEntries(entries, '', { onlyChanged: true }).matched.length, 4);
});

test('правила WIP и completed сужают список', () => {
  assert.equal(isWipEntry(entries[2]), true);
  assert.equal(isCompletedEntry(entries[4]), true);
  assert.equal(filterSettingsEntries(entries, '', { wipOnly: true }).matched.length, 1);
  assert.equal(filterSettingsEntries(entries, '', { completedOnly: true }).matched.length, 1);
  assert.match(filterSettingsEntries(entries, '', { wipOnly: true }).description, /WIP/);
});

test('фильтры распознают русские названия лимитов и выполненных карточек', () => {
  const wipEntries = [
    { key: 'option-one', label: 'Лимит активных карточек', scope: 'global' },
    { key: 'option-two', label: 'Максимальное число карточек', scope: 'global' },
  ];
  const completedEntries = [
    { key: 'option-three', label: 'Завершённая карточка', scope: 'global' },
    { key: 'option-four', label: 'Завершенная карточка', scope: 'global' },
    { key: 'option-five', label: 'Выполненные задачи', scope: 'global' },
    { key: 'option-six', label: 'Архив задач', scope: 'global' },
  ];
  const allEntries = [...wipEntries, ...completedEntries];

  assert.deepEqual(
    filterSettingsEntries(allEntries, '', { wipOnly: true }).matched.map((entry) => entry.key),
    ['option-one', 'option-two']
  );
  assert.deepEqual(
    filterSettingsEntries(allEntries, '', { completedOnly: true }).matched.map((entry) => entry.key),
    ['option-three', 'option-four', 'option-five', 'option-six']
  );
});

test('поиск находит идентификатор настройки при локализованной подписи', () => {
  const entry = {
    key: 'max-archive-size',
    label: 'Максимальный размер архива',
    scope: 'global',
  };

  assert.equal(matchesSettingsQuery(entry, 'max-archive-size'), true);
});

test('WIP-лимит нормализуется и не принимает мусор', () => {
  assert.equal(normalizeWipLimit(5), 5);
  assert.equal(normalizeWipLimit('7'), 7);
  assert.equal(normalizeWipLimit(-1, null), null);
  assert.equal(normalizeWipLimit('abc', null), null);
  assert.equal(normalizeWipLimit(2000), 999);
});

test('опциональные правила WIP/completed по умолчанию выключены', () => {
  assert.deepEqual(normalizeWipCompletedRules(undefined), { wipLimit: null, completedArchiveLimit: null });
  assert.equal(describeWipCompletedRules(normalizeWipCompletedRules({})), 'правила выключены');
  assert.equal(
    describeWipCompletedRules(normalizeWipCompletedRules({ wipLimit: 3, completedArchiveLimit: 100 })),
    'WIP: 3, архив завершённых: 100'
  );
});
