import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

import { createCardNavigation, findBoardTask } from './.build/boardTaskNavigation.js';
import { meetingTaskText, nextStepMarkdown } from './.build/meetingActions.js';
import { appendDiscussionSummary } from './.build/discussionSummaryMarkdown.js';

const makeCard = (id, titleRaw, blockId, checkChar = ' ') => ({ id, data: { titleRaw, blockId, checkChar } });
const boardOf = (...items) => ({ children: [{ children: items }], data: { archive: [] } });

test('board links require one top-level card at the same status, and respect block identifiers', () => {
  const first = makeCard('a', 'Review\n  - [ ] Child', 'one');
  const second = makeCard('b', 'Review', 'two');
  const board = boardOf(first, second);
  assert.equal(findBoardTask(board, '- [ ] Review ^one'), first);
  assert.equal(findBoardTask(board, '- [ ] Review ^two'), second);
  assert.equal(findBoardTask(board, '- [ ] Review'), undefined);
  for (const bad of ['- [x] Review ^one', '- [ ] Review ^other', '> - [ ] Review ^one', '   - [ ] Review ^one', '- [ ] Review\n  - [ ] Child']) {
    assert.equal(findBoardTask(board, bad), undefined);
  }
  board.children[0].children.pop();
  assert.equal(findBoardTask(board, '- [ ] Review'), first);
  board.data.archive = [second];
  assert.equal(findBoardTask(board, '- [ ] Review'), undefined);
  assert.equal(findBoardTask(board, '- [ ] Review ^one'), first);
});

test('the capability check does not parse a board and navigation never adds a block ID', async () => {
  const file = { path: 'Folder/Board.md', extension: 'md' };
  const board = boardOf(makeCard('tmp-1', 'Next'));
  const original = JSON.stringify(board);
  let live = file;
  let boardReads = 0;
  let active = true;
  const opened = [];
  const plugin = {
    app: {
      vault: { getFileByPath: (path) => path === file.path ? live : null },
      metadataCache: { getFileCache: () => active ? { frontmatter: { 'kanban-plugin': 'board' } } : {} },
    },
    runtime: {
      readBoard: async () => { boardReads++; return { board }; },
      openLocatedCard: async (target, id, verify) => {
        assert.ok(verify(board));
        assert.equal(verify(boardOf(makeCard(id, 'Next'), makeCard('different', 'Next'))), false);
        opened.push([target, id]);
        return true;
      },
    },
  };
  const api = createCardNavigation(plugin);
  assert.equal(api.canOpen(file.path, '- [ ] Next'), true);
  assert.equal(api.canOpen(file.path, '  - [ ] Child'), false);
  assert.equal(api.canOpen('Unknown.md', '- [ ] Next'), false);
  active = false;
  assert.equal(api.canOpen(file.path, '- [ ] Next'), false);
  active = true;
  assert.equal(boardReads, 0);
  assert.equal(await api.open(file.path, '- [ ] Next'), true);
  assert.deepEqual(opened, [[file, 'tmp-1']]);
  assert.equal(await api.open(file.path, '- [ ] Modified'), false);
  plugin.runtime.readBoard = async () => { live = { ...file }; return { board }; };
  assert.equal(await api.open(file.path, '- [ ] Next'), false);
  plugin.runtime.readBoard = async () => { throw new Error('IO'); };
  assert.equal(await api.open(file.path, '- [ ] Next'), false);
  assert.equal(opened.length, 1);
  assert.equal(JSON.stringify(board), original);
});

test('meeting steps require explicit selection and never wrap existing Markdown lists or multiple lines', () => {
  assert.equal(nextStepMarkdown('Check', 'Next'), '  - Next: Check');
  assert.equal(nextStepMarkdown('  Check [[spec]] 📅 2026-12-15  ', 'Next', true), '  - [ ] Check [[spec]] 📅 2026-12-15');
  for (const text of [' ', 'Review\n', 'One\rTwo', 'One\r\nTwo', '- [ ] Already', '[x] Done', '* [/] Started', '1. Action', '### Heading', '> Quote', '```text']) {
    assert.equal(meetingTaskText(text), null);
    assert.equal(nextStepMarkdown(text, 'Next', true), nextStepMarkdown(text, 'Next'));
  }
  assert.equal(nextStepMarkdown('1\r\n2', 'Дальше'), '  - Дальше: 1\r\n    2');
});

test('an identical meeting summary saved twice creates a single checkbox, preserving CRLF and BOM', () => {
  const summary = '# Итог\n\n- Вопрос\n' + nextStepMarkdown('Проверить', 'Дальше', true) + '\n';
  const original = '\uFEFF# Текст\r\n';
  const first = appendDiscussionSummary(original, summary);
  assert.equal(appendDiscussionSummary(first, summary), first);
  assert.equal(first, original + '\r\n# Итог\r\n\r\n- Вопрос\r\n  - [ ] Проверить');
});

test('passing a board path to Tasks keeps the card continuation and supports older one-argument consumers', async () => {
  const result = await build({ entryPoints: ['src/features/tasksEditor.ts'], bundle: true, format: 'esm', write: false });
  const { editTaskFirstLine } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const card = { titleRaw: 'Before\n  - [ ] Child', checkChar: ' ', blockId: 'ref' };
  const api = { editTaskLineModal: async (...args) => {
    assert.deepEqual(args, ['- [ ] Before', { sourcePath: 'Day.md' }]);
    return '- [/] Now';
  } };
  assert.deepEqual(await editTaskFirstLine(api, card, 'Day.md'), { action: 'change', titleRaw: 'Now\n  - [ ] Child', checkChar: '/' });
  const old = { editTaskLineModal: async (line) => line };
  assert.equal((await editTaskFirstLine(old, card, 'Day.md')).action, 'noop');
  assert.equal((await editTaskFirstLine(old, card)).action, 'noop');
  assert.equal((await editTaskFirstLine({}, card, 'Day.md')).action, 'unavailable');
});
