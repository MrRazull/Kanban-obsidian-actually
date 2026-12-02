import assert from 'node:assert/strict';
import test from 'node:test';

import { appendDiscussionSummary } from './.build/discussionSummaryMarkdown.js';

const summary = '# Итог встречи\n\n- Решение согласовано';

test('appending a summary keeps the original bytes and uses the existing EOL', () => {
  const note = '\uFEFF# Протокол\r\n\r\nПоследняя запись\n';
  const expected = note + '\r\n' + summary.replaceAll('\n', '\r\n');

  assert.equal(appendDiscussionSummary(note, summary), expected);
  assert.equal(appendDiscussionSummary('\uFEFF', summary), '\uFEFF' + summary);
});

test('retrying a summary append does not duplicate its complete block', () => {
  const note = '# Протокол\r\n\r\n' + summary.replaceAll('\n', '\r\n') + '\r\n\r\nДополнение';
  assert.equal(appendDiscussionSummary(note, summary), note);
  assert.equal(appendDiscussionSummary(note, '  '), note);

  const changedSummary = summary + ' и проверено';
  assert.equal(appendDiscussionSummary(note, changedSummary),
    note + '\r\n\r\n' + changedSummary.replaceAll('\n', '\r\n'));
});

test('a shorter summary is not the same as a previously saved summary with more topics', () => {
  const note = summary + '\n- Another meeting topic';
  const appended = note + '\n\n' + summary;
  assert.equal(appendDiscussionSummary(note, summary), appended);
  assert.equal(appendDiscussionSummary(appended, summary), appended);
});

test('a shorter summary is not the same as one with another decision paragraph', () => {
  const note = summary + '\n    \n    More detail in the existing decision';
  assert.equal(appendDiscussionSummary(note, summary), note + '\n\n' + summary);
});

test('a copy in a closed code fence or Obsidian comment does not count as a saved summary', () => {
  for (const [open, close] of [['```markdown', '```'], ['~~~', '~~~'], ['%%', '%%']]) {
    const note = `${open}\n${summary}\n\n${close}`;
    const appended = note + '\n\n' + summary;
    assert.equal(appendDiscussionSummary(note, summary), appended);
    assert.equal(appendDiscussionSummary(appended, summary), appended);
  }
});
