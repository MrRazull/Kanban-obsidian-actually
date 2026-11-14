import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cloneEntityTree,
  collectBlockIds,
  collectEntityIds,
  findDuplicates,
  isIndependentCopy,
  PRESERVED_ITEM_FIELDS,
} from './.build/entityClone.js';

const counter = () => {
  let n = 0;

  return () => `new-${++n}`;
};

const lane = () => ({
  id: 'lane-1',
  type: 'lane',
  title: 'Бэклог',
  children: [
    {
      id: 'item-1',
      type: 'item',
      title: 'Карточка A',
      data: { titleRaw: 'Карточка A', checkChar: ' ', blockId: 'block-1', tags: ['x'] },
      children: [],
    },
    {
      id: 'item-2',
      type: 'item',
      title: 'Карточка B',
      data: { titleRaw: 'Карточка B', checkChar: 'x' },
      children: [],
    },
  ],
});

test('копия списка получает новые id у всех карточек', () => {
  const source = lane();
  const copy = cloneEntityTree(source, { makeId: counter(), makeBlockId: counter() });

  assert.equal(copy.id, 'new-1');
  assert.deepEqual(
    collectEntityIds(copy).filter((id) => collectEntityIds(source).includes(id)),
    []
  );
  assert.equal(copy.children.length, 2);
});

test('копия карточки сохраняет текст, чек-символ и порядок', () => {
  const source = lane();
  const copy = cloneEntityTree(source, { makeId: counter(), makeBlockId: counter() });

  assert.deepEqual(
    copy.children.map((child) => child.title),
    source.children.map((child) => child.title)
  );
  assert.equal(copy.children[0].data.checkChar, ' ');
  assert.equal(copy.children[1].data.checkChar, 'x');
  assert.deepEqual(copy.children[0].data.tags, ['x']);
  PRESERVED_ITEM_FIELDS.forEach((field) => {
    if (field === 'metadata') {
      return;
    }
    assert.deepEqual(copy.children[0][field], source.children[0][field], field);
  });
});

test('копия карточки с block-id получает другой block-id', () => {
  const source = lane();
  const copy = cloneEntityTree(source, { makeId: counter(), makeBlockId: counter() });

  assert.equal(source.children[0].data.blockId, 'block-1');
  assert.notEqual(copy.children[0].data.blockId, 'block-1');
  assert.deepEqual(findDuplicates([...collectBlockIds(source), ...collectBlockIds(copy)]), []);
});

test('источник не меняется при копировании', () => {
  const source = lane();
  const snapshot = JSON.parse(JSON.stringify(source));

  cloneEntityTree(source, { makeId: counter(), makeBlockId: counter() });

  assert.deepEqual(source, snapshot);
});

test('isIndependentCopy подтверждает независимость и ловит общий id', () => {
  const source = lane();
  const copy = cloneEntityTree(source, { makeId: counter(), makeBlockId: counter() });

  assert.deepEqual(isIndependentCopy(source, copy), { uniqueIds: true, uniqueBlockIds: true });
  assert.deepEqual(isIndependentCopy(source, source), { uniqueIds: false, uniqueBlockIds: false });
});

test('findDuplicates возвращает повторы', () => {
  assert.deepEqual(findDuplicates(['a', 'b', 'a', 'b', 'c']), ['a', 'b']);
  assert.deepEqual(findDuplicates(['a', 'b']), []);
});
