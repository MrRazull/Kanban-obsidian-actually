import assert from 'node:assert/strict';
import test from 'node:test';

import { loadParser } from './task-binding-parser-harness.mjs';

const {
  setup,
  bindingTitle,
  bindingRef,
  makeBindingItem,
  itemBinding,
  boardToMd,
  readBoardCardMarkdown,
} = await loadParser();
const ref = { path: 'Отдел/Планёрка за июль.md', blockId: 'abC-123' };
const title = '[kanban-task:: [[Отдел/Планёрка за июль#^abC-123]]]';
const header = '---\nkanban-plugin: board\n# keep me\n---\n\nPreface\n\n';
const footer = '\n\n%% kanban:settings\n' + '```' + '\n{"external":[1]}\n' + '```' + '\n%%\n';
const doc = (body) => header + body + footer;
const laneItems = (board, ...items) => ({
  ...board,
  children: board.children.map((lane, index) => ({
    ...lane,
    children: items[index] ?? lane.children,
  })),
});

test('ten binding round trips and unlink preserve lane spacing, comments and original task bytes', () => {
  for (const eol of ['\n', '\r\n']) {
    for (const completion of ['', '\n\n**Complete**']) {
      const { parser } = setup();
      const last = '  - [ ] Original #team ^same';
      const original = doc(
        '## Working\n\n<!-- note -->\n\n' + last +
        '\n\n\n## Done' + completion + '\n\n\n<!-- untouched -->\n'
      ).replaceAll('\n', eol);
      const linked = original.replace(last, last + eol + '  - ' + title);
      const moved = original.replace('## Done' + completion.replaceAll('\n', eol),
        '## Done' + completion.replaceAll('\n', eol) + eol + eol + '- ' + title);
      let text = linked;
      for (let i = 0; i < 10; i++) {
        const board = parser.mdToBoard(text);
        const [other, binding] = board.children[0].children;
        text = parser.boardToMd(laneItems(board, [other], [binding]));
        assert.equal(text, moved);
        const closed = parser.mdToBoard(text);
        const reopened = [...closed.children[0].children, ...closed.children[1].children];
        text = parser.boardToMd(laneItems(closed, reopened, []));
        assert.equal(text, linked);
      }
      const board = parser.mdToBoard(text);
      assert.equal(parser.boardToMd(laneItems(board, [board.children[0].children[0]])), original);
    }
  }
});

test('unlinking a middle binding removes just its indented line', () => {
  const { parser } = setup();
  const md = doc('## A\n\n  - [ ] First ^a\n  -  ' + title + '  \n- [x] Last ^b\n\n\nComment.');
  const board = parser.mdToBoard(md);
  const items = board.children[0].children.filter(item => !itemBinding(item));
  assert.equal(parser.boardToMd(laneItems(board, items)), md.replace('  -  ' + title + '  \n', ''));
});

test('references use an exact vault-relative path, no aliases, checkbox, extension or extra text', () => {
  assert.equal(bindingTitle(ref), title);
  assert.deepEqual(bindingRef(title), ref);
  for (const path of [
    '../Bad',
    '/Bad',
    'x//y',
    'a/./b',
    'bad\\path',
    'Meeting.md',
    '[[Link]]',
    'a|b',
    'a#b',
    'c:bad',
    'A\nZ',
    '  Name',
    'name ',
  ]) {
    assert.equal(bindingRef('[kanban-task:: [[' + path + '#^ID]]]'), null, path);
    assert.throws(() => bindingTitle({ path: path + '.md', blockId: 'ID' }));
  }
  for (const raw of [
    '- [ ] ' + title,
    title + ' text',
    title + '\n- continuation',
    title + ' ^card-id',
    ' ' + title,
    title.replace('abC-123', 'a b'),
    title.replace('#^', '#'),
    title.replace('abC-123', ''),
  ]) {
    assert.equal(bindingRef(raw), null, raw);
  }
});

test('identical text in a checkbox card stays ordinary on parse, canonical export and reparse', () => {
  const manager = setup(),
    parser = manager.parser;
  const md = doc(
    '## Inbox\n\n- ' +
      title +
      '\n- [ ] ' +
      title +
      '\n- [x] ' +
      title +
      ' ^local-card\n- Plain ' +
      title +
      '\n- ' +
      title +
      '\n    more'
  );
  const board = parser.mdToBoard(md);
  const items = board.children[0].children;
  assert.equal(items.length, 5);
  assert.deepEqual(items.map(itemBinding), [ref, null, null, null, null]);
  assert.equal(items[0].data.titleRaw, title);
  assert.equal(items[0].data.blockId, undefined);
  assert.equal(items[2].data.blockId, 'local-card');
  assert.equal(readBoardCardMarkdown(board, items[0], md), '- ' + title);
  assert.equal(parser.boardToMd(board), md);
  manager.state = board;
  const refreshed = parser.reparseBoard();
  assert.equal(parser.boardToMd(refreshed), md);
  const canonical = boardToMd(refreshed);
  assert.ok(
    canonical.includes('- ' + title + '\n- [ ] ' + title + '\n- [x] ' + title + ' ^local-card')
  );
  assert.deepEqual(parser.mdToBoard(canonical).children[0].children.map(itemBinding), [
    ref,
    null,
    null,
    null,
    null,
  ]);
});

test('adding to an empty lane preserves CRLF, unrelated prose, settings, source block IDs and a concurrent edit', () => {
  const manager = setup(),
    parser = manager.parser;
  const md = doc(
    '## Tasks\n\n- [ ] Keep ^a\n    - [x] Keep child\n\n## Empty\n\n<!-- untouched -->'
  ).replaceAll('\n', '\r\n');
  const board = parser.mdToBoard(md);
  const item = makeBindingItem(manager, ref);
  assert.deepEqual(itemBinding(item), ref);
  const desired = laneItems(board, undefined, [item]);
  const expected = md.replace('## Empty', '## Empty\r\n\r\n- ' + title);
  assert.equal(parser.boardToMd(desired), expected);
  const rebased = parser.applyBoardChange(md.replace('Keep child', 'edited child'), board, desired);
  assert.equal(rebased.ok, true);
  assert.equal(rebased.text, expected.replace('Keep child', 'edited child'));
  manager.state = desired;
  const parsed = parser.mdToBoard(expected);
  assert.equal(parsed.children[1].children[0].id, item.id);
  assert.deepEqual(itemBinding(parsed.children[1].children[0]), ref);
});

test('moving an indented binding retains its ID even with an ordinary checkbox of the same title', () => {
  const manager = setup(),
    parser = manager.parser;
  const md = doc(
    '## Source\n\n  -  ' +
      title +
      '  \n  - [ ] ' +
      title +
      '\n\n## Target\n\n   * [ ] Other ^foo\n\n<!-- keep -->'
  ).replaceAll('\n', '\r\n');
  const board = parser.mdToBoard(md);
  const [binding, ordinary] = board.children[0].children;
  const other = board.children[1].children[0];
  const moved = laneItems(board, [ordinary], [other, binding]);
  const result = parser.boardToMd(moved);
  assert.ok(result.includes('   * [ ] Other ^foo\r\n   *  ' + title + '  \r\n'));
  assert.ok(result.includes('  - [ ] ' + title + '\r\n'));
  manager.state = board;
  const parsed = parser.mdToBoard(result);
  assert.equal(parsed.children[0].children[0].id, ordinary.id);
  assert.equal(parsed.children[1].children[1].id, binding.id);
  assert.deepEqual(itemBinding(parsed.children[1].children[1]), ref);
  assert.equal(itemBinding(parsed.children[0].children[0]), null);
  assert.equal(parser.boardToMd(parsed), result);
});

test('archiving and changing a reference never write status or task text to the board', () => {
  const manager = setup(),
    parser = manager.parser;
  const md = doc('## Source\n\n-\t' + title + '\n- [x] Original ^unchanged');
  const board = parser.mdToBoard(md),
    [item, other] = board.children[0].children;
  assert.deepEqual(itemBinding(item), ref);
  assert.equal(parser.updateItemContent(item, '[2026-01-02] ' + title), item);
  const next = parser.updateItemContent(item, title.replace('abC-123', 'id-new'));
  assert.equal(next.id, item.id);
  assert.equal(parser.boardToMd(laneItems(board, [next, other])), md.replace('abC-123', 'id-new'));
  const archived = { ...laneItems(board, [other]), data: { ...board.data, archive: [item] } };
  const text = parser.boardToMd(archived);
  assert.deepEqual(itemBinding(parser.mdToBoard(text).data.archive[0]), ref);
  assert.ok(!text.includes('- [ ] ' + title));
  const detached = { ...item, data: { ...item.data, taskBinding: undefined } };
  assert.equal(parser.applyBoardChange(md, board, laneItems(board, [detached, other])).ok, false);
});

test('an inserted binding cannot absorb prose directly below an empty lane heading', () => {
  const manager = setup(),
    parser = manager.parser;
  for (const newline of ['\n', '\r\n']) {
    const md = doc('## Incoming\nText outside the list.\n\n## Next\n\n- [ ] Keep ^abc').replaceAll(
      '\n',
      newline
    );
    const board = parser.mdToBoard(md);
    const item = makeBindingItem(manager, ref);
    const edited = parser.boardToMd(laneItems(board, [item]));
    const recovered = parser.mdToBoard(edited);
    assert.deepEqual(itemBinding(recovered.children[0].children[0]), ref);
    assert.equal(
      edited,
      md.replace('## Incoming', ['## Incoming', '', '- ' + title, ''].join(newline))
    );
  }
});

test('changing only checkbox syntax in an external edit does not carry the old binding flag or ID', () => {
  const manager = setup(),
    parser = manager.parser;
  const md = doc('## Input\n\n- ' + title);
  const old = (manager.state = parser.mdToBoard(md));
  const ordinary = (manager.state = parser.mdToBoard(md.replace('- ' + title, '- [ ] ' + title)));
  const card = (board) => board.children[0].children[0];
  assert.equal(itemBinding(card(ordinary)), null);
  assert.notEqual(card(ordinary).id, card(old).id);
  const rebound = parser.mdToBoard(md);
  assert.deepEqual(itemBinding(card(rebound)), ref);
  assert.notEqual(card(rebound).id, card(ordinary).id);
});

test('one search traversal keeps text, tags, dates and source markers separate', () => {
  const { parser } = setup();
  const markdown = doc(
    '## Active\n\n- [ ] Plain text #team 📅 2026-12-20 ^anchor\n' +
      '- [ ] Check @{2026-12-12} @@{10:30} #time\n' +
      '- [ ] Alpha **bold** ' +
      '`code`' +
      ' #tag\n    [kanban-source:: [[PrivateOrigin]]]\n' +
      '- [x] Read\n\n    ^kc-1234567890'
  );
  const board = parser.mdToBoard(markdown);
  const [plain, dated, rich, captured] = board.children[0].children.map((card) => card.data);
  assert.equal(plain.blockId, 'anchor');
  assert.equal(plain.titleRaw, 'Plain text #team 📅 2026-12-20');
  assert.deepEqual(plain.metadata.tags, ['#team']);
  assert.match(plain.titleSearch, /plain text\s+#team.*2026-12-20/);
  assert.match(dated.title, /data-date=/);
  assert.equal(dated.metadata.date.format('YYYY-MM-DD'), '2026-12-12');
  assert.equal(dated.metadata.time.format('HH:mm'), '10:30');
  assert.match(rich.titleSearch, /alpha bold code\s+#tag/);
  assert.ok(!rich.titleSearch.includes('privateorigin'));
  assert.equal(captured.blockId, 'kc-1234567890');
  assert.equal(captured.titleRaw, 'Read');
  assert.equal(parser.boardToMd(board), markdown);
});
