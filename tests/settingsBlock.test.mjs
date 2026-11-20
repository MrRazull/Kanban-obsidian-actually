import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildSettingsPatch,
  decideSettingsWrite,
  locateSettingsBlock,
  updateSettingsBlock,
} from './.build/settingsBlock.js';

// W2-A (P0.1): точечная правка блока `%% kanban:settings`.
// Формат блока — как у settingsToCodeblock (src/parsers/common.ts:29):
// "\n\n%% kanban:settings\n```\n{json}\n```\n%%".

const block = (json) => `\n\n%% kanban:settings\n\`\`\`\n${json}\n\`\`\`\n%%`;

const boardWithBlock = (json) =>
  `---\n\nkanban-plugin: board\n\n---\n\n## Lane\n\n- [ ] card${block(json)}`;

test('блок настроек не последним в файле: писать нельзя', () => {
  const text = `${boardWithBlock('{"a":1}')}\n\nлишний хвост после блока`;

  assert.equal(updateSettingsBlock(text, { a: 2 }), null);

  const location = locateSettingsBlock(text);

  assert.equal(location.ok, false);
  assert.equal(location.reason, 'not-tail');
});

test('нет блока: блок добавляется, текст до него сохраняется', () => {
  const text = '---\n\nkanban-plugin: board\n\n---\n\n- [ ] card\n';
  const result = updateSettingsBlock(text, { 'show-search': false });

  assert.equal(result.startsWith(text), true);
  assert.equal(
    result.endsWith('%% kanban:settings\n```\n{"show-search":false}\n```\n%%'),
    true
  );
  // блок хвостовой: после `%%` ничего нет
  assert.equal(locateSettingsBlock(result).ok, true);

  assert.equal(
    updateSettingsBlock('', { a: 1 }),
    '%% kanban:settings\n```\n{"a":1}\n```\n%%'
  );
});

test('патч с undefined удаляет ключ', () => {
  const text = boardWithBlock('{"keep":1,"drop":2}');

  assert.equal(
    updateSettingsBlock(text, { drop: undefined }),
    boardWithBlock('{"keep":1}')
  );
});

test('идемпотентность: повторный вызов не меняет текст', () => {
  const text = boardWithBlock('{"a":1}');
  const once = updateSettingsBlock(text, { a: 5 });

  assert.equal(once, boardWithBlock('{"a":5}'));
  assert.equal(updateSettingsBlock(once, { a: 5 }), once);
  // правка тем же значением вообще не пересобирает блок
  assert.equal(updateSettingsBlock(text, { a: 1 }), text);
});

test('текст вне блока сохранён байт в байт, включая CRLF и хвостовые переводы строк', () => {
  const crlfHead = '---\r\n\r\nkanban-plugin: board\r\n\r\n---\r\n\r\n- [ ] card\r\n';
  const crlfBlock = block('{"a":1}').replace(/\n/g, '\r\n');
  const text = `${crlfHead}${crlfBlock}\r\n\r\n`;

  const result = updateSettingsBlock(text, { a: 2 });

  assert.equal(result.startsWith(crlfHead), true);
  assert.equal(result.endsWith('\r\n\r\n'), true);
  assert.equal(result.includes('{"a":2}'), true);
  // возврат JSON обратно даёт исходный файл байт в байт
  assert.equal(result.replace('{"a":2}', '{"a":1}'), text);
});

test('битый JSON и блок настроек внутри карточки не ломают запись', () => {
  assert.equal(updateSettingsBlock(boardWithBlock('{oops}'), { a: 1 }), null);

  const inline = `---\n\nkanban-plugin: board\n\n---\n\n- [ ] текст %% kanban:settings\n`;
  // маркер есть, блока нет → нельзя понять границы, писать не будем
  assert.equal(updateSettingsBlock(inline, { a: 1 }), null);
});

test('buildSettingsPatch: только изменённые ключи и удаления', () => {
  assert.deepEqual(
    buildSettingsPatch({ a: 1, b: 2, nested: { x: 1 } }, { a: 1, c: 3, nested: { x: 2 } }),
    { b: undefined, c: 3, nested: { x: 2 } }
  );
  assert.deepEqual(buildSettingsPatch({}, {}), {});
});

// W2-A (D44): вызывающая сторона обязана не писать файл, если решение `refuse`.
// Решение вынесено в `decideSettingsWrite`, поэтому проверяется без DOM: важно,
// что для не-хвостового блока нет ветки с текстом, который можно записать.

test('decideSettingsWrite: не-хвостовой блок → refuse, писать нечего', () => {
  const text = `${boardWithBlock('{"a":1}')}\n\n## Связанные заметки\n\n- [ ] карточка\n`;
  const decision = decideSettingsWrite(text, { a: 2 });

  assert.equal(decision.action, 'refuse');
  assert.equal(decision.reason, 'not-tail');
  assert.equal('text' in decision, false);
});

test('decideSettingsWrite: битый JSON → refuse', () => {
  const decision = decideSettingsWrite(boardWithBlock('{oops}'), { a: 2 });

  assert.equal(decision.action, 'refuse');
  assert.equal(decision.reason, 'invalid-json');
});

test('decideSettingsWrite: хвостовой блок и новая правка → write', () => {
  const text = boardWithBlock('{"a":1}');
  const decision = decideSettingsWrite(text, { a: 2 });

  assert.equal(decision.action, 'write');
  assert.equal(decision.text.includes('{"a":2}'), true);
  assert.equal(decision.text.startsWith(text.slice(0, text.indexOf('{'))), true);
});

test('decideSettingsWrite: правка тем же значением → noop (записи нет)', () => {
  const text = boardWithBlock('{"a":1}');

  assert.deepEqual(decideSettingsWrite(text, { a: 1 }), { action: 'noop' });
});

test('decideSettingsWrite: нет блока → write (блок дописывается)', () => {
  const text = '---\n\nkanban-plugin: board\n\n---\n\n- [ ] card\n';
  const decision = decideSettingsWrite(text, { 'show-search': false });

  assert.equal(decision.action, 'write');
  assert.equal(decision.text.startsWith(text), true);
});
