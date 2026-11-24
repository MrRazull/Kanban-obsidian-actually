import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  appendCardTextBeforeSource,
  appendCardSource,
  findCardSourceMarker,
  getCardSource,
  parseCardSourceLink,
  removeCardSourceMetadata,
} from './.build/cardSource.js';

test('source metadata is a standalone link field after the visible title line', () => {
  const result = appendCardSource('Review notes', 'Notes/Meeting A#^task-7');

  assert.equal(result, 'Review notes\n[kanban-source:: [[Notes/Meeting A#^task-7]]]');
  assert.equal(getCardSource(result), 'Notes/Meeting A#^task-7');
  assert.equal(removeCardSourceMetadata(result), 'Review notes');
});

test('source link input accepts a wikilink and returns canonical linktext without alias', () => {
  const result = appendCardSource('Review notes\nBody text', '[[Notes/Meeting A.md#^task-7|meeting task]]');

  assert.equal(getCardSource(result), 'Notes/Meeting A.md#^task-7');
  assert.equal(removeCardSourceMetadata(result), 'Review notes\nBody text');
  assert.equal(parseCardSourceLink('[meeting](Notes/Meeting%20A.md#^task-7)'), 'Notes/Meeting A.md#^task-7');
});

test('source metadata is idempotent, replaceable, and does not consume later title edits', () => {
  const first = appendCardSource('Review notes', 'Notes/A#^old');
  const same = appendCardSource(first, '[[Notes/A#^old]]');
  const replaced = appendCardSource(same, 'Notes/A#^new');
  const withDate = appendCardTextBeforeSource(replaced, ' ➕2026-11-24');

  assert.equal(same, first);
  assert.equal(getCardSource(replaced), 'Notes/A#^new');
  assert.equal(getCardSource(withDate), 'Notes/A#^new');
  assert.equal(removeCardSourceMetadata(withDate), 'Review notes ➕2026-11-24');
});

test('source metadata is hidden during title editing and restored after a multiline edit', () => {
  const original = appendCardSource('Review notes\nBody', 'Notes/A#^id');
  const editorText = removeCardSourceMetadata(original);
  const edited = appendCardSource(`${editorText.replace('Review', 'Updated')}\nMore`, getCardSource(original));

  assert.equal(getCardSource(edited), 'Notes/A#^id');
  assert.equal(removeCardSourceMetadata(edited), 'Updated notes\nBody\nMore');
});

test('date and time suffixes are inserted before the source line', () => {
  const original = appendCardSource('Review notes', 'Notes/A#^id');
  const withDate = appendCardTextBeforeSource(original, ' ➕2026-11-24');
  const withTime = appendCardTextBeforeSource(withDate, ' ⏰{09:30}');

  assert.equal(getCardSource(withTime), 'Notes/A#^id');
  assert.equal(removeCardSourceMetadata(withTime), 'Review notes ➕2026-11-24 ⏰{09:30}');
});

test('source metadata preserves LF and CRLF title content when inserted and removed', () => {
  const lf = 'Review notes\nSecond line';
  const crlf = 'Review notes\r\nSecond line';
  const lfWithSource = appendCardSource(lf, 'Notes/A#^id');
  const crlfWithSource = appendCardSource(crlf, 'Notes/A#^id');

  assert.equal(lfWithSource, 'Review notes\n[kanban-source:: [[Notes/A#^id]]]\nSecond line');
  assert.equal(crlfWithSource, 'Review notes\r\n[kanban-source:: [[Notes/A#^id]]]\r\nSecond line');
  assert.equal(removeCardSourceMetadata(lfWithSource), lf);
  assert.equal(removeCardSourceMetadata(crlfWithSource), crlf);
});

test('source metadata is placed after a balanced leading code fence', () => {
  const title = ['```md', 'code line', '```', 'Visible body'].join('\n');
  const result = appendCardSource(title, 'Notes/Code#^id');

  assert.equal(
    result,
    ['```md', 'code line', '```', '[kanban-source:: [[Notes/Code#^id]]]', 'Visible body'].join('\n')
  );
  assert.equal(getCardSource(result), 'Notes/Code#^id');
  assert.equal(removeCardSourceMetadata(result), title);
});

test('source metadata is omitted when a leading code fence has no safe closing point', () => {
  const title = ['```md', 'code line'].join('\n');

  assert.equal(appendCardSource(title, 'Notes/Code#^id'), title);
  assert.equal(getCardSource(title), undefined);
});

test('quoted, fenced, nested, commented, and inline literal marker text remains content', () => {
  const markdown = [
    '> [kanban-source:: [[Quoted/A]]]',
    '```md',
    '[kanban-source:: [[Fenced/A]]]',
    '```',
    '    [kanban-source:: [[Nested/A]]]',
    '<!--',
    '[kanban-source:: [[Commented/A]]]',
    '-->',
    '%%',
    '[kanban-source:: [[ObsidianComment/A]]]',
    '%%',
    '`[kanban-source:: [[Inline/A]]]`',
    'Prefix [kanban-source:: [[Prose/A]]]',
  ].join('\n');

  assert.equal(getCardSource(markdown), undefined);
  assert.equal(removeCardSourceMetadata(markdown), markdown);
});

test('source marker scanner supports a list-item continuation but rejects nested indentation', () => {
  const source = [
    '- [ ] Review notes',
    '    [kanban-source:: [[Notes/A#^id]]]',
    '        [kanban-source:: [[Nested/A]]]',
  ].join('\n');

  const marker = findCardSourceMarker(source.slice(source.indexOf('\n') + 1), true);
  assert.equal(marker?.linktext, 'Notes/A#^id');
  assert.equal(getCardSource(source), undefined);
});

test('invalid or external source targets are left untouched', () => {
  assert.equal(appendCardSource('Review notes', ''), 'Review notes');
  assert.equal(appendCardSource('Review notes', 'https://example.com'), 'Review notes');
  assert.equal(appendCardSource('Review notes', '[[ ]]'), 'Review notes');
});
