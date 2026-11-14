import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findItemLocation } from './.build/boardLookup.js';
import {
  MAX_NOTE_NAME_LENGTH,
  makeAvailableNotePath,
  sanitizeNoteTitle,
} from './.build/notePaths.js';
import {
  hasTemplaterSyntax,
  renderTemplateVariables,
} from './.build/templateVariables.js';

const fixedContext = {
  title: 'Тестовая заметка',
  formatDate: (format) => `DATE(${format})`,
  formatTime: (format) => `TIME(${format})`,
  defaultDateFormat: 'YYYY-MM-DD',
  defaultTimeFormat: 'HH:mm',
};

// ---------- K01 / template variables ----------

test('renders title, date and time with default formats', () => {
  const content = ['# {{title}}', '{{date}} {{time}}'].join('\n');

  assert.equal(
    renderTemplateVariables(content, fixedContext),
    '# Тестовая заметка\nDATE(YYYY-MM-DD) TIME(HH:mm)'
  );
});

test('honours explicit formats and keeps unknown placeholders untouched', () => {
  const content = [
    '{{date:DD.MM.YYYY}}',
    '{{time:HH-mm}}',
    '{{query.file.path}}',
    '{{cursor}}',
    '{{date-unknown}}',
  ].join('|');

  assert.equal(
    renderTemplateVariables(content, fixedContext),
    'DATE(DD.MM.YYYY)|TIME(HH-mm)|{{query.file.path}}|{{cursor}}|{{date-unknown}}'
  );
});

test('detects templater syntax before any write', () => {
  assert.equal(hasTemplaterSyntax('<% tp.date.now() %>'), true);
  assert.equal(hasTemplaterSyntax('{{title}} plain template'), false);
});

test('empty template renders to empty string', () => {
  assert.equal(renderTemplateVariables('', fixedContext), '');
});

// ---------- K01 / note names ----------

test('sanitizes links, tags and filesystem-illegal characters', () => {
  assert.equal(
    sanitizeNoteTitle('Обсудить [[Заметка|алиас]] и #тег: план/итог?'),
    'Обсудить Заметка и тег план итог'
  );
});

test('rejects empty titles and strips trailing dots/spaces', () => {
  assert.equal(sanitizeNoteTitle('   '), '');
  assert.equal(sanitizeNoteTitle('Название...'), 'Название');
  assert.equal(sanitizeNoteTitle('Название . . '), 'Название');
});

test('prefixes Windows reserved device names', () => {
  assert.equal(sanitizeNoteTitle('CON'), '_CON');
  assert.equal(sanitizeNoteTitle('lpt1'), '_lpt1');
  assert.equal(sanitizeNoteTitle('CONFER'), 'CONFER');
});

test('does not split an emoji surrogate pair when truncating', () => {
  const long = '😀'.repeat(MAX_NOTE_NAME_LENGTH);
  const sanitized = sanitizeNoteTitle(long);

  assert.ok(sanitized.length <= MAX_NOTE_NAME_LENGTH);
  // Ни одного одиночного surrogate: строка должна остаться валидной.
  assert.equal(sanitized, Array.from(sanitized).join(''));
});

test('picks a free path and adds a numeric suffix on collision', () => {
  const existing = new Set(['Папка/Карточка.md', 'Папка/Карточка 2.md']);

  const path = makeAvailableNotePath({ exists: (p) => existing.has(p) }, 'Папка', 'Карточка');

  assert.equal(path, 'Папка/Карточка 3.md');
});

test('never overwrites an existing file and respects the root folder', () => {
  const existing = new Set(['Карточка.md']);

  assert.equal(
    makeAvailableNotePath({ exists: (p) => existing.has(p) }, '', 'Карточка'),
    'Карточка 2.md'
  );
  assert.equal(
    makeAvailableNotePath({ exists: () => true }, 'Папка', 'Карточка', '.md', 3),
    null
  );
  assert.equal(makeAvailableNotePath({ exists: () => false }, 'Папка', '   '), null);
});

// ---------- K01 / board lookup ----------

const board = {
  children: [
    {
      children: [
        { id: 'a', children: [] },
        {
          id: 'b',
          children: [
            { id: 'b-1', children: [] },
            { id: 'b-2', children: [] },
          ],
        },
        { id: 'c', children: [] },
      ],
    },
    { children: [{ id: 'd', children: [] }] },
  ],
};

test('finds a top-level card with its current path', () => {
  assert.deepEqual(findItemLocation(board, 'b'), {
    item: board.children[0].children[1],
    path: [0, 1],
  });
});

test('finds a nested card with its current path', () => {
  assert.deepEqual(findItemLocation(board, 'b-2'), {
    item: board.children[0].children[1].children[1],
    path: [0, 1, 1],
  });
});

test('finds a card in a later lane and reports missing ids as null', () => {
  assert.deepEqual(findItemLocation(board, 'd').path, [1, 0]);
  assert.equal(findItemLocation(board, 'missing'), null);
  assert.equal(findItemLocation(board, ''), null);
});
