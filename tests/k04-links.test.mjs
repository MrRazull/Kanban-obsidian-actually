import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isResolvableNoteTarget, safeDecodePath, splitLinkTarget } from './.build/linkTargets.js';

test('R17: обычная заметка .md разбирается в путь', () => {
  assert.deepEqual(splitLinkTarget('Материалы.md'), {
    raw: 'Материалы.md',
    path: 'Материалы.md',
    heading: '',
    blockId: '',
    alias: '',
    isMarkdown: true,
  });
});

test('R18: .md с заголовком сохраняет fragment отдельно от пути', () => {
  const target = splitLinkTarget('Материалы.md#Итоги 2026');

  assert.equal(target.path, 'Материалы.md');
  assert.equal(target.heading, 'Итоги 2026');
  assert.equal(target.isMarkdown, true);
});

test('R18: .md с block-id в fragment и через ^', () => {
  assert.equal(splitLinkTarget('Материалы.md#^block-1').blockId, 'block-1');
  assert.equal(splitLinkTarget('Материалы.md#^block-1').heading, '');
  assert.equal(splitLinkTarget('Материалы.md^block-2').blockId, 'block-2');
  assert.equal(splitLinkTarget('Материалы.md^block-2').path, 'Материалы.md');
});

test('R19: alias отделяется, путь остаётся чистым', () => {
  const target = splitLinkTarget('Материалы.md#Раздел|красивый текст');

  assert.equal(target.path, 'Материалы.md');
  assert.equal(target.heading, 'Раздел');
  assert.equal(target.alias, 'красивый текст');
});

test('R19: Unicode, пробелы и percent-encoding декодируются безопасно', () => {
  assert.equal(splitLinkTarget('Папка/Материалы%20за%20год.md').path, 'Папка/Материалы за год.md');
  assert.equal(splitLinkTarget('Папка/Итоги%2F2026.md').path, 'Папка/Итоги/2026.md');
  assert.equal(safeDecodePath('битый%код'), 'битый%код');
  assert.equal(safeDecodePath('100%25 готово.md'), '100% готово.md');
});

test('R19: внешние ссылки и пустые цели не считаются заметками', () => {
  assert.equal(splitLinkTarget('https://example.com/a.md'), null);
  assert.equal(splitLinkTarget('mailto:a@b.c'), null);
  assert.equal(splitLinkTarget('   '), null);
  assert.equal(splitLinkTarget(''), null);
  assert.equal(splitLinkTarget('#Только заголовок'), null);
});

test('R17: изображения и заметки без расширения', () => {
  assert.equal(splitLinkTarget('Рисунки/Схема.png').isMarkdown, false);
  assert.equal(isResolvableNoteTarget(splitLinkTarget('Материалы.md')), true);
  assert.equal(isResolvableNoteTarget(splitLinkTarget('Материалы')), true);
  assert.equal(isResolvableNoteTarget(splitLinkTarget('Рисунки/Схема.png')), false);
  assert.equal(isResolvableNoteTarget(splitLinkTarget('https://example.com')), false);
});
