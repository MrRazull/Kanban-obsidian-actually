/**
 * F1/F2 — проверки привязки карточки и датированного блока (unit).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  appendLinkToCardTitle,
  buildHeadingLink,
  cardHasLink,
  escapeHeadingForLink,
  findFirstInternalLink,
} from './.build/cardLinks.js';
import {
  appendDatedBlock,
  chooseDateHeadingLevel,
  isEndInsideOpenCodeOrComment,
  makeUniqueHeading,
  parseHeadings,
} from './.build/noteBlocks.js';

// ---------- F1 ----------

test('F1: finds first internal link, ignoring embeds', () => {
  assert.deepEqual(findFirstInternalLink('Задача ![[картинка.png]] [[Заметка#Раздел|алиас]]'), {
    target: 'Заметка',
    subpath: 'Раздел',
    raw: '[[Заметка#Раздел|алиас]]',
  });
  assert.equal(findFirstInternalLink('без ссылки'), null);
});

test('F1: source provenance is not treated as a regular card link', () => {
  const title = 'Task\n[kanban-source:: [[Notes/Origin#^task-1]]]\n[[Notes/Related]]';

  assert.deepEqual(findFirstInternalLink(title), {
    target: 'Notes/Related',
    subpath: undefined,
    raw: '[[Notes/Related]]',
  });
  assert.equal(cardHasLink(title, 'Notes/Origin'), false);
  assert.equal(cardHasLink(title, 'Notes/Related'), true);
});

test('F1: appends link to the first line only and is idempotent', () => {
  const title = 'Задача\nвторая строка';

  const once = appendLinkToCardTitle(title, '[[Заметка]]');

  assert.equal(once, 'Задача [[Заметка]]\nвторая строка');
  assert.equal(cardHasLink(once, 'Заметка'), true);
  assert.equal(cardHasLink(once, 'Заметка.md'), true);
  assert.equal(appendLinkToCardTitle(once, '[[Заметка]]'), null);
  assert.equal(appendLinkToCardTitle(title, ''), null);
});

test('F1: inserts outside code, embeds, and comments while preserving original spacing', () => {
  const title = 'Task\t  `#code 🛫` ![[Embed#fake 🛫]] %% #comment %%\t #real  ';
  const inserted = 'Task\t  `#code 🛫` ![[Embed#fake 🛫]] %% #comment %% [[New note]]\t #real  ';

  const result = appendLinkToCardTitle(title, '[[New note]]');

  assert.equal(result, inserted);
  assert.equal(result.replace(' [[New note]]', ''), title);
});

test('F1: code markers do not become task metadata and an open comment remains untouched', () => {
  const codeOnly = 'Task `#inside 🛫`\t  ';
  const openComment = 'Task %% #inside';

  assert.equal(
    appendLinkToCardTitle(codeOnly, '[[New note]]'),
    'Task `#inside 🛫` [[New note]]\t  '
  );
  assert.equal(
    appendLinkToCardTitle(openComment, '[[New note]]'),
    'Task [[New note]] %% #inside'
  );
});

test('F1: same note with different section is still one link', () => {
  assert.equal(cardHasLink('Задача [[Заметка#A]]', 'Заметка'), true);
  assert.equal(cardHasLink('Задача [[Другая]]', 'Заметка'), false);
});

test('F1: heading links escape separators', () => {
  assert.equal(escapeHeadingForLink('План | 2026 #1'), 'План \\| 2026 \\#1');
  assert.equal(buildHeadingLink('10 Тест/Заметка.md', 'Раздел'), '[[10 Тест/Заметка.md#Раздел]]');
  assert.equal(buildHeadingLink('Заметка', undefined), '[[Заметка]]');
});

// ---------- F2 ----------

const journal = ['# 1х1 — Тестовый коллега', '', '## 2026-10-20', '', '- пункт', ''].join('\n');

test('F2: parses headings outside frontmatter, code and comments', () => {
  const md = [
    '---',
    'tags: [x]',
    '---',
    '# H1',
    '```',
    '## не заголовок',
    '```',
    '%%',
    '## тоже нет',
    '%%',
    '## 2026-11-03',
  ].join('\n');

  assert.deepEqual(
    parseHeadings(md).map((h) => `${h.level}:${h.text}`),
    ['1:H1', '2:2026-11-03']
  );
});

test('F2: heading level follows the last stable dated heading, default H2', () => {
  assert.equal(chooseDateHeadingLevel(parseHeadings(journal)), 2);
  assert.equal(
    chooseDateHeadingLevel(parseHeadings('### 2026-11-03\n\n- пункт\n')),
    3
  );
  assert.equal(chooseDateHeadingLevel([]), 2);
});

test('F2: appends a dated block at the end without touching history', () => {
  const result = appendDatedBlock({ markdown: journal, dateLabel: '2026-11-15', timeLabel: '10:30' });

  assert.equal(result.ok, true);
  assert.equal(result.heading, '2026-11-15');
  assert.equal(result.headingLevel, 2);
  assert.ok(result.markdown.startsWith(journal.trimEnd()));
  assert.ok(result.markdown.endsWith('## 2026-11-15\n\n\n'));
  // блок не добавляет повторный YAML/H1 и пустых checkbox
  const count = (text, re) => (text.match(re) || []).length;

  assert.equal(count(result.markdown, /^---$/gm), count(journal, /^---$/gm));
  assert.equal(count(result.markdown, /^# /gm), count(journal, /^# /gm));
  assert.equal(result.markdown.includes('- [ ]'), false);
});

test('F2: duplicate date gets a time suffix and keeps the old heading', () => {
  const first = appendDatedBlock({ markdown: journal, dateLabel: '2026-11-15', timeLabel: '10:30' });
  const second = appendDatedBlock({
    markdown: first.markdown,
    dateLabel: '2026-11-15',
    timeLabel: '10:30',
  });

  assert.ok(second.markdown.includes('## 2026-11-15\n'));
  assert.equal(second.heading, '2026-11-15 10:30');
  assert.equal(makeUniqueHeading('2026-11-15', '10:30', ['2026-11-15']), '2026-11-15 10:30');
  assert.equal(
    makeUniqueHeading('2026-11-15', '10:30', ['2026-11-15', '2026-11-15 10:30']),
    '2026-11-15 10:30 (2)'
  );
});

test('F2: respects CRLF files', () => {
  const crlf = journal.replace(/\n/g, '\r\n');
  const result = appendDatedBlock({ markdown: crlf, dateLabel: '2026-11-15', timeLabel: '11:00' });

  assert.ok(result.markdown.includes('\r\n## 2026-11-15\r\n'));
  assert.equal(result.markdown.includes('\n\n\n'), false);
});

test('F2: appending preserves the exact existing note including trailing blank lines', () => {
  const markdown = '# Journal\r\n\r\n## 2026-11-24\r\n\r\n\r\n\r\n';
  const result = appendDatedBlock({ markdown, dateLabel: '2026-11-24', timeLabel: '18:10' });
  assert.equal(result.ok, true);
  assert.equal(result.markdown.slice(0, markdown.length), markdown);
  assert.ok(result.markdown.slice(markdown.length).startsWith('## 2026-11-24 18:10\r\n'));
});

test('F2: refuses to append when the file ends inside code or comment', () => {
  assert.equal(isEndInsideOpenCodeOrComment(journal), false);
  assert.equal(isEndInsideOpenCodeOrComment('```\nкод без закрытия'), true);
  assert.equal(isEndInsideOpenCodeOrComment('текст\n%% комментарий'), true);

  const fence = appendDatedBlock({
    markdown: 'текст\n```\nкод',
    dateLabel: '2026-11-15',
    timeLabel: '12:00',
  });

  assert.equal(fence.ok, false);
  assert.equal(fence.error, 'end-inside-code-or-comment');
});

test('F2: empty file gets a block without leading blank lines', () => {
  const result = appendDatedBlock({ markdown: '', dateLabel: '2026-11-15', timeLabel: '09:00' });

  assert.equal(result.ok, true);
  assert.equal(result.markdown, '## 2026-11-15\n\n\n');
});

test('F2: first item text is added as a plain bullet, not a checkbox', () => {
  const result = appendDatedBlock({
    markdown: journal,
    dateLabel: '2026-11-15',
    timeLabel: '09:15',
    firstItemText: 'Проверить договорённости',
  });

  assert.ok(result.markdown.includes('- Проверить договорённости'));
  assert.equal(result.markdown.includes('- [ ]'), false);
});
