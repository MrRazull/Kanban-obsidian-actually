/**
 * W2 поток C — чистые тесты отображения (без DOM).
 *
 * Проверяют контракт `design/W2-CONTRACT.md` §2 потока C:
 *   * разбор и переключение вложенных подзадач (текст карточки байт в байт);
 *   * группировка swim lanes (порядок и текст не меняются);
 *   * фокус-режим (активные колонки, свёрнутые/скрытые, плашка);
 *   * счётчик просрочки (порог, выполненные не считаются).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  describeSubtasks,
  findCurrentSubtask,
  findEntityPathById,
  formatSubtaskIndicator,
  isSubtaskDone,
  normalizeSubtaskDisplay,
  parseSubtasks,
  renderSubtaskMarkdown,
  summarizeSubtasks,
  toggleSubtaskLine,
} from './.build/subtasks.js';
import {
  describeSwimlaneCard,
  getAssignee,
  getPriorityLevel,
  groupCardsBySwimlane,
  normalizeSwimlaneMode,
} from './.build/swimlanes.js';
import {
  computeFocusVisibility,
  countOverdueCards,
  focusBannerText,
  formatOverdueLabel,
  isActiveCard,
  isOverdue,
  normalizeFocusMode,
  normalizeOverdueThreshold,
} from './.build/laneVisibility.js';

const iso = (year, month, day) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

// ---------- подзадачи: разбор ----------

test('parses nested checkboxes with indexes in render order', () => {
  const title = ['Основная мысль', '- [ ] первая', '\t- [x] вторая', '  * [X] третья'].join('\n');

  const lines = parseSubtasks(title);

  assert.equal(lines.length, 3);
  assert.deepEqual(
    lines.map((l) => [l.checkboxIndex, l.lineIndex, l.bullet, l.checkChar]),
    [
      [0, 1, '-', ' '],
      [1, 2, '-', 'x'],
      [2, 3, '*', 'X'],
    ]
  );
  assert.equal(lines[1].text, ' вторая');
});

test('parses CRLF card and keeps line endings untouched', () => {
  const title = 'Мысль\r\n- [ ] a\r\n- [x] b\r\n';
  const lines = parseSubtasks(title);

  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, ' a');
  assert.equal(lines[1].checkChar, 'x');
});

test('ignores non-checkbox lines and blockquote prefixes', () => {
  const title = '> - [ ] внутри цитаты\nобычный текст\n- [ ] обычный пункт';
  const lines = parseSubtasks(title);

  assert.equal(lines.length, 2);
  assert.equal(lines[0].indent, '> ');
  assert.equal(lines[1].checkboxIndex, 1);
});

test('summary counts done/open and indicator is read-only text', () => {
  const { lines, summary, indicator } = describeSubtasks('- [x] a\n- [ ] b\n- [-] c');

  assert.deepEqual(summary, { total: 3, done: 2, open: 1 });
  assert.equal(indicator, '2/3');
  assert.equal(lines.length, 3);
  assert.equal(isSubtaskDone(' '), false);
  assert.equal(isSubtaskDone('x'), true);
  assert.equal(formatSubtaskIndicator({ total: 0, done: 0, open: 0 }), '');
});

// ---------- подзадачи: интерактив меняет только строку чекбокса ----------

test('toggle changes exactly one character (LF)', () => {
  const title = 'Заголовок карточки\n- [ ] первая\n- [ ] вторая';
  const next = toggleSubtaskLine(title, 1, 'x');

  assert.notEqual(next, null);
  assert.equal(next, 'Заголовок карточки\n- [ ] первая\n- [x] вторая');
  assert.equal(next.length, title.length);
  assert.equal(Buffer.from(next).length, Buffer.from(title).length);
});

test('toggle keeps CRLF byte-for-byte and only flips the checkbox char', () => {
  const title =
    'Мысль с 😀 эмодзи\r\n- [ ] alpha   \r\n  - [ ] beta\r\n\r\nхвост без перевода строки';
  const next = toggleSubtaskLine(title, 1, 'x');

  assert.notEqual(next, null);
  const original = Buffer.from(title, 'utf8');
  const updated = Buffer.from(next, 'utf8');

  assert.equal(updated.length, original.length);

  let diff = 0;
  for (let i = 0; i < original.length; i += 1) {
    if (original[i] !== updated[i]) diff += 1;
  }

  assert.equal(diff, 1, 'разрешено ровно одно изменённое место');
  assert.ok(next.includes('\r\n'), 'CRLF сохранён');
  assert.ok(next.endsWith('хвост без перевода строки'));
  assert.ok(next.includes('- [ ] alpha   \r\n  - [x] beta\r\n'));
});

test('toggle returns null when the checkbox is missing or the char is the same', () => {
  const title = 'одна строка\n- [ ] задача';

  assert.equal(toggleSubtaskLine(title, 1, 'x'), null);
  assert.equal(toggleSubtaskLine(title, -1, 'x'), null);
  assert.equal(toggleSubtaskLine(title, 0, ' '), null);
});

test('toggling back restores the original bytes', () => {
  const title = 'a\r\n- [ ] one\r\n- [ ] two\r\nb';
  const checked = toggleSubtaskLine(title, 0, 'x');
  const restored = toggleSubtaskLine(checked, 0, ' ');

  assert.equal(restored, title);
  assert.equal(Buffer.from(restored, 'utf8').compare(Buffer.from(title, 'utf8')), 0);
});

test('subtask-display defaults to all false and tolerates garbage', () => {
  assert.deepEqual(normalizeSubtaskDisplay(undefined), {
    indicator: false,
    cardCheckbox: false,
    subtaskText: false,
    subtaskCheckbox: false,
  });
  assert.deepEqual(normalizeSubtaskDisplay('yes'), {
    indicator: false,
    cardCheckbox: false,
    subtaskText: false,
    subtaskCheckbox: false,
  });
  assert.deepEqual(normalizeSubtaskDisplay({ indicator: true, subtaskCheckbox: 1 }), {
    indicator: true,
    cardCheckbox: false,
    subtaskText: false,
    subtaskCheckbox: false,
  });
});

test('subtask text and checkbox modes render independently without changing source', () => {
  const source = 'Card\r\n- [ ] first\r\n  - [x] second\r\n```md\r\n- [ ] example\r\n```';
  const off = renderSubtaskMarkdown(source, normalizeSubtaskDisplay(undefined));
  const textOnly = renderSubtaskMarkdown(source, normalizeSubtaskDisplay({ subtaskText: true }));
  const checkboxOnly = renderSubtaskMarkdown(source, normalizeSubtaskDisplay({ subtaskCheckbox: true }));
  const both = renderSubtaskMarkdown(source, normalizeSubtaskDisplay({ subtaskText: true, subtaskCheckbox: true }));

  assert.equal(off, 'Card\r\n```md\r\n- [ ] example\r\n```');
  assert.equal(textOnly, 'Card\r\n- first\r\n  - second\r\n```md\r\n- [ ] example\r\n```');
  assert.equal(checkboxOnly, 'Card\r\n- [ ] \r\n  - [x] \r\n```md\r\n- [ ] example\r\n```');
  assert.equal(both, source);
  assert.equal(source.includes('first'), true, 'rendering must not mutate the source string');
});

test('subtask actions resolve the current card ID and ignore a disappeared ID', () => {
  const board = {
    id: 'board',
    children: [
      { id: 'lane-a', children: [{ id: 'card-a' }] },
      { id: 'lane-b', children: [{ id: 'card-b' }] },
    ],
  };

  assert.deepEqual(findEntityPathById(board, 'card-b'), [1, 0]);
  assert.equal(findEntityPathById(board, 'missing'), null);
  assert.equal(findCurrentSubtask(board, 'missing', '- [ ] old', 0), null);
});

test('subtask actions follow a moved ID and reject stale card text', () => {
  const board = {
    id: 'board',
    children: [
      { id: 'lane-a', children: [] },
      { id: 'lane-b', children: [{ id: 'card', data: { titleRaw: 'Card\n- [ ] task' } }] },
    ],
  };

  const current = findCurrentSubtask(board, 'card', 'Card\n- [ ] task', 0);
  assert.deepEqual(current?.path, [1, 0]);
  assert.equal(current?.checkbox.checkChar, ' ');
  assert.equal(findCurrentSubtask(board, 'card', 'Card\n- [x] stale', 0), null);
});

// ---------- приоритет и swim lanes ----------

test('priority comes from #pN tags and tasks emoji', () => {
  assert.equal(getPriorityLevel('задача #p1'), 1);
  assert.equal(getPriorityLevel('задача #P2 в тексте'), 2);
  assert.equal(getPriorityLevel('', ['#p3']), 3);
  assert.equal(getPriorityLevel('высокий 🔺'), 1);
  assert.equal(getPriorityLevel('повышенный ⏫'), 1);
  assert.equal(getPriorityLevel('средний 🔼'), 2);
  assert.equal(getPriorityLevel('низкий 🔽'), 3);
  assert.equal(getPriorityLevel('самый низкий ⏬'), 3);
  assert.equal(getPriorityLevel('без приоритета'), 0);
});

test('assignee parses 👤 and the assignee:: field', () => {
  assert.equal(getAssignee('позвонить 👤 Иван'), 'Иван');
  assert.equal(getAssignee('дело [assignee:: Мария]'), 'Мария');
  assert.equal(getAssignee('дело assignee:: Петров'), 'Петров');
  assert.equal(getAssignee('дело без ответственного'), null);
});

test('swimlane mode normalizes unknown values to none', () => {
  assert.equal(normalizeSwimlaneMode('tag+date'), 'tag+date');
  assert.equal(normalizeSwimlaneMode('мразь'), 'none');
  assert.equal(normalizeSwimlaneMode(undefined), 'none');
});

test('groups cards by first tag and keeps original order inside groups', () => {
  const cards = [
    { name: 'a', tags: ['#работа'] },
    { name: 'b', tags: [] },
    { name: 'c', tags: ['#дом'] },
    { name: 'd', tags: ['#работа'] },
  ];

  const groups = groupCardsBySwimlane(cards, 'tag', (card) => ({
    titleRaw: card.name,
    tags: card.tags,
  }));

  assert.deepEqual(
    groups.map((group) => [group.label, group.items.map((item) => item.name)]),
    [
      ['#дом', ['c']],
      ['#работа', ['a', 'd']],
      ['Без тега', ['b']],
    ]
  );
});

test('groups by priority in p1 → p3 → none order', () => {
  const cards = [
    { name: 'нет', title: 'просто так' },
    { name: 'низкий', title: 'низкий 🔽' },
    { name: 'высокий', title: 'важно #p1' },
    { name: 'средний', title: 'средне 🔼' },
  ];

  const groups = groupCardsBySwimlane(cards, 'priority', (card) => ({
    titleRaw: card.title,
  }));

  assert.deepEqual(
    groups.map((group) => [group.order, group.items.map((item) => item.name)]),
    [
      [1, ['высокий']],
      [2, ['средний']],
      [3, ['низкий']],
      [4, ['нет']],
    ]
  );
});

test('groups by date, assignee and tag+date with stable keys', () => {
  const cards = [
    { name: 'day1', title: 'a', dateISO: iso(2026, 11, 17), tags: ['#работа'] },
    { name: 'undated', title: 'b', dateISO: null, tags: [] },
    { name: 'day0', title: 'c 👤 Иван', dateISO: iso(2026, 11, 16), tags: ['#дом'] },
  ];

  const byDate = groupCardsBySwimlane(cards, 'date', (card) => ({
    titleRaw: card.title,
    dateISO: card.dateISO,
  }));
  assert.deepEqual(
    byDate.map((group) => group.key),
    ['date:2026-11-16', 'date:2026-11-17', 'date:none']
  );

  const byAssignee = groupCardsBySwimlane(cards, 'assignee', (card) => ({
    titleRaw: card.title,
  }));
  assert.deepEqual(
    byAssignee.map((group) => group.label),
    ['Иван', 'Без ответственного']
  );

  const byTagDate = groupCardsBySwimlane(cards, 'tag+date', (card) => ({
    titleRaw: card.title,
    tags: card.tags,
    dateISO: card.dateISO,
  }));
  assert.equal(byTagDate.length, 3);
  assert.ok(byTagDate.every((group) => group.key.startsWith('tag+date:')));
});

test('mode none returns no groups, and describe returns all-group for none', () => {
  assert.deepEqual(groupCardsBySwimlane([{ x: 1 }], 'none', () => ({ titleRaw: '' })), []);
  assert.deepEqual(describeSwimlaneCard({ titleRaw: 'x' }, 'none'), {
    key: 'all',
    label: '',
    order: 0,
  });
});

// ---------- фокус-режим ----------

const laneOf = (id, cards) => ({ id, cards });

const card = (checked, checkChar, dateISO = null) => ({ checked, checkChar, dateISO });

const focusLanes = [
  laneOf('active', [card(false, ' ', iso(2026, 11, 20))]),
  laneOf('done', [card(true, 'x'), card(true, 'x')]),
  laneOf('empty', []),
];

test('focus off shows everything, nothing collapses', () => {
  const visibility = computeFocusVisibility(focusLanes, 'off');

  assert.equal(visibility.visible.length, 3);
  assert.equal(visibility.collapsed.length, 0);
  assert.equal(visibility.banner, false);
});

test('focus collapse folds only lanes without active cards', () => {
  const visibility = computeFocusVisibility(focusLanes, 'collapse');

  assert.deepEqual(visibility.collapsed, ['done', 'empty']);
  assert.equal(visibility.visible.length, 3);
  assert.equal(visibility.banner, false);
});

test('focus collapse honours a manual expand in memory', () => {
  const visibility = computeFocusVisibility(focusLanes, 'collapse', ['empty']);

  assert.deepEqual(visibility.collapsed, ['done']);
});

test('focus hide hides idle lanes and shows the banner count', () => {
  const visibility = computeFocusVisibility(focusLanes, 'hide');

  assert.deepEqual(visibility.hidden, ['done', 'empty']);
  assert.deepEqual(visibility.visible, ['active']);
  assert.equal(visibility.hiddenCount, 2);
  assert.equal(visibility.banner, true);
  assert.equal(focusBannerText(visibility), 'Показаны 1 из 3 колонок');
});

test('focus hide with showAll restores every lane but keeps the banner', () => {
  const visibility = computeFocusVisibility(focusLanes, 'hide', [], true);

  assert.equal(visibility.visible.length, 3);
  assert.equal(visibility.hiddenCount, 0);
  assert.equal(focusBannerText(visibility), 'Показаны 3 из 3 колонок');
});

test('focus mode and threshold normalize garbage', () => {
  assert.equal(normalizeFocusMode('hide'), 'hide');
  assert.equal(normalizeFocusMode('collapse'), 'collapse');
  assert.equal(normalizeFocusMode('что-то'), 'off');
  assert.equal(normalizeOverdueThreshold('3'), 0);
  assert.equal(normalizeOverdueThreshold(2.9), 2);
  assert.equal(normalizeOverdueThreshold(-5), 0);
});

test('active card means not completed and an empty check char', () => {
  assert.equal(isActiveCard(card(false, ' ')), true);
  assert.equal(isActiveCard(card(true, 'x')), false);
  assert.equal(isActiveCard({ checked: false, checkChar: '-' }), false);
});

// ---------- счётчик просрочки ----------

test('overdue respects the threshold and ignores completed cards', () => {
  const today = iso(2026, 11, 17);
  const cards = [
    card(false, ' ', iso(2026, 11, 16)),
    card(false, ' ', iso(2026, 11, 10)),
    card(false, ' ', iso(2026, 11, 17)),
    card(false, ' ', iso(2026, 11, 18)),
    card(false, ' ', null),
    card(true, 'x', iso(2026, 11, 1)),
  ];

  assert.equal(countOverdueCards(cards, today, 0), 2);
  assert.equal(countOverdueCards(cards, today, 3), 1);
  assert.equal(countOverdueCards(cards, today, 30), 0);
});

test('overdue comparison ignores local time and malformed dates', () => {
  assert.equal(isOverdue(iso(2026, 11, 16), iso(2026, 11, 17), 0), true);
  assert.equal(isOverdue(iso(2026, 11, 17), iso(2026, 11, 17), 0), false);
  assert.equal(isOverdue(iso(2026, 11, 16), iso(2026, 11, 17), 1), false);
  assert.equal(isOverdue('16.11.2026', iso(2026, 11, 17), 0), false);
  assert.equal(isOverdue(null, iso(2026, 11, 17), 0), false);
});

test('overdue label is a plain read-only text', () => {
  assert.equal(formatOverdueLabel(0), 'просрочено 0');
  assert.equal(formatOverdueLabel(3), 'просрочено 3');
});

// ---------- сторож: W2 действительно подключён к рендеру ----------
//
// Чистые модули выше можно реализовать и протестировать, но забыть
// подключить к компонентам. Тогда фича «есть в коде», но у владельца на доске
// её нет. Этот тест падает, если подключение пропадёт.

import { readFileSync } from 'node:fs';

const readSource = (relativePath) =>
  readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');

test('subtasks are wired into card rendering', () => {
  const item = readSource('src/components/Item/Item.tsx');
  const content = readSource('src/components/Item/ItemContent.tsx');

  assert.match(item, /from '\.\/subtasks'/, 'Item.tsx должен импортировать ./subtasks');
  assert.match(item, /describeSubtasks\(/, 'Item.tsx должен звать describeSubtasks');
  assert.match(item, /normalizeSubtaskDisplay\(/, 'Item.tsx должен читать subtask-display');
  assert.match(item, /forceShowCheckbox=\{subtaskDisplay\.cardCheckbox\}/, 'cardCheckbox должен управлять только чекбоксом карточки');
  assert.match(content, /renderSubtaskMarkdown\(item\.data\.title, subtaskDisplay\)/, 'текст и чекбоксы должны независимо управлять телом карточки');
  assert.match(content, /!subtaskDisplay\.subtaskCheckbox/, 'вложенные чекбоксы должны быть read-only, если флаг выключен');
  assert.match(content, /findCurrentSubtask\(/, 'переключение должно разрешать текущую карточку по ID');
  assert.match(content, /boardModifiers\.updateItem\(current\.path, updated\)/, 'изменение должно идти через общий writer');
  assert.match(item, /kanban-w2-subtask-indicator/, 'индикатор подзадач должен иметь свой класс');
});

test('priority colour and swimlanes are wired into rendering', () => {
  const item = readSource('src/components/Item/Item.tsx');
  const lane = readSource('src/components/Lane/Lane.tsx');

  assert.match(item, /getPriorityLevel\(/, 'Item.tsx должен звать getPriorityLevel');
  assert.match(item, /card-color-by-priority/, 'Item.tsx должен читать card-color-by-priority');
  assert.match(item, /kanban-w2-priority-p/, 'класс цвета по приоритету должен быть в разметке');

  assert.match(lane, /groupCardsBySwimlane\(/, 'Lane.tsx должен звать groupCardsBySwimlane');
  assert.match(lane, /swimlane-group-by/, 'Lane.tsx должен читать swimlane-group-by');
  assert.match(lane, /kanban-w2-swimlane-group/, 'группы swim lanes должны иметь свой класс');
  assert.match(lane, /kanban-w2-swimlane-header/, 'заголовки групп должны иметь свой класс');
});

test('focus mode and overdue counter are wired into rendering', () => {
  const kanban = readSource('src/components/Kanban.tsx');
  const header = readSource('src/components/Lane/LaneHeader.tsx');

  assert.match(kanban, /computeFocusVisibility\(/, 'Kanban.tsx должен звать computeFocusVisibility');
  assert.match(kanban, /focus-mode/, 'Kanban.tsx должен читать focus-mode');
  assert.match(kanban, /kanban-w2-focus-banner/, 'плашка фокус-режима должна иметь свой класс');

  assert.match(header, /countOverdueCards\(/, 'LaneHeader.tsx должен звать countOverdueCards');
  assert.match(header, /lane-overdue-counter/, 'LaneHeader.tsx должен читать lane-overdue-counter');
  assert.match(header, /kanban-w2-overdue/, 'счётчик просрочки должен иметь свой класс');
});

test('all W2 view classes are defined in styles.less', () => {
  const styles = readSource('src/styles.less');

  for (const className of [
    'kanban-w2-focus-banner',
    'kanban-w2-overdue',
    'kanban-w2-swimlane-group',
    'kanban-w2-swimlane-header',
    'kanban-w2-subtask-indicator',
    'kanban-w2-priority-p1',
    'kanban-w2-priority-p2',
    'kanban-w2-priority-p3',
  ]) {
    assert.match(styles, new RegExp(`\\.${className}\\b`), `в styles.less нет .${className}`);
  }
});
