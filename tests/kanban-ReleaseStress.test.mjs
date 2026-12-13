import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

import { loadParser } from './task-binding-parser-harness.mjs';

const release = await loadParser(process.cwd());
const {
  setup,
  bindingTitle,
  bindingRef,
  bindingData,
  itemBinding,
  readBoardCardMarkdown,
  TaskBindingIndex,
  parseTaskLine,
  readSourceTasks,
  selectSourceTask,
  applyTaskEdit,
} = release;

const settingsBundle = await build({
  entryPoints: ['src/helpers/settingsSearch.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const settings = await import(
  'data:text/javascript;base64,' +
    Buffer.from(settingsBundle.outputFiles[0].text).toString('base64')
);

const scenarios = [];
function scenario(id, label, run) {
  scenarios.push({ id, label, run });
}

function refFor(id, suffix = 'A') {
  return {
    path: 'Release Stress ' + id + '/Проект Q+' + id + '/Task ' + id + ' ' + suffix + '.md',
    blockId: 'rs-' + id + '-' + suffix,
  };
}

function expectedTitle(ref) {
  return '[kanban-task:: [[' + ref.path.slice(0, -3) + '#^' + ref.blockId + ']]]';
}

function frontmatter(id, eol) {
  return ['---', 'kanban-plugin: board', 'stress-case: "RSTR-' + id + '"', '---', '', ''].join(eol);
}

const eols = ['\n', '\r\n'];
const rowPrefixes = ['- ', '*  ', '+\t', '12. ', '1) ', '  -  ', '   *   ', '5) '];
const wrapperPrefixes = ['- ', '*  ', '+\t', '12. ', '1) ', '5) '];

// 100 source-preserving Markdown parse/serialize scenarios.
for (let i = 0; i < 100; i++) {
  const id = 'MD-' + String(i).padStart(3, '0');
  const eol = eols[i % eols.length];
  const ref = refFor(id);
  const title = expectedTitle(ref);
  const prefix = rowPrefixes[i % rowPrefixes.length];
  const trailing = i % 3 === 0 ? '  ' : '';
  const end = i % 4 === 0 ? '' : eol;
  const suffix =
    i % 5 === 0 ? eol + eol + '<!-- tail-' + id + ' -->' + eol : '';
  const row = prefix + title + trailing;
  const markdown =
    frontmatter(id, eol) +
    '<!-- preface-' + id + ' -->' + eol + eol +
    '## Lane ' + id + eol + eol +
    row + end + suffix;

  scenario(id, 'Markdown source round-trip with authored separators ' + i, () => {
    const parser = setup().parser;
    const board = parser.mdToBoard(markdown);
    assert.equal(board.children.length, 1);
    assert.equal(board.children[0].children.length, 1);
    assert.deepEqual(itemBinding(board.children[0].children[0]), ref);
    assert.equal(parser.boardToMd(board), markdown);
  });
}

// 40 exact moves from a populated lane into an empty lane.
for (let i = 0; i < 40; i++) {
  const id = 'MOVE-' + String(i).padStart(3, '0');
  const eol = eols[i % eols.length];
  const ref = refFor(id);
  const title = expectedTitle(ref);
  const prefix = rowPrefixes[i % rowPrefixes.length];
  const bullet = /^ {0,3}([-+*]|\d+[.)])([ \t]+)$/.exec(prefix);
  assert.ok(bullet, 'fixture bullet is supported');
  const tail = i % 4 === 0 ? '  ' : '';
  const sourceRow = prefix + title + tail;
  const movedRow = '-' + bullet[2] + title + tail;
  const header = frontmatter(id, eol);
  const sourceHeading = '## Source ' + id;
  const targetHeading = '## Target ' + id;
  const markdown =
    header + sourceHeading + eol + eol + sourceRow + eol + eol +
    targetHeading + eol + eol;
  const expected =
    header + sourceHeading + eol + eol + targetHeading + eol + eol +
    movedRow + eol + eol;

  scenario(id, 'move linked wrapper and preserve destination Markdown spacing ' + i, () => {
    const parser = setup().parser;
    const board = parser.mdToBoard(markdown);
    const linked = board.children[0].children[0];
    const moved = {
      ...board,
      children: [
        { ...board.children[0], children: [] },
        { ...board.children[1], children: [linked] },
      ],
    };
    const actual = parser.boardToMd(moved);
    assert.equal(actual, expected);
    const reopened = parser.mdToBoard(actual);
    assert.equal(reopened.children[0].children.length, 0);
    assert.equal(reopened.children[1].children.length, 1);
    assert.deepEqual(itemBinding(reopened.children[1].children[0]), ref);
  });
}

// 20 reference edits that must change only the linked target in the source.
for (let i = 0; i < 20; i++) {
  const id = 'EDITREF-' + String(i).padStart(3, '0');
  const eol = eols[i % eols.length];
  const oldRef = refFor(id, 'Before');
  const newRef = refFor(id + '-next', 'After');
  const oldTitle = expectedTitle(oldRef);
  const newTitle = expectedTitle(newRef);
  const row = rowPrefixes[i % rowPrefixes.length] + oldTitle + (i % 3 === 0 ? '  ' : '');
  const markdown =
    frontmatter(id, eol) + '## Editing ' + id + eol + eol + row + eol;
  const expected = markdown.replace(oldTitle, newTitle);

  scenario(id, 'edit a linked target without changing surrounding bytes ' + i, () => {
    const parser = setup().parser;
    const board = parser.mdToBoard(markdown);
    const original = board.children[0].children[0];
    const changed = parser.updateItemContent(original, newTitle);
    assert.equal(changed.id, original.id);
    assert.deepEqual(itemBinding(changed), newRef);
    const next = {
      ...board,
      children: [{ ...board.children[0], children: [changed] }],
    };
    assert.equal(parser.boardToMd(next), expected);
    assert.deepEqual(itemBinding(parser.mdToBoard(expected).children[0].children[0]), newRef);
  });
}

// 20 archive round trips keep source task references as wrappers, never checkboxes.
for (let i = 0; i < 20; i++) {
  const id = 'ARCHIVE-' + String(i).padStart(3, '0');
  const eol = eols[i % eols.length];
  const ref = refFor(id);
  const title = expectedTitle(ref);
  const row = rowPrefixes[i % rowPrefixes.length] + title;
  const ordinary = '- [x] Local result ' + id + ' ^local-' + i;
  const markdown =
    frontmatter(id, eol) + '## Inbox ' + id + eol + eol +
    row + eol + ordinary + eol + eol;

  scenario(id, 'archive and reopen a linked card beside an ordinary completed card ' + i, () => {
    const parser = setup().parser;
    const board = parser.mdToBoard(markdown);
    const [linked, local] = board.children[0].children;
    const archived = {
      ...board,
      children: [{ ...board.children[0], children: [local] }],
      data: { ...board.data, archive: [linked] },
    };
    const output = parser.boardToMd(archived);
    assert.ok(output.includes('***' + eol + eol + '## Archive' + eol + eol));
    assert.ok(output.includes(title));
    assert.ok(!output.includes('- [ ] ' + title));
    assert.ok(!output.includes('- [x] ' + title));
    const reopened = parser.mdToBoard(output);
    assert.equal(reopened.children[0].children.length, 1);
    assert.equal(reopened.data.archive.length, 1);
    assert.deepEqual(itemBinding(reopened.data.archive[0]), ref);
    assert.equal(reopened.children[0].children[0].data.titleRaw, 'Local result ' + id);
    assert.equal(parser.boardToMd(reopened), output);
  });
}

// 20 authored linked-card wrapper reads and invalidation cases.
for (let i = 0; i < 20; i++) {
  const id = 'WRAPPER-' + String(i).padStart(3, '0');
  const eol = eols[i % eols.length];
  const ref = refFor(id);
  const title = expectedTitle(ref);
  const prefix = wrapperPrefixes[i % wrapperPrefixes.length];
  const row = prefix + title + (i % 3 === 0 ? '  ' : '');
  const markdown =
    frontmatter(id, eol) + '## Raw source ' + id + eol + eol + row + eol;

  scenario(id, 'read exact linked wrapper only while its source snapshot is current ' + i, () => {
    const parser = setup().parser;
    const board = parser.mdToBoard(markdown);
    const item = board.children[0].children[0];
    assert.equal(readBoardCardMarkdown(board, item, markdown), row);
    assert.equal(readBoardCardMarkdown(board, item, markdown + eol), null);
    const changed = parser.updateItemContent(item, expectedTitle(refFor(id + '-changed')));
    assert.equal(readBoardCardMarkdown(board, changed, markdown), null);
  });
}

// 60 linked-target index searches, replacements, and removals.
for (let i = 0; i < 60; i++) {
  const id = 'INDEX-' + String(i).padStart(3, '0');
  const original = refFor(id, 'Task');
  const sibling = { path: original.path, blockId: 'rs-' + id + '-Sibling' };
  const boardA = 'Boards/Release A ' + id + '.md';
  const boardB = 'Boards/Release B ' + id + '.md';
  const index = new TaskBindingIndex();
  const firstText =
    '## Active\n- ' + expectedTitle(original) + '\n- ' + expectedTitle(sibling) +
    '\n- [[' + original.path.slice(0, -3) + '#^' + original.blockId + ']]\n';
  index.update(boardA, firstText);
  index.update(boardB, '1. ' + expectedTitle(original));

  scenario(id, 'index search follows exact board membership across update and removal ' + i, () => {
    assert.deepEqual([...index.targets(original)].sort(), [boardA, boardB].sort());
    assert.deepEqual([...index.ids(original.path)].sort(), [original.blockId, sibling.blockId].sort());
    assert.deepEqual(
      [...index.refs(boardA).keys()].sort(),
      [
        original.path + '\0' + original.blockId,
        sibling.path + '\0' + sibling.blockId,
      ].sort()
    );
    index.update(boardA, '- ' + expectedTitle(sibling));
    assert.deepEqual([...index.targets(original)], [boardB]);
    assert.deepEqual([...index.targets(sibling)], [boardA]);
    assert.deepEqual([...index.ids(original.path)].sort(), [original.blockId, sibling.blockId].sort());
    index.remove(boardB);
    assert.equal(index.targets(original), undefined);
    assert.deepEqual([...index.ids(original.path)], [sibling.blockId]);
    index.update(boardA, 'plain text without a linked card');
    assert.equal(index.refs(boardA), undefined);
    assert.equal(index.ids(original.path), undefined);
  });
}

// 60 linked-source task parse/search/edit scenarios over varied line grammar and EOL.
const taskPrefixes = ['- ', '  * ', '+ ', '8. ', '2) ', '> - ', '> 1. ', '  > + '];
const taskStatuses = [' ', 'x', 'X', '/', '-', '>'];
for (let i = 0; i < 60; i++) {
  const id = 'SOURCE-' + String(i).padStart(3, '0');
  const eol = eols[i % eols.length];
  const prefix = taskPrefixes[i % taskPrefixes.length];
  const status = taskStatuses[i % taskStatuses.length];
  const blockId = 'rs-source-' + i + '-K';
  const title = [
    'Unicode задача ' + i,
    'Сверить **release** ' + i,
    'Link [[Folder/Note ' + i + ']]',
    'Tag #group-' + i,
    'Due 📅 2026-12-' + String((i % 28) + 1).padStart(2, '0'),
  ][i % 5];
  const line = prefix + '[' + status + '] ' + title + ' ^' + blockId;
  const expectedTask = { line, number: 1, status, title, blockId };
  const text = 'Preamble ' + id + eol + line + eol + 'Footer ' + id + eol;
  const editedLine = prefix + '[x] Revised ' + id + ' ✅ ^' + blockId;
  const editedText = text.replace(line, editedLine);

  scenario(id, 'parse, find, select, and safely edit source task ' + i, () => {
    assert.deepEqual(parseTaskLine(line, 1), expectedTask);
    const found = readSourceTasks(text, new Set([blockId]));
    assert.deepEqual(found.get(blockId), expectedTask);
    assert.deepEqual(selectSourceTask(text, line, 1), expectedTask);
    assert.equal(applyTaskEdit(text, expectedTask, editedLine), editedText);
    assert.deepEqual(readSourceTasks(editedText, new Set([blockId])).get(blockId), {
      line: editedLine,
      number: 1,
      status: 'x',
      title: 'Revised ' + id + ' ✅',
      blockId,
    });
  });
}

// 20 valid Unicode/space references and 20 invalid path boundary cases.
for (let i = 0; i < 20; i++) {
  const id = 'REFVALID-' + String(i).padStart(3, '0');
  const ref = {
    path: 'Команда ' + i + '/R&D/Quarter 4 - café ' + i + ' 🎯.md',
    blockId: 'rs-' + i + '-ValidZ',
  };
  const raw = expectedTitle(ref);

  scenario(id, 'canonical linked reference round-trip and wrapper data ' + i, () => {
    assert.equal(bindingTitle(ref), raw);
    assert.deepEqual(bindingRef(raw), ref);
    const data = bindingData(ref);
    assert.equal(data.taskBinding, true);
    assert.equal(data.titleRaw, raw);
    assert.equal(data.title, raw);
    assert.equal(data.checked, false);
    assert.equal(data.checkChar, ' ');
    assert.deepEqual(data.metadata.tags, []);
    assert.deepEqual(itemBinding({ id, children: [], data }), ref);
    assert.equal(itemBinding({ id, children: [], data: { ...data, taskBinding: false } }), null);
  });
}

const invalidTargets = [
  (i) => '../Folder-' + i,
  (i) => '/Root-' + i,
  (i) => 'Folder//Task-' + i,
  (i) => 'Folder/./Task-' + i,
  (i) => 'Folder/../Task-' + i,
  (i) => ' Folder/Task-' + i,
  (i) => 'Folder/Task-' + i + ' ',
  (i) => 'Folder/Task\\Name-' + i,
  (i) => 'Folder/Task#' + i,
  (i) => 'Folder/Task|' + i,
  (i) => 'Folder/Task:' + i,
  (i) => 'Folder/Task\n' + i,
  (i) => 'Folder/Task\u0001' + i,
  (i) => 'Folder/Task-' + i + '.md',
  (i) => 'Folder/  Task-' + i,
  (i) => 'Folder/Task-' + i + '/ ',
  (i) => 'Folder//Task/' + i,
  (i) => './Folder/Task-' + i,
  (i) => 'Folder/../Task/' + i,
  (i) => 'Folder/Task-' + i + '\t',
];
for (let i = 0; i < 20; i++) {
  const id = 'REFINVALID-' + String(i).padStart(3, '0');
  const target = invalidTargets[i](i);
  const raw = '[kanban-task:: [[' + target + '#^rs-' + i + '-Invalid]]]' ;

  scenario(id, 'reject unsafe or noncanonical linked path ' + i, () => {
    assert.equal(bindingRef(raw), null);
    assert.throws(() => bindingTitle({ path: target + '.md', blockId: 'rs-' + i + '-Invalid' }));
  });
}

// 20 settings queries with exact local filtering and normalized multiword search.
for (let i = 0; i < 20; i++) {
  const id = 'SETTING-QUERY-' + String(i).padStart(3, '0');
  const local = {
    key: 'release-stress-key-' + i,
    label: 'Release stress option ' + i,
    scope: 'local',
    description: 'board configuration',
    tags: ['unique-' + i],
  };
  const global = {
    key: 'global-other-' + i,
    label: 'Global unrelated ' + i,
    scope: 'global',
    description: 'plugin default',
    tags: ['other'],
  };
  const query = '  RELEASE   STRESS option unique-' + i + ' ';

  scenario(id, 'settings search normalizes case and spacing without mutation ' + i, () => {
    const before = structuredClone([local, global]);
    const result = settings.filterSettingsEntries([local, global], query, { onlyLocal: true });
    assert.equal(settings.normalizeSettingsQuery(query), 'release stress option unique-' + i);
    assert.deepEqual(result.matched, [local]);
    assert.equal(result.total, 2);
    assert.equal(result.filtered, true);
    assert.equal(result.description, 'Показаны совпадения: 1 из 2 (поиск, только локальные)');
    assert.deepEqual([local, global], before);
  });
}

// 10 WIP/completed settings classifications remain orthogonal and explicit.
for (let i = 0; i < 10; i++) {
  const id = 'SETTING-RULE-' + String(i).padStart(3, '0');
  const entries = [
    { key: 'wip-limit-' + i, label: 'Work in progress ' + i, scope: 'global', tags: ['limit'] },
    { key: 'completed-archive-' + i, label: 'Completed items ' + i, scope: 'local', tags: ['archive'] },
    { key: 'plain-option-' + i, label: 'Unrelated option ' + i, scope: 'default', tags: [] },
  ];
  const wip = i % 2 === 0;
  const options = wip ? { wipOnly: true } : { completedOnly: true };
  const selected = entries[wip ? 0 : 1];
  const label = wip ? '(WIP)' : '(completed)';

  scenario(id, 'settings rule filtering selects only its matching category ' + i, () => {
    const result = settings.filterSettingsEntries(entries, '', options);
    assert.deepEqual(result.matched, [selected]);
    assert.equal(result.total, 3);
    assert.equal(result.description, 'Показаны совпадения: 1 из 3 ' + label);
  });
}

// 10 numeric boundary inputs for optional WIP/archive settings.
const limitCases = [
  [0, 0, 0],
  [1, 1, 1],
  [999, 999, 999],
  [1000, 999, 999],
  [-2, 17, null],
  [12.8, 12, 12],
  ['0042 days', 42, 42],
  ['  7', 7, 7],
  ['not-a-limit', 17, null],
  ['999999999999999999999', 999, 999],
];
for (let i = 0; i < limitCases.length; i++) {
  const id = 'SETTING-LIMIT-' + String(i).padStart(3, '0');
  const input = limitCases[i][0];
  const expected = limitCases[i][1];
  const rulesExpected = limitCases[i][2];

  scenario(id, 'normalize optional rule limit at boundary ' + i, () => {
    assert.equal(settings.normalizeWipLimit(input, 17), expected);
    assert.deepEqual(
      settings.normalizeWipCompletedRules({
        wipLimit: input,
        completedArchiveLimit: 99,
      }),
      { wipLimit: rulesExpected, completedArchiveLimit: 99 }
    );
  });
}

assert.equal(scenarios.length, 400, 'release stress suite must declare exactly 400 scenarios');
assert.equal(new Set(scenarios.map(({ id }) => id)).size, 400, 'scenario IDs must be unique');

for (const entry of scenarios) {
  test(entry.id + ': ' + entry.label, entry.run);
}
