import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTaskEdit, autoLane, parseTaskLine, readSourceTasks, selectSourceTask, replaceLine } from './.build/taskBindingSource.js';
import { TaskBindingIndex } from './.build/taskBindingIndex.js';

test('a selected occurrence can be marked without changing siblings, spacing or CRLF', () => {
  const line = '  - [ ] Сверить сроки #проект';
  const text = line + '\r\n' + line + '\r\n\r\n';
  assert.throws(() => selectSourceTask(text, line, -1));
  assert.throws(() => selectSourceTask(text, line, 2));
  assert.equal(replaceLine(text, selectSourceTask(text, line, 1), line+' ^new'), line+'\r\n'+line+' ^new\r\n\r\n');
});
test('refuse fenced examples, YAML, comments, other blocks with the same ID', () => {
  const task = '- [ ] read ^one';
  for (const [prefix,suffix] of [['---','---'],['~~~md','~~~'],['```tasks','```'],['%%','%%'],['<!--','-->']]) {
    const text = [prefix,task,suffix].join('\n');
    assert.throws(() => selectSourceTask(text, task, 1));
    assert.ok(!readSourceTasks(text, new Set(['one'])).get('one'));
  }
  assert.throws(() => selectSourceTask(task + '\nAnother ^one', task, 0));
  assert.throws(() => selectSourceTask(task + '\n^one', task, 0));
  assert.throws(() => selectSourceTask(task + '\n'+task, task, 0));
});
test('existing block ID is separate from Tasks dependency and due date', () => {
  const task = parseTaskLine('> 1. [/] Запросить 🆔 a1 ⛔ b2 📅 2026-12-25 ^my-anchor');
  assert.equal(task.status, '/');
  assert.equal(task.title, 'Запросить 🆔 a1 ⛔ b2 📅 2026-12-25');
  assert.equal(task.blockId,'my-anchor');
});

test('one scan separates duplicates, non-tasks, missing anchors and valid tasks in a cumulative note', () => {
  const problems = new Map();
  const rows = readSourceTasks([
    'Заголовок', '- [ ] Повтор ^one', '- [x] Повтор ^one', 'Не задача ^two',
    '~~~md', '- [ ] Пример ^three', '~~~', '- [ ] Повтор ^four', 'Другой блок ^unrelated',
  ].join('\r\n'), new Set(['one', 'two', 'three', 'four', 'five']), problems);
  assert.deepEqual([...problems], [['one', 'duplicate'], ['two', 'invalid'], ['three', 'invalid']]);
  assert.equal(rows.get('four').number, 7);
  assert.equal(rows.get('five'), undefined);
  for (const id of problems.keys()) {
    assert.equal(rows.get(id), null);
    assert.throws(() => applyTaskEdit('Обычный блок ^' + id, parseTaskLine('- [ ] Повтор ^' + id), '- [x] Повтор ^' + id));
  }
});
test('external insertion is safe; concurrent edits, deleted block, malformed API output are rejected', () => {
  const line = '- [ ] Сверить сроки ^one', newLine = '- [x] Сверить сроки ✅ 2026-12-13 ^one';
  const row = parseTaskLine(line);
  assert.equal(applyTaskEdit('intro\r\n'+line+'\r\n',row,newLine), 'intro\r\n'+newLine+'\r\n');
  for(const old of ['',line+' changed','- [ ] other ^one',line+'\n'+line]) assert.throws(() => applyTaskEdit(old,row,newLine));
  for (const bad of ['','- [x] other','- [x] other ^two',newLine+'\n'+newLine,newLine+'\ninvalid']) {
    assert.throws(() => applyTaskEdit(line,row,bad));
  }
  assert.equal(applyTaskEdit(line+'\r\n',row,newLine+'\n- [ ] Next'),newLine+'\r\n- [ ] Next\r\n');
});
test('explicit index ignores normal tasks, wiki links and the copy action, frees invalidated paths', () => {
  const index = new TaskBindingIndex(), ref = {path:'Встреча.md',blockId:'a'};
  const title = '[kanban-task:: [[Встреча#^a]]]';
  index.update('A.md','- [ ] '+title+'\n- [[Встреча#^a]]\n    [kanban-source:: [[Встреча#^a]]]');
  assert.equal(index.targets(ref),undefined);
  index.update('A.md','## Plan\r\n  - '+title+'\r\n');
  index.update('B.md','1. '+title);
  assert.deepEqual([...index.targets(ref)],['A.md','B.md']);
  index.update('A.md','- [ ] nothing');
  assert.deepEqual([...index.targets(ref)],['B.md']);
  index.remove('B.md');
  assert.equal(index.ids(ref.path),undefined);
  assert.equal(index.targets(ref),undefined);
});
test('automation keeps intermediate stages until done and returns completed tasks to the chosen column', () => {
  assert.equal(autoLane(false,'Review','Plan','Done'),null);
  assert.equal(autoLane(true,'Review','Plan','Done'),'Done');
  assert.equal(autoLane(false,'Done','Plan','Done'),'Plan');
  assert.equal(autoLane(true,'Review','Plan','Plan'),null);
  assert.equal(autoLane(true,'Done','Plan','Done'),null);
});
