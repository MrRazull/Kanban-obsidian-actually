/** B6.3: пользовательские пресеты структуры доски (чистые функции). */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describePreset,
  findPresetById,
  formatPresetLine,
  formatPresetsText,
  makePresetId,
  maxPresetLanes,
  normalizeBoardStructurePreset,
  normalizeBoardStructurePresets,
  normalizeLaneTitle,
  normalizeLaneTitles,
  normalizePresetFolder,
  parsePresetLine,
  parsePresetsText,
  renderBoardContent,
  resolveBoardFolder,
  slugifyPresetName,
} from './.build/boardStructurePresets.js';

const frontmatter = '---\nkanban-plugin: board\n---\n';

test('дорожки нормализуются: пробелы, решётки, пустые значения', () => {
  assert.deepEqual(normalizeLaneTitles(['  В работе  ', '# Готово', '', '   ', 'В работе']), [
    'В работе',
    'Готово',
  ]);
  assert.equal(normalizeLaneTitle('##  Бэклог   задач '), 'Бэклог задач');
});

test('число дорожек и длина названия ограничены', () => {
  const many = Array.from({ length: 40 }, (_, index) => `Дорожка ${index}`);
  assert.equal(normalizeLaneTitles(many).length, maxPresetLanes);

  const long = normalizeLaneTitle('x'.repeat(500));
  assert.ok(long.length <= 80);
});

test('пустой пресет без имени или дорожек отбрасывается', () => {
  assert.equal(normalizeBoardStructurePreset(null), null);
  assert.equal(normalizeBoardStructurePreset({ name: '', lanes: ['A'] }), null);
  assert.equal(normalizeBoardStructurePreset({ name: 'Мой', lanes: [] }), null);
  assert.equal(normalizeBoardStructurePreset({ name: 'Мой', lanes: ['Effective Board'] }).name, 'Мой');
});

test('id пресета стабилен и уникален', () => {
  assert.equal(makePresetId('Мой процесс'), 'мой-процесс');
  assert.equal(makePresetId('Мой процесс', ['мой-процесс']), 'мой-процесс-2');
  assert.equal(makePresetId('Мой процесс', ['мой-процесс', 'мой-процесс-2']), 'мой-процесс-3');
  assert.equal(slugifyPresetName(' !!! '), 'preset');
});

test('пустой список пресетов и мусор дают пустой массив', () => {
  assert.deepEqual(normalizeBoardStructurePresets(null), []);
  assert.deepEqual(normalizeBoardStructurePresets('nope'), []);
  assert.deepEqual(normalizeBoardStructurePresets([null, {}, { name: 'A' }]), []);
});

test('список пресетов чистится от дублей по имени', () => {
  const presets = normalizeBoardStructurePresets([
    { name: 'Работа', lanes: ['Бэклог', 'Готово'] },
    { name: 'Работа', lanes: ['Другое'] },
    { name: 'Дом', lanes: ['Надо', 'Сделано'] },
  ]);

  assert.equal(presets.length, 2);
  assert.deepEqual(
    presets.map((preset) => preset.name),
    ['Работа', 'Дом']
  );
});

test('id и папка сохраняются в пресете, пустые — не сохраняются', () => {
  const withFolder = normalizeBoardStructurePreset({
    id: 'my-work',
    name: 'Работа',
    lanes: ['Бэклог', 'Готово'],
    folder: '/Проекты/Работа/',
  });

  assert.equal(withFolder.id, 'my-work');
  assert.equal(withFolder.folder, 'Проекты/Работа');

  const withoutFolder = normalizeBoardStructurePreset({ name: 'Дом', lanes: ['Надо'] });
  assert.equal('folder' in withoutFolder, false);
  assert.equal('template' in withoutFolder, false);
});

test('строки редактора пресетов парсятся и форматируются', () => {
  assert.deepEqual(parsePresetLine('Работа = Бэклог | В работе| Готово'), {
    name: 'Работа',
    lanes: ['Бэклог', 'В работе', 'Готово'],
  });
  assert.equal(parsePresetLine('просто текст'), null);
  assert.equal(parsePresetLine('= Без имени'), null);
  assert.equal(parsePresetLine('# комментарий = A | B'), null);

  const text = 'Работа = Бэклог | Готово\nДом = Надо | Сделано';
  const presets = parsePresetsText(text);
  assert.equal(presets.length, 2);
  assert.equal(formatPresetLine(presets[0]), 'Работа = Бэклог | Готово');
  assert.equal(formatPresetsText(presets).split('\n').length, 2);
});

test('содержимое доски: frontmatter, контекст, дорожки', () => {
  const content = renderBoardContent({
    frontmatter,
    lanes: ['Бэклог', 'Готово'],
    contextTemplate: 'Проект: X',
  });

  assert.ok(content.startsWith(frontmatter));
  assert.ok(content.includes('Проект: X'));
  assert.ok(content.includes('## Бэклог'));
  assert.ok(content.includes('## Готово'));

  const noTemplate = renderBoardContent({ frontmatter, lanes: ['Одна'] });
  assert.equal(noTemplate.includes('## Одна'), true);
  assert.equal(noTemplate.includes('\n\n\n'), false);
});

test('содержимое доски детерминировано для одинакового пресета', () => {
  const first = renderBoardContent({ frontmatter, lanes: ['A', 'B'] });
  const second = renderBoardContent({ frontmatter, lanes: ['A', 'B'] });
  assert.equal(first, second);
});

test('папка: пресет важнее общей настройки, мусор не ломает путь', () => {
  assert.equal(resolveBoardFolder({ folder: 'Проекты/X' }, 'По умолчанию'), 'Проекты/X');
  assert.equal(resolveBoardFolder({}, 'По умолчанию'), 'По умолчанию');
  assert.equal(resolveBoardFolder(null, 'a//b/'), 'a/b');
  assert.equal(normalizePresetFolder(' C:\\Vault\\Папка '), 'C:/Vault/Папка');
});

test('поиск пресета по id и описание', () => {
  const presets = normalizeBoardStructurePresets([{ name: 'Работа', lanes: ['A', 'B'] }]);
  assert.equal(findPresetById(presets, 'работа').name, 'Работа');
  assert.equal(findPresetById(presets, 'нет-такого'), null);
  assert.equal(describePreset(presets[0]), 'Работа — A / B');
});
