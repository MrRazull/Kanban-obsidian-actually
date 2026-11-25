import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorkspaceNotePreview } from './.build/workspaceNotePreview.js';

test('bare unordered task markers at the first line are consumed', () => {
  for (const bullet of ['-', '*', '+']) {
    for (const [mark, checked] of [[' ', false], ['x', true], ['X', true]]) {
      const input = `${bullet} [${mark}]`;
      assert.deepEqual(
        parseWorkspaceNotePreview(input),
        [{ kind: 'tasks', items: [{ checked, text: '' }] }],
        input
      );
    }
  }
});

test('task marker text requires a separator after the closing bracket', () => {
  for (const bullet of ['-', '*', '+']) {
    for (const mark of [' ', 'x', 'X']) {
      const input = `${bullet} [${mark}]text`;
      assert.deepEqual(
        parseWorkspaceNotePreview(input),
        [{ kind: 'list', ordered: false, items: [`[${mark}]text`] }],
        input
      );
    }
  }

  for (const bullet of ['-', '*', '+']) {
    for (const [mark, checked] of [[' ', false], ['x', true], ['X', true]]) {
      const input = `${bullet} [${mark}] task text`;
      assert.deepEqual(
        parseWorkspaceNotePreview(input),
        [{ kind: 'tasks', items: [{ checked, text: 'task text' }] }],
        input
      );
    }
  }
});

test('unknown checkbox states and numbered checkbox-like lines stay ordinary lists', () => {
  assert.deepEqual(parseWorkspaceNotePreview('- [~] unknown state'), [
    { kind: 'list', ordered: false, items: ['[~] unknown state'] },
  ]);
  assert.deepEqual(parseWorkspaceNotePreview('1. [ ] numbered item'), [
    { kind: 'list', ordered: true, items: ['[ ] numbered item'] },
  ]);
});

test('the first task line is consumed before the following paragraph', () => {
  assert.deepEqual(parseWorkspaceNotePreview('- [ ]\nFollowing paragraph'), [
    { kind: 'tasks', items: [{ checked: false, text: '' }] },
    { kind: 'paragraph', text: 'Following paragraph' },
  ]);
});

test('ordered, unordered, and task runs close at each transition', () => {
  const markdown = [
    '- plain one',
    '- plain two',
    '1. numbered one',
    '2. numbered two',
    '- [ ] task one',
    '- [x] task two',
    '+ plain after tasks',
    '3. numbered after',
  ].join('\n');

  assert.deepEqual(parseWorkspaceNotePreview(markdown), [
    { kind: 'list', ordered: false, items: ['plain one', 'plain two'] },
    { kind: 'list', ordered: true, items: ['numbered one', 'numbered two'] },
    { kind: 'tasks', items: [
      { checked: false, text: 'task one' },
      { checked: true, text: 'task two' },
    ] },
    { kind: 'list', ordered: false, items: ['plain after tasks'] },
    { kind: 'list', ordered: true, items: ['numbered after'] },
  ]);
});

test('CRLF headings, paragraphs, quotes, rules, and fenced code keep preview blocks', () => {
  const markdown = [
    '## Real heading ###',
    '',
    'First paragraph line.',
    'Continued paragraph line.',
    '',
    '> First quote line.',
    '> Continued quote line.',
    '',
    '~~~md',
    '# Heading inside code',
    '- [ ] Task inside code',
    '~~~',
    '',
    '***',
  ].join('\r\n');

  assert.deepEqual(parseWorkspaceNotePreview(markdown), [
    { kind: 'heading', level: 2, text: 'Real heading' },
    { kind: 'paragraph', text: 'First paragraph line. Continued paragraph line.' },
    { kind: 'quote', text: 'First quote line. Continued quote line.' },
    { kind: 'code', text: '# Heading inside code\n- [ ] Task inside code' },
    { kind: 'rule' },
  ]);
});

test('large notes with repeated bare task markers are consumed in order', () => {
  const lines = Array.from({ length: 2467 }, (_, index) => {
    switch (index % 7) {
      case 0:
        return '- [ ]';
      case 1:
        return `- [x] Completed ${index}`;
      default:
        return `Paragraph ${index}`;
    }
  });

  const blocks = parseWorkspaceNotePreview(lines.join('\n'));
  const taskBlocks = blocks.filter((block) => block.kind === 'tasks');
  const taskCount = taskBlocks.reduce((count, block) => count + block.items.length, 0);

  assert.equal(taskCount, 706);
  assert.equal(taskBlocks.length, 353);
  assert.equal(blocks.length, 706);
  assert.equal(blocks[0].kind, 'tasks');
  assert.deepEqual(blocks.at(-1), { kind: 'paragraph', text: 'Paragraph 2466' });
});
